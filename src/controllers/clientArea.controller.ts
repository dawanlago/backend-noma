import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import AppSettings from "../models/AppSettings";
import ToolDocument from "../models/ToolDocument";
import {
  ClientApproval,
  ClientArea,
  ClientDelivery,
  ClientMeeting,
  ClientMessage,
  ClientRecording,
  ClientScript,
  type IClientArea,
} from "../models/ClientArea";
import {
  CHANGE_PART_LABELS,
  APPROVAL_KIND_LABELS,
  canApproveScript,
  canDecideApproval,
  canRequestDeliveryChanges,
  canRequestScriptChange,
  cleanUrl,
  clientCanToggleTask,
  deliveryOpen,
  formatTimecode,
  isAreaToken,
  recordingState,
  todayKey,
  validChangeRequest,
  validRescheduleRequest,
  validTimecodeComment,
} from "../lib/clientArea";
import { buildSnapshot, cardStageNow, decideCard, logActivity, notifyTeam, recordingScripts, scriptRef, shortDate } from "../lib/clientAreaData";
import { cloudinaryConfig, signParams } from "../lib/cloudinary";
import { clientIp, createRateLimiter, publicScriptData } from "../lib/scriptShare";
import { runWithOrg } from "../lib/tenant";

/*
 * Área do cliente — rotas públicas (/public/client-area/:token/...), sem login.
 * Tudo passa por `publicArea`: token no formato certo, link ativo e limite de acessos;
 * depois disso a requisição roda dentro da empresa da área e toda consulta filtra pelo areaId.
 */

const UNAVAILABLE = "Este link da área do cliente não está mais disponível.";
/** Leituras (a página recarrega após cada ação) e escritas têm limites separados. */
const readLimiter = createRateLimiter(120, 60_000);
const writeLimiter = createRateLimiter(30, 60_000);

function area(res: Response) {
  return res.locals.clientArea as IClientArea;
}

export async function publicArea(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.params.token;
    if (!isAreaToken(token)) {
      res.status(404).json({ error: UNAVAILABLE });
      return;
    }
    const limiter = req.method === "GET" ? readLimiter : writeLimiter;
    const key = `${clientIp(req.headers, req.ip)}:${token}`;
    if (!limiter.hit(key)) {
      res.setHeader("Retry-After", String(limiter.retryAfter(key)));
      res.status(429).json({ error: "Muitas ações em pouco tempo. Aguarde um instante." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const found = await ClientArea.findOne({ token, isActive: true });
    if (!found || !found.orgId) {
      res.status(404).json({ error: UNAVAILABLE });
      return;
    }
    res.locals.clientArea = found;
    runWithOrg(String(found.orgId), () => next());
  } catch (error) {
    next(error);
  }
}

const notFound = (res: Response, what = "Item") => res.status(404).json({ error: `${what} não encontrado.` });
const validId = (value: unknown): value is string => typeof value === "string" && isValidObjectId(value);

/** GET /public/client-area/:token */
export async function getPublicArea(_req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const snapshot = await buildSnapshot(current, { internal: false });
    const settings = await AppSettings.findOne({ key: "main" }).select("companyName brand.logo").lean();
    const logo = settings?.brand?.logo || "";
    // Última visita (no máximo uma gravação a cada 10 min).
    if (!current.lastVisitAt || Date.now() - new Date(current.lastVisitAt).getTime() > 600_000) {
      await ClientArea.updateOne({ _id: current._id }, { $set: { lastVisitAt: new Date() } });
    }
    res.json({
      data: {
        ...snapshot,
        brand: { name: settings?.companyName || "", logo: /^https:\/\/[^\s"'<>]+$/i.test(logo) && logo.length <= 2048 ? logo : "" },
      },
    });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Roteiros ------------------------------ */

/** GET /public/client-area/:token/scripts/:id — conteúdo do roteiro (sem observações internas). */
export async function getPublicAreaScript(req: Request, res: Response, next: NextFunction) {
  try {
    if (!validId(req.params.id)) return void notFound(res, "Roteiro");
    const script = await ClientScript.findOne({ _id: req.params.id, areaId: area(res)._id });
    if (!script) return void notFound(res, "Roteiro");
    const doc = script.scriptId ? await ToolDocument.findOne({ _id: script.scriptId, tool: "script" }).select("title data").lean() : null;
    res.json({
      data: {
        id: String(script._id),
        code: script.code,
        title: script.title,
        status: script.status,
        sections: script.sections.map((section) => ({ id: String(section._id), title: section.title, text: section.text })),
        content: doc ? publicScriptData(doc.data, { hideNotes: true, title: doc.title }) : null,
      },
    });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/scripts/:id/approve */
export async function approvePublicScript(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id)) return void notFound(res, "Roteiro");
    const script = await ClientScript.findOne({ _id: req.params.id, areaId: current._id });
    if (!script) return void notFound(res, "Roteiro");
    if (!canApproveScript(script.status)) {
      res.status(409).json({ error: script.status === "aprovado" ? "Este roteiro já foi aprovado." : "Este roteiro ainda não está pronto para aprovação." });
      return;
    }
    const from = await cardStageNow(current, script.taskId);
    script.status = "aprovado";
    script.approvedAt = new Date();
    await script.save();
    const label = script.code || script.title;
    const moved = await decideCard(current, script.taskId, from, "approve", `Roteiro ${label} aprovado pelo cliente na Área do cliente.`);
    if (moved) await logActivity(current._id, `O vídeo seguiu para a etapa ${moved.stage.name}.`, "stage_moved");
    await logActivity(current._id, `Você aprovou o roteiro ${label}.`, "script_approved");
    await notifyTeam(current, `${current.name} aprovou o roteiro ${label}`, moved ? `O vídeo segue para a etapa ${moved.stage.name}.` : "");
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/scripts/:id/changes { part, text } */
export async function requestPublicScriptChange(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id)) return void notFound(res, "Roteiro");
    const request = validChangeRequest(req.body?.part, req.body?.text);
    if (!request) {
      res.status(400).json({ error: "Descreva o que precisa mudar." });
      return;
    }
    const script = await ClientScript.findOne({ _id: req.params.id, areaId: current._id });
    if (!script) return void notFound(res, "Roteiro");
    if (!canRequestScriptChange(script.status)) {
      res.status(409).json({ error: "Não é possível pedir alteração neste roteiro agora." });
      return;
    }
    const from = await cardStageNow(current, script.taskId);
    script.status = "alteracao";
    script.requests.push({ ...request, from: "client", authorName: current.name, at: new Date() } as never);
    await script.save();
    const label = script.code || script.title;
    const part = CHANGE_PART_LABELS[request.part];
    await decideCard(current, script.taskId, from, "changes", `Alteração pedida pelo cliente no roteiro ${label} (${part}): ${request.text}`);
    await logActivity(current._id, `Você pediu alteração no roteiro ${label} (${part}).`, "script_change");
    await notifyTeam(current, `${current.name} pediu alteração no roteiro ${label}`, `${part}: ${request.text}`);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Gravações ------------------------------ */

/** POST /public/client-area/:token/recordings/:id/confirm — só sem roteiro pendente. */
export async function confirmPublicRecording(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id)) return void notFound(res, "Gravação");
    const recording = await ClientRecording.findOne({ _id: req.params.id, areaId: current._id });
    if (!recording) return void notFound(res, "Gravação");
    const scripts = await ClientScript.find({ areaId: current._id });
    const state = recordingState(recording.status, recordingScripts(recording, scripts).map(scriptRef));
    if (!state.canConfirm) {
      const pending = state.pendingScripts.map((script) => script.code || script.title).join(", ");
      res.status(409).json({
        error: pending ? `Para confirmar esta data, aprove antes os roteiros: ${pending}.` : "Esta gravação não pode ser confirmada agora.",
      });
      return;
    }
    recording.status = "confirmada";
    recording.history.push({ status: "confirmada", note: "Presença confirmada pelo cliente.", at: new Date(), by: "client" } as never);
    await recording.save();
    await logActivity(current._id, `Você confirmou a gravação de ${shortDate(recording.date)}${recording.time ? `, ${recording.time}` : ""}.`, "recording_confirmed");
    await notifyTeam(current, `${current.name} confirmou a gravação de ${shortDate(recording.date)}`, recording.title);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/recordings/:id/reschedule { date, time?, reason? } */
export async function reschedulePublicRecording(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id)) return void notFound(res, "Gravação");
    const request = validRescheduleRequest(req.body, todayKey());
    if (typeof request === "string") {
      res.status(400).json({ error: request });
      return;
    }
    const recording = await ClientRecording.findOne({ _id: req.params.id, areaId: current._id });
    if (!recording) return void notFound(res, "Gravação");
    const scripts = await ClientScript.find({ areaId: current._id });
    if (!recordingState(recording.status, recordingScripts(recording, scripts).map(scriptRef)).canReschedule) {
      res.status(409).json({ error: "Esta gravação não pode ser remarcada agora." });
      return;
    }
    recording.status = "remarcacao_pedida";
    recording.rescheduleRequest = { ...request, at: new Date() };
    recording.teamReply = "";
    const when = `${shortDate(request.date)}${request.time ? `, ${request.time}` : ""}`;
    recording.history.push({ status: "remarcacao_pedida", note: `Pedido para ${when}${request.reason ? ` · ${request.reason}` : ""}`, at: new Date(), by: "client" } as never);
    await recording.save();
    await logActivity(current._id, `Você pediu para remarcar a gravação de ${shortDate(recording.date)} para ${when}.`, "recording_reschedule");
    await notifyTeam(current, `${current.name} pediu remarcação da gravação de ${shortDate(recording.date)}`, `Nova data: ${when}${request.reason ? ` · ${request.reason}` : ""}`);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Atas ------------------------------ */

/** POST /public/client-area/:token/meetings/:id/tasks/:taskId { done } — só tarefas manuais da Clínica. */
export async function togglePublicMeetingTask(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id) || !validId(req.params.taskId)) return void notFound(res, "Tarefa");
    const meeting = await ClientMeeting.findOne({ _id: req.params.id, areaId: current._id, published: true });
    const task = meeting?.tasks.id(req.params.taskId);
    if (!meeting || !task) return void notFound(res, "Tarefa");
    if (!clientCanToggleTask(task)) {
      res.status(403).json({ error: "Esta tarefa não pode ser marcada por aqui." });
      return;
    }
    const done = req.body?.done !== false;
    task.done = done;
    task.doneAt = done ? new Date() : undefined;
    await meeting.save();
    if (done) {
      await logActivity(current._id, `Você concluiu a tarefa "${task.text}" da ata ${meeting.title}.`, "meeting_task");
      await notifyTeam(current, `${current.name} concluiu uma tarefa da ata`, task.text);
    }
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/meetings/:id/ack — "Li e estou de acordo". */
export async function acknowledgePublicMeeting(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    if (!validId(req.params.id)) return void notFound(res, "Ata");
    const meeting = await ClientMeeting.findOne({ _id: req.params.id, areaId: current._id, published: true });
    if (!meeting) return void notFound(res, "Ata");
    if (!meeting.acknowledgedAt) {
      meeting.acknowledgedAt = new Date();
      await meeting.save();
      await logActivity(current._id, `Você confirmou a ata ${meeting.title}.`, "meeting_ack");
      await notifyTeam(current, `${current.name} confirmou a ata`, meeting.title);
    }
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Entregas ------------------------------ */

async function openDelivery(req: Request, res: Response) {
  if (!validId(req.params.id)) {
    notFound(res, "Vídeo");
    return null;
  }
  const delivery = await ClientDelivery.findOne({ _id: req.params.id, areaId: area(res)._id });
  if (!delivery) {
    notFound(res, "Vídeo");
    return null;
  }
  // Versão mais nova do mesmo vídeo: a anterior fica só para consulta.
  if (delivery.taskId && (await ClientDelivery.exists({ areaId: delivery.areaId, taskId: delivery.taskId, version: { $gt: delivery.version } }))) {
    res.status(409).json({ error: "Já existe uma versão mais nova deste vídeo. Responda nela." });
    return null;
  }
  return delivery;
}

const LOCKED = "Depois de aprovado ou com ajustes enviados, não dá mais para comentar.";

/** POST /public/client-area/:token/deliveries/:id/comments { seconds, text } */
export async function addPublicDeliveryComment(req: Request, res: Response, next: NextFunction) {
  try {
    const comment = validTimecodeComment(req.body?.seconds, req.body?.text);
    if (!comment) {
      res.status(400).json({ error: "Escreva o comentário e o momento do vídeo." });
      return;
    }
    const delivery = await openDelivery(req, res);
    if (!delivery) return;
    if (!deliveryOpen(delivery.status)) {
      res.status(409).json({ error: LOCKED });
      return;
    }
    if (delivery.comments.length >= 200) {
      res.status(400).json({ error: "Limite de comentários atingido." });
      return;
    }
    delivery.comments.push({ ...comment, at: new Date() } as never);
    await delivery.save();
    res.status(201).json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** DELETE /public/client-area/:token/deliveries/:id/comments/:commentId */
export async function deletePublicDeliveryComment(req: Request, res: Response, next: NextFunction) {
  try {
    const delivery = await openDelivery(req, res);
    if (!delivery) return;
    if (!deliveryOpen(delivery.status)) {
      res.status(409).json({ error: LOCKED });
      return;
    }
    const comment = validId(req.params.commentId) ? delivery.comments.find((item) => String(item._id) === req.params.commentId) : null;
    if (!comment) return void notFound(res, "Comentário");
    delivery.comments = delivery.comments.filter((item) => item !== comment);
    await delivery.save();
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/deliveries/:id/request-changes — precisa de ao menos um comentário. */
export async function requestPublicDeliveryChanges(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const delivery = await openDelivery(req, res);
    if (!delivery) return;
    if (!canRequestDeliveryChanges(delivery)) {
      res.status(409).json({ error: deliveryOpen(delivery.status) ? "Comente pelo menos um momento do vídeo antes de enviar os ajustes." : LOCKED });
      return;
    }
    const from = await cardStageNow(current, delivery.taskId);
    delivery.status = "ajuste";
    delivery.decidedAt = new Date();
    await delivery.save();
    const list = [...delivery.comments]
      .sort((a, b) => a.seconds - b.seconds)
      .map((comment) => `• ${formatTimecode(comment.seconds)} — ${comment.text}`)
      .join("\n");
    await decideCard(current, delivery.taskId, from, "changes", `Ajustes pedidos pelo cliente (versão ${delivery.version}):\n${list}`, { label: "Ajuste do cliente" });
    await logActivity(current._id, `Você enviou ${delivery.comments.length} ajuste(s) para ${delivery.title}.`, "delivery_changes");
    await notifyTeam(current, `${current.name} pediu ajustes em ${delivery.title}`, list.slice(0, 500));
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/deliveries/:id/approve */
export async function approvePublicDelivery(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const delivery = await openDelivery(req, res);
    if (!delivery) return;
    if (!deliveryOpen(delivery.status)) {
      res.status(409).json({ error: delivery.status === "aprovado" ? "Este vídeo já foi aprovado." : LOCKED });
      return;
    }
    const from = await cardStageNow(current, delivery.taskId);
    delivery.status = "aprovado";
    delivery.decidedAt = new Date();
    await delivery.save();
    await decideCard(current, delivery.taskId, from, "approve", `Vídeo ${delivery.title} (versão ${delivery.version}) aprovado pelo cliente na Área do cliente.`);
    await logActivity(current._id, `Você aprovou o vídeo ${delivery.title}.`, "delivery_approved");
    await notifyTeam(current, `${current.name} aprovou o vídeo ${delivery.title}`, `Versão ${delivery.version}`);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Materiais e imagens para aprovar ------------------------------ */

async function openApproval(req: Request, res: Response) {
  if (!validId(req.params.id)) {
    notFound(res, "Material");
    return null;
  }
  const approval = await ClientApproval.findOne({ _id: req.params.id, areaId: area(res)._id });
  if (!approval) {
    notFound(res, "Material");
    return null;
  }
  if (!canDecideApproval(approval.status)) {
    res.status(409).json({ error: approval.status === "aprovado" ? "Este item já foi aprovado." : "Os ajustes deste item já foram enviados." });
    return null;
  }
  return approval;
}

/** POST /public/client-area/:token/approvals/:id/approve — aprovado: o cartão vai para a próxima etapa. */
export async function approvePublicApproval(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const approval = await openApproval(req, res);
    if (!approval) return;
    const from = await cardStageNow(current, approval.taskId);
    approval.status = "aprovado";
    approval.decidedAt = new Date();
    await approval.save();
    const what = `${APPROVAL_KIND_LABELS[approval.kind]} ${approval.title}`;
    const moved = await decideCard(current, approval.taskId, from, "approve", `Cliente aprovou ${what} na Área do cliente.`);
    await logActivity(current._id, `Você aprovou ${approval.kind === "imagem" ? "a imagem" : "o material"} ${approval.title}.`, "approval_approved");
    await notifyTeam(current, `${current.name} aprovou ${what}`, moved ? `O cartão foi para ${moved.stage.name}.` : "");
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/approvals/:id/changes { text } — ajustes: o cartão volta uma etapa com o comentário. */
export async function requestPublicApprovalChanges(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 4000) : "";
    if (!text) {
      res.status(400).json({ error: "Descreva o que precisa mudar." });
      return;
    }
    const approval = await openApproval(req, res);
    if (!approval) return;
    const from = await cardStageNow(current, approval.taskId);
    approval.status = "ajustes";
    approval.clientComment = text;
    approval.decidedAt = new Date();
    await approval.save();
    const what = `${APPROVAL_KIND_LABELS[approval.kind]} ${approval.title}`;
    await decideCard(current, approval.taskId, from, "changes", `Ajustes pedidos pelo cliente em ${what}: ${text}`, { label: "Ajuste do cliente" });
    await logActivity(current._id, `Você pediu ajustes em ${approval.title}.`, "approval_changes");
    await notifyTeam(current, `${current.name} pediu ajustes em ${what}`, text.slice(0, 300));
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Combinados ------------------------------ */

/** POST /public/client-area/:token/uploads/sign — assinatura só para a pasta "arquivos". */
export function signPublicAreaUpload(_req: Request, res: Response) {
  const config = cloudinaryConfig();
  if (!config) {
    res.status(503).json({ error: "O envio de arquivos não está disponível. Envie um link (Drive, Dropbox...)." });
    return;
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder: "noma/arquivos", timestamp };
  res.json({ data: { cloudName: config.cloudName, apiKey: config.apiKey, timestamp, folder: params.folder, signature: signParams(params, config.apiSecret) } });
}

/** POST /public/client-area/:token/materials/:id/files { name, url } — arquivo enviado ou link externo. */
export async function addPublicMaterialFile(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const url = cleanUrl(req.body?.url);
    if (!url) {
      res.status(400).json({ error: "Envie um arquivo ou cole um link válido." });
      return;
    }
    const material = validId(req.params.id) ? current.materials.id(req.params.id) : null;
    if (!material) return void notFound(res, "Material");
    if (material.files.length >= 20) {
      res.status(400).json({ error: "Limite de arquivos deste item atingido." });
      return;
    }
    const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 200) : "Arquivo";
    material.files.push({ name, url, at: new Date() } as never);
    material.sentAt = new Date();
    await current.save();
    await logActivity(current._id, `Você enviou "${name}" para ${material.title}.`, "material_sent");
    await notifyTeam(current, `${current.name} enviou material: ${material.title}`, name);
    res.status(201).json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /public/client-area/:token/messages { text } */
export async function postPublicMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const current = area(res);
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 4000) : "";
    if (!text) {
      res.status(400).json({ error: "Escreva a mensagem." });
      return;
    }
    await ClientMessage.create({ areaId: current._id, from: "client", text, authorName: current.name });
    await notifyTeam(current, `Mensagem de ${current.name} na Área do cliente`, text.slice(0, 300));
    res.status(201).json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { Types, isValidObjectId } from "mongoose";
import Company from "../models/Company";
import Contact from "../models/Contact";
import Note from "../models/Note";
import Project from "../models/Project";
import Task from "../models/Task";
import ToolDocument from "../models/ToolDocument";
import {
  ClientActivity,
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
  CHANGE_PARTS,
  DECISION_STATUSES,
  MEETING_TASK_KINDS,
  MEETING_TASK_OWNERS,
  RECORDING_STATUSES,
  SCRIPT_STATUSES,
  SEND_KINDS,
  STAGE_PRESETS,
  cleanUrl,
  newAreaToken,
  normalizeStages,
  videoStageList,
  type RecordingStatus,
  type ScriptStatus,
} from "../lib/clientArea";
import { areaProjects, areaStages, areaTask, buildSnapshot, logActivity, placeCard, shortDate, taskStage } from "../lib/clientAreaData";
import { sendWhatsAppText, zapiReady } from "../lib/zapi";

/* Área do cliente — gestão interna (/client-areas, módulo Projetos). */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const str = (value: unknown, max = 2000) => (typeof value === "string" ? value.trim().slice(0, max) : undefined);
const oid = (value: unknown) => (typeof value === "string" && isValidObjectId(value) ? new Types.ObjectId(value) : undefined);
const oids = (value: unknown, max = 200) =>
  Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === "string" && isValidObjectId(item)))].slice(0, max).map((id) => new Types.ObjectId(id as string)) : undefined;
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : undefined;

async function loadArea(req: Request, res: Response) {
  const area = isValidObjectId(req.params.id) ? await ClientArea.findById(req.params.id) : null;
  if (!area) {
    res.status(404).json({ error: "Área do cliente não encontrada." });
    return null;
  }
  return area;
}

async function clientNames(areas: Pick<IClientArea, "contactId" | "companyId">[]) {
  const contactIds = areas.map((area) => area.contactId).filter((id): id is Types.ObjectId => Boolean(id));
  const companyIds = areas.map((area) => area.companyId).filter((id): id is Types.ObjectId => Boolean(id));
  const [contacts, companies] = await Promise.all([
    contactIds.length ? Contact.find({ _id: { $in: contactIds } }).select("name phone").lean() : [],
    companyIds.length ? Company.find({ _id: { $in: companyIds } }).select("name").lean() : [],
  ]);
  return {
    contacts: new Map(contacts.map((item) => [String(item._id), item])),
    companies: new Map(companies.map((item) => [String(item._id), item])),
  };
}

/** GET /client-areas */
export async function listClientAreas(_req: Request, res: Response, next: NextFunction) {
  try {
    const areas = await ClientArea.find().sort({ name: 1 });
    const names = await clientNames(areas);
    const unread = await ClientMessage.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { from: "client", readAt: { $exists: false } } },
      { $group: { _id: "$areaId", count: { $sum: 1 } } },
    ]);
    const unreadMap = new Map(unread.map((item) => [String(item._id), item.count]));
    const data = await Promise.all(
      areas.map(async (area) => {
        const snapshot = await buildSnapshot(area, { internal: true });
        return {
          id: String(area._id),
          name: area.name,
          sigla: area.sigla,
          cover: area.cover || "",
          token: area.token,
          isActive: area.isActive,
          contact: area.contactId ? { id: String(area.contactId), name: names.contacts.get(String(area.contactId))?.name || "" } : null,
          company: area.companyId ? { id: String(area.companyId), name: names.companies.get(String(area.companyId))?.name || "" } : null,
          attention: snapshot.counts.total,
          videos: snapshot.videos.length,
          unreadMessages: unreadMap.get(String(area._id)) || 0,
          pendingRequests: snapshot.recordings.filter((item) => item.status === "remarcacao_pedida").length + snapshot.scripts.filter((item) => item.status === "alteracao").length,
          lastVisitAt: area.lastVisitAt || null,
          updatedAt: area.updatedAt,
        };
      }),
    );
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** POST /client-areas { name?, sigla?, contactId?, companyId? } */
export async function createClientArea(req: Request, res: Response, next: NextFunction) {
  try {
    const contactId = oid(req.body?.contactId);
    const companyId = oid(req.body?.companyId);
    const [contact, company] = await Promise.all([
      contactId ? Contact.findById(contactId).select("name").lean() : null,
      companyId ? Company.findById(companyId).select("name").lean() : null,
    ]);
    if ((contactId && !contact) || (companyId && !company)) {
      res.status(400).json({ error: "Contato ou empresa não encontrado." });
      return;
    }
    const name = str(req.body?.name, 160) || company?.name || contact?.name || "";
    if (!name) {
      res.status(400).json({ error: "Informe o nome do cliente ou vincule um contato/empresa." });
      return;
    }
    const sigla =
      str(req.body?.sigla, 12) ||
      name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 3)
        .map((word) => word[0]!.toUpperCase())
        .join("");
    const area = await ClientArea.create({
      ownerId: req.user!._id,
      name,
      sigla,
      contactId: contact ? contactId : undefined,
      companyId: company ? companyId : undefined,
      token: newAreaToken(),
      plan: { name: "", videosPerMonth: 0, validity: "", deliveryDeadline: "até 7 dias úteis", extraInfo: "" },
      materials: [
        { title: "Logomarca", description: "Arquivo em boa resolução (PNG, SVG ou PDF)." },
        { title: "Autorização de uso de imagem", description: "Assinada pelas pessoas que aparecem nos vídeos." },
        { title: "Acesso ao Instagram", description: "Usuário com permissão de publicação ou convite de colaborador." },
      ],
    });
    res.status(201).json({ data: { id: String(area._id) } });
  } catch (error) {
    next(error);
  }
}

/** GET /client-areas/:id — tudo da área (visão interna) e opções para os vínculos. */
export async function getClientArea(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const names = await clientNames([area]);
    const contact = area.contactId ? names.contacts.get(String(area.contactId)) : null;
    const company = area.companyId ? names.companies.get(String(area.companyId)) : null;
    const snapshot = await buildSnapshot(area, { internal: true });

    // Projetos possíveis: os do contato/empresa e os já escolhidos.
    const or: Record<string, unknown>[] = [];
    if (area.contactId) or.push({ contactId: area.contactId });
    if (area.companyId) or.push({ companyId: area.companyId });
    if (area.projectIds.length) or.push({ _id: { $in: area.projectIds } });
    const [suggestedProjects, otherProjects] = await Promise.all([
      or.length ? Project.find({ $or: or }).select("name clientName status").sort({ updatedAt: -1 }).limit(100).lean() : [],
      // Qualquer projeto pode alimentar a área (ex.: quadro de outro contato da mesma clínica).
      Project.find({ isTemplate: { $ne: true }, status: { $ne: "cancelado" } }).select("name clientName status").sort({ updatedAt: -1 }).limit(300).lean(),
    ]);
    const suggestedIds = new Set(suggestedProjects.map((project) => String(project._id)));
    const candidateProjects = [...suggestedProjects, ...otherProjects.filter((project) => !suggestedIds.has(String(project._id)))];
    const used = await areaProjects(area);
    const tasks = used.length
      ? await Task.find({ projectId: { $in: used.map((project) => project._id) }, isTemplate: { $ne: true } }).select("title projectId done scriptId").sort({ createdAt: 1 }).lean()
      : [];
    const projectName = new Map(used.map((project) => [String(project._id), project.name]));

    // Roteiros da base ligados ao cliente (ou às demandas dele) e os mais recentes.
    const scriptOr: Record<string, unknown>[] = [];
    if (area.contactId) scriptOr.push({ "data.contactId": String(area.contactId) });
    if (area.companyId) scriptOr.push({ "data.companyId": String(area.companyId) });
    if (used.length) scriptOr.push({ "data.projectId": { $in: used.map((project) => String(project._id)) } });
    const [linkedScripts, recentScripts, notes] = await Promise.all([
      scriptOr.length ? ToolDocument.find({ tool: "script", $or: scriptOr }).select("title updatedAt").sort({ updatedAt: -1 }).limit(100).lean() : [],
      ToolDocument.find({ tool: "script" }).select("title updatedAt").sort({ updatedAt: -1 }).limit(30).lean(),
      area.contactId || used.length
        ? Note.find({ $or: [...(area.contactId ? [{ "links.contactId": area.contactId }] : []), ...(used.length ? [{ "links.projectId": { $in: used.map((p) => p._id) } }] : [])] })
            .select("title content createdAt")
            .sort({ createdAt: -1 })
            .limit(30)
            .lean()
        : [],
    ]);
    const scriptOptions = new Map<string, { id: string; title: string; linked: boolean }>();
    for (const doc of linkedScripts) scriptOptions.set(String(doc._id), { id: String(doc._id), title: doc.title, linked: true });
    for (const doc of recentScripts) if (!scriptOptions.has(String(doc._id))) scriptOptions.set(String(doc._id), { id: String(doc._id), title: doc.title, linked: false });

    res.json({
      data: {
        ...snapshot,
        settings: {
          token: area.token,
          isActive: area.isActive,
          contact: contact ? { id: String(area.contactId), name: contact.name, phone: contact.phone || "" } : null,
          company: company ? { id: String(area.companyId), name: company.name } : null,
          projectIds: area.projectIds.map(String),
          hiddenTaskIds: area.hiddenTaskIds.map(String),
          internalNotes: area.internalNotes,
          lastVisitAt: area.lastVisitAt || null,
          whatsappReady: await zapiReady().catch(() => false),
        },
        options: {
          projects: candidateProjects.map((project) => ({
            id: String(project._id),
            name: project.name,
            clientName: project.clientName || "",
            status: project.status,
            suggested: suggestedIds.has(String(project._id)),
          })),
          usedProjects: used.map((project) => ({ id: String(project._id), name: project.name })),
          phaseNames: [...new Set(used.flatMap((project) => (project.phases || []).map((phase) => phase.name.trim())).filter(Boolean))],
          stagePresets: STAGE_PRESETS,
          tasks: tasks.map((task) => ({ id: String(task._id), title: task.title, projectName: projectName.get(String(task.projectId)) || "", done: task.done, scriptId: task.scriptId ? String(task.scriptId) : null })),
          scripts: [...scriptOptions.values()],
          notes: notes.map((note) => ({ id: String(note._id), title: note.title, content: (note.content || "").slice(0, 6000), createdAt: note.createdAt })),
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

/** PATCH /client-areas/:id — dados, vínculos, combinados e observações internas. */
export async function updateClientArea(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = str(body.name, 160);
    if (name !== undefined) {
      if (!name) {
        res.status(400).json({ error: "Informe o nome do cliente." });
        return;
      }
      area.name = name;
    }
    if (str(body.sigla, 12) !== undefined) area.sigla = str(body.sigla, 12)!;
    if ("contactId" in body) area.contactId = oid(body.contactId);
    if ("companyId" in body) area.companyId = oid(body.companyId);
    if (oids(body.projectIds)) area.projectIds = oids(body.projectIds)!;
    if (oids(body.hiddenTaskIds, 2000)) area.hiddenTaskIds = oids(body.hiddenTaskIds, 2000)!;
    if ("cover" in body) {
      const cover = cleanUrl(body.cover);
      if (body.cover && !/^https:/i.test(cover)) {
        res.status(400).json({ error: "Imagem de capa inválida." });
        return;
      }
      area.cover = cover;
    }
    for (const key of ["startDate", "deliveryDate"] as const) {
      if (!(key in body)) continue;
      const value = str(body[key], 10) || "";
      if (value && !DATE_RE.test(value)) {
        res.status(400).json({ error: "Data inválida." });
        return;
      }
      area[key] = value;
    }
    if (area.startDate && area.deliveryDate && area.deliveryDate < area.startDate) {
      res.status(400).json({ error: "A entrega precisa ser depois do início." });
      return;
    }
    if (typeof body.isActive === "boolean") area.isActive = body.isActive;
    if ("videoStages" in body) {
      const existing = (await areaStages(area)).map((item) => item.id);
      const stages = normalizeStages(body.videoStages, existing);
      if (typeof stages === "string") {
        res.status(400).json({ error: stages });
        return;
      }
      area.set(
        "videoStages",
        stages.map(({ id, ...item }) => ({ ...item, _id: id ? new Types.ObjectId(id) : new Types.ObjectId() })),
      );
      // Etapas próprias dos vídeos: some o que foi apagado.
      const kept = new Set(area.videoStages.map((item) => String(item._id)));
      area.set(
        "videoCards",
        (area.videoCards || []).map((card) => ({
          taskId: card.taskId,
          stageId: card.stageId,
          autoStageId: card.autoStageId,
          movedAt: card.movedAt,
          stageIds: card.stageIds.filter((id) => kept.has(String(id))),
        })),
      );
    }
    if (str(body.internalNotes, 20000) !== undefined) area.internalNotes = str(body.internalNotes, 20000)!;
    if (body.plan && typeof body.plan === "object") {
      const plan = body.plan as Record<string, unknown>;
      area.plan = {
        name: str(plan.name, 160) ?? area.plan.name,
        videosPerMonth: Number.isFinite(Number(plan.videosPerMonth)) ? Math.max(0, Math.min(999, Math.round(Number(plan.videosPerMonth)))) : area.plan.videosPerMonth,
        validity: str(plan.validity, 160) ?? area.plan.validity,
        deliveryDeadline: str(plan.deliveryDeadline, 160) ?? area.plan.deliveryDeadline,
        extraInfo: str(plan.extraInfo, 4000) ?? area.plan.extraInfo,
      };
    }
    if (Array.isArray(body.teamContacts)) {
      area.teamContacts = body.teamContacts
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
        .slice(0, 20)
        .map((item) => ({ _id: oid(item.id) || new Types.ObjectId(), role: str(item.role, 80) || "", name: str(item.name, 120) || "", phone: str(item.phone, 40) || "", email: str(item.email, 160) || "" }))
        .filter((item) => item.name || item.role);
    }
    if (Array.isArray(body.materials)) {
      // Mantém arquivos e status dos itens que já existiam (pelo id).
      const current = new Map(area.materials.map((material) => [String(material._id), material]));
      const next = body.materials
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && Boolean(str(item.title, 160)))
        .slice(0, 40)
        .map((item) => {
          const existing = typeof item.id === "string" ? current.get(item.id) : undefined;
          return {
            _id: existing?._id || new Types.ObjectId(),
            title: str(item.title, 160)!,
            description: str(item.description, 1000) || "",
            status: existing?.status || "pending",
            files: existing?.files || [],
            sentAt: existing?.sentAt,
            receivedAt: existing?.receivedAt,
          };
        });
      area.set("materials", next);
    }
    await area.save();
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /client-areas/:id/token — gera um novo link (o anterior deixa de abrir). */
export async function regenerateClientAreaToken(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    area.token = newAreaToken();
    area.isActive = true;
    await area.save();
    res.json({ data: { token: area.token } });
  } catch (error) {
    next(error);
  }
}

/** DELETE /client-areas/:id — apaga a área e tudo dela (as demandas e roteiros da base ficam). */
export async function deleteClientArea(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const filter = { areaId: area._id };
    await Promise.all([
      ClientScript.deleteMany(filter),
      ClientRecording.deleteMany(filter),
      ClientDelivery.deleteMany(filter),
      ClientMeeting.deleteMany(filter),
      ClientMessage.deleteMany(filter),
      ClientActivity.deleteMany(filter),
      ClientApproval.deleteMany(filter),
    ]);
    await ClientArea.deleteOne({ _id: area._id });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Roteiros ------------------------------ */

function sectionsFrom(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .slice(0, 30)
    .map((item) => ({ title: str(item.title, 120) || "", text: str(item.text, 20000) || "" }))
    .filter((item) => item.title || item.text);
}

async function scriptAnnouncement(area: IClientArea, before: ScriptStatus | null, after: ScriptStatus, label: string) {
  if (after === before) return;
  if (after === "aguardando") await logActivity(area._id, `O roteiro ${label} está pronto e aguarda a sua aprovação.`, "script_sent");
}

/** POST /client-areas/:id/scripts { title, code?, scriptId?, taskId?, sections?, status? } */
export async function createAreaScript(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const body = req.body || {};
    const scriptId = oid(body.scriptId);
    const doc = scriptId ? await ToolDocument.findOne({ _id: scriptId, tool: "script" }).select("title").lean() : null;
    if (scriptId && !doc) {
      res.status(400).json({ error: "Roteiro da base não encontrado." });
      return;
    }
    const taskId = oid(body.taskId);
    const title = str(body.title, 200) || doc?.title || "";
    if (!title) {
      res.status(400).json({ error: "Informe o título do roteiro." });
      return;
    }
    const status = oneOf(SCRIPT_STATUSES, body.status) || "elaboracao";
    const script = await ClientScript.create({
      areaId: area._id,
      scriptId: doc ? scriptId : undefined,
      taskId,
      code: str(body.code, 40) || "",
      title,
      sections: sectionsFrom(body.sections) || [],
      status,
      approvedAt: status === "aprovado" ? new Date() : undefined,
    });
    await scriptAnnouncement(area, null, status, script.code || script.title);
    res.status(201).json({ data: { id: String(script._id) } });
  } catch (error) {
    next(error);
  }
}

/** PATCH /client-areas/:id/scripts/:scriptId { ..., reply? } */
export async function updateAreaScript(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const script = isValidObjectId(req.params.scriptId) ? await ClientScript.findOne({ _id: req.params.scriptId, areaId: area._id }) : null;
    if (!script) {
      res.status(404).json({ error: "Roteiro não encontrado." });
      return;
    }
    const body = req.body || {};
    const before = script.status;
    if (str(body.title, 200)) script.title = str(body.title, 200)!;
    if (str(body.code, 40) !== undefined) script.code = str(body.code, 40)!;
    if ("taskId" in body) script.taskId = oid(body.taskId);
    if ("scriptId" in body) {
      const scriptId = oid(body.scriptId);
      const doc = scriptId ? await ToolDocument.findOne({ _id: scriptId, tool: "script" }).select("_id").lean() : null;
      script.scriptId = doc ? scriptId : undefined;
    }
    const sections = sectionsFrom(body.sections);
    if (sections) script.set("sections", sections);
    const status = oneOf(SCRIPT_STATUSES, body.status);
    if (status) {
      script.status = status;
      script.approvedAt = status === "aprovado" ? script.approvedAt || new Date() : undefined;
    }
    const reply = str(body.reply, 4000);
    if (reply) script.requests.push({ part: oneOf(CHANGE_PARTS, body.replyPart) || "geral", text: reply, from: "team", authorName: req.user!.name || "Noma", at: new Date() } as never);
    await script.save();
    await scriptAnnouncement(area, before, script.status, script.code || script.title);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

export async function deleteAreaScript(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    if (isValidObjectId(req.params.scriptId)) {
      await ClientScript.deleteOne({ _id: req.params.scriptId, areaId: area._id });
      await ClientRecording.updateMany({ areaId: area._id }, { $pull: { scriptIds: new Types.ObjectId(req.params.scriptId) } });
    }
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Gravações ------------------------------ */

/** POST /client-areas/:id/recordings { title, date, time?, location?, taskIds?, scriptIds? } */
export async function createAreaRecording(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const body = req.body || {};
    const title = str(body.title, 200);
    const date = str(body.date, 10) || "";
    const time = str(body.time, 5) || "";
    if (!title || !DATE_RE.test(date) || (time && !TIME_RE.test(time))) {
      res.status(400).json({ error: "Informe o título e a data (e um horário válido, se houver)." });
      return;
    }
    const recording = await ClientRecording.create({
      areaId: area._id,
      title,
      date,
      time,
      location: str(body.location, 300) || "",
      status: "agendada",
      taskIds: oids(body.taskIds) || [],
      scriptIds: oids(body.scriptIds) || [],
      history: [{ status: "agendada", note: `${shortDate(date)}${time ? `, ${time}` : ""}`, by: "team" }],
    });
    await logActivity(area._id, `A gravação de ${title} foi agendada para ${shortDate(date)}${time ? `, ${time}` : ""}.`, "recording_scheduled");
    res.status(201).json({ data: { id: String(recording._id) } });
  } catch (error) {
    next(error);
  }
}

/**
 * PATCH /client-areas/:id/recordings/:recordingId
 * Mudar data/hora vira "Remarcada" (e atende o pedido de remarcação); `status` muda direto (Realizada...).
 */
export async function updateAreaRecording(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const recording = isValidObjectId(req.params.recordingId) ? await ClientRecording.findOne({ _id: req.params.recordingId, areaId: area._id }) : null;
    if (!recording) {
      res.status(404).json({ error: "Gravação não encontrada." });
      return;
    }
    const body = req.body || {};
    if (str(body.title, 200)) recording.title = str(body.title, 200)!;
    if (str(body.location, 300) !== undefined) recording.location = str(body.location, 300)!;
    if (oids(body.taskIds)) recording.taskIds = oids(body.taskIds)!;
    if (oids(body.scriptIds)) recording.scriptIds = oids(body.scriptIds)!;
    const reply = str(body.teamReply, 2000);
    if (reply !== undefined) recording.teamReply = reply;

    const date = str(body.date, 10);
    const time = str(body.time, 5);
    if ((date !== undefined && !DATE_RE.test(date)) || (time && !TIME_RE.test(time))) {
      res.status(400).json({ error: "Data ou horário inválido." });
      return;
    }
    const moved = (date !== undefined && date !== recording.date) || (time !== undefined && time !== recording.time);
    let status = oneOf(RECORDING_STATUSES, body.status) as RecordingStatus | undefined;
    if (moved) {
      recording.date = date ?? recording.date;
      recording.time = time ?? recording.time;
      status = status && status !== "remarcacao_pedida" ? status : "remarcada";
      recording.rescheduleRequest = undefined;
    }
    if (status && (status !== recording.status || moved)) {
      recording.status = status;
      const when = `${shortDate(recording.date)}${recording.time ? `, ${recording.time}` : ""}`;
      recording.history.push({ status, note: str(body.note, 1000) || (moved ? `Nova data: ${when}` : ""), at: new Date(), by: "team" } as never);
      if (status === "remarcada") await logActivity(area._id, `A gravação de ${recording.title} foi remarcada para ${when}.`, "recording_moved");
      if (status === "realizada") await logActivity(area._id, `A gravação de ${recording.title} foi realizada.`, "recording_done");
    }
    if (reply) await logActivity(area._id, `A Noma respondeu sobre a gravação de ${recording.title}.`, "recording_reply");
    await recording.save();
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

export async function deleteAreaRecording(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    if (isValidObjectId(req.params.recordingId)) await ClientRecording.deleteOne({ _id: req.params.recordingId, areaId: area._id });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Entregas ------------------------------ */

/** POST /client-areas/:id/deliveries { taskId?, title, videoUrl, downloadUrl? } — nova versão para revisar. */
export async function createAreaDelivery(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const body = req.body || {};
    const taskId = oid(body.taskId);
    const task = taskId ? await Task.findById(taskId).select("title").lean() : null;
    const title = str(body.title, 200) || task?.title || "";
    const videoUrl = cleanUrl(body.videoUrl);
    if (!title || !videoUrl) {
      res.status(400).json({ error: "Informe o título e o link do vídeo." });
      return;
    }
    const previous = taskId ? await ClientDelivery.findOne({ areaId: area._id, taskId }).sort({ version: -1 }).select("version").lean() : null;
    const version = previous ? previous.version + 1 : 1;
    const delivery = await ClientDelivery.create({ areaId: area._id, taskId: task ? taskId : undefined, title, version, videoUrl, downloadUrl: cleanUrl(body.downloadUrl), status: "revisar" });
    await logActivity(area._id, `A Noma enviou a ${version === 1 ? "primeira versão" : `versão ${version}`} de ${title}.`, "delivery_sent");
    res.status(201).json({ data: { id: String(delivery._id), version } });
  } catch (error) {
    next(error);
  }
}

/** PATCH /client-areas/:id/deliveries/:deliveryId { title?, videoUrl?, downloadUrl? } */
export async function updateAreaDelivery(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const delivery = isValidObjectId(req.params.deliveryId) ? await ClientDelivery.findOne({ _id: req.params.deliveryId, areaId: area._id }) : null;
    if (!delivery) {
      res.status(404).json({ error: "Entrega não encontrada." });
      return;
    }
    const body = req.body || {};
    if (str(body.title, 200)) delivery.title = str(body.title, 200)!;
    if ("videoUrl" in body && cleanUrl(body.videoUrl)) delivery.videoUrl = cleanUrl(body.videoUrl);
    if ("downloadUrl" in body) delivery.downloadUrl = cleanUrl(body.downloadUrl);
    await delivery.save();
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

export async function deleteAreaDelivery(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    if (isValidObjectId(req.params.deliveryId)) await ClientDelivery.deleteOne({ _id: req.params.deliveryId, areaId: area._id });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Atas ------------------------------ */

function meetingFields(body: Record<string, unknown>) {
  const decisions = Array.isArray(body.decisions)
    ? body.decisions
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && Boolean(str(item.text, 1000)))
        .slice(0, 50)
        .map((item) => ({ _id: oid(item.id) || new Types.ObjectId(), text: str(item.text, 1000)!, status: oneOf(DECISION_STATUSES, item.status) || "alinhado" }))
    : undefined;
  const tasks = Array.isArray(body.tasks)
    ? body.tasks
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && Boolean(str(item.text, 500)))
        .slice(0, 50)
        .map((item) => ({
          _id: oid(item.id) || new Types.ObjectId(),
          text: str(item.text, 500)!,
          owner: oneOf(MEETING_TASK_OWNERS, item.owner) || "noma",
          kind: oneOf(MEETING_TASK_KINDS, item.kind) || "manual",
          dueDate: typeof item.dueDate === "string" && DATE_RE.test(item.dueDate) ? item.dueDate : "",
          done: item.done === true,
        }))
    : undefined;
  return { decisions, tasks };
}

/** POST /client-areas/:id/meetings { title, date, summary, decisions, tasks, published?, noteId? } */
export async function createAreaMeeting(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const title = str(body.title, 200);
    if (!title) {
      res.status(400).json({ error: "Informe o título da ata." });
      return;
    }
    const { decisions, tasks } = meetingFields(body);
    const published = body.published === true;
    const meeting = await ClientMeeting.create({
      areaId: area._id,
      noteId: oid(body.noteId),
      title,
      date: typeof body.date === "string" && DATE_RE.test(body.date) ? body.date : "",
      summary: str(body.summary, 20000) || "",
      decisions: decisions || [],
      tasks: (tasks || []).map((task) => ({ ...task, doneAt: task.done ? new Date() : undefined })),
      published,
      publishedAt: published ? new Date() : undefined,
    });
    if (published) await logActivity(area._id, `A Noma publicou a ata ${title}.`, "meeting_published");
    res.status(201).json({ data: { id: String(meeting._id) } });
  } catch (error) {
    next(error);
  }
}

/** PATCH /client-areas/:id/meetings/:meetingId */
export async function updateAreaMeeting(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const meeting = isValidObjectId(req.params.meetingId) ? await ClientMeeting.findOne({ _id: req.params.meetingId, areaId: area._id }) : null;
    if (!meeting) {
      res.status(404).json({ error: "Ata não encontrada." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (str(body.title, 200)) meeting.title = str(body.title, 200)!;
    if (typeof body.date === "string" && (body.date === "" || DATE_RE.test(body.date))) meeting.date = body.date;
    if (str(body.summary, 20000) !== undefined) meeting.summary = str(body.summary, 20000)!;
    const { decisions, tasks } = meetingFields(body);
    if (decisions) meeting.set("decisions", decisions);
    if (tasks) {
      const before = new Map(meeting.tasks.map((task) => [String(task._id), task]));
      meeting.set(
        "tasks",
        tasks.map((task) => {
          const old = before.get(String(task._id));
          return { ...task, doneAt: task.done ? old?.doneAt || new Date() : undefined };
        }),
      );
    }
    const wasPublished = meeting.published;
    if (typeof body.published === "boolean") {
      meeting.published = body.published;
      if (body.published && !wasPublished) meeting.publishedAt = new Date();
    }
    await meeting.save();
    if (meeting.published && !wasPublished) await logActivity(area._id, `A Noma publicou a ata ${meeting.title}.`, "meeting_published");
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

export async function deleteAreaMeeting(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    if (isValidObjectId(req.params.meetingId)) await ClientMeeting.deleteOne({ _id: req.params.meetingId, areaId: area._id });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Materiais e mensagens ------------------------------ */

/** POST /client-areas/:id/materials/:materialId/receive { received } — "Recebido pela Noma". */
export async function receiveAreaMaterial(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const material = isValidObjectId(req.params.materialId) ? area.materials.id(req.params.materialId) : null;
    if (!material) {
      res.status(404).json({ error: "Material não encontrado." });
      return;
    }
    const received = req.body?.received !== false;
    material.status = received ? "received" : "pending";
    material.receivedAt = received ? new Date() : undefined;
    await area.save();
    if (received) await logActivity(area._id, `A Noma recebeu: ${material.title}.`, "material_received");
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /client-areas/:id/messages { text, whatsapp? } — resposta da equipe (aparece na área; WhatsApp opcional). */
export async function replyAreaMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    const text = str(req.body?.text, 4000);
    if (!text) {
      res.status(400).json({ error: "Escreva a mensagem." });
      return;
    }
    let viaWhatsApp = false;
    let whatsappError = "";
    if (req.body?.whatsapp === true) {
      const contact = area.contactId ? await Contact.findById(area.contactId).select("phone").lean() : null;
      try {
        if (!contact?.phone) throw new Error("O contato vinculado não tem telefone.");
        await sendWhatsAppText(contact.phone, `${text}\n\n— ${req.user!.name || "Noma"} (Área do cliente)`, { sentBy: { _id: req.user!._id, name: req.user!.name } });
        viaWhatsApp = true;
      } catch (error) {
        whatsappError = error instanceof Error ? error.message : "Não foi possível enviar pelo WhatsApp.";
      }
    }
    await ClientMessage.create({ areaId: area._id, from: "team", text, authorName: req.user!.name || "Noma", viaWhatsApp });
    await ClientMessage.updateMany({ areaId: area._id, from: "client", readAt: { $exists: false } }, { $set: { readAt: new Date() } });
    res.status(201).json({ data: { ok: true, viaWhatsApp, whatsappError } });
  } catch (error) {
    next(error);
  }
}

/** POST /client-areas/:id/messages/read */
export async function markAreaMessagesRead(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    await ClientMessage.updateMany({ areaId: area._id, from: "client", readAt: { $exists: false } }, { $set: { readAt: new Date() } });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ Quadro de vídeos ------------------------------ */

async function loadAreaTask(req: Request, res: Response) {
  const area = await loadArea(req, res);
  if (!area) return null;
  const task = await areaTask(area, req.params.taskId);
  if (!task) {
    res.status(404).json({ error: "Demanda não encontrada nos projetos desta área." });
    return null;
  }
  return { area, task };
}

/**
 * PATCH /client-areas/:id/videos/:taskId { stageId?, stageIds? }
 * `stageIds` = etapas próprias do vídeo (vazio = as da área); `stageId` = arrastar o cartão para a etapa.
 */
export async function updateAreaVideo(req: Request, res: Response, next: NextFunction) {
  try {
    const found = await loadAreaTask(req, res);
    if (!found) return;
    const { area, task } = found;
    const stages = await areaStages(area);
    const valid = new Set(stages.map((item) => item.id));
    const body = (req.body || {}) as Record<string, unknown>;

    if (Array.isArray(body.stageIds)) {
      const ids = [...new Set(body.stageIds.filter((id): id is string => typeof id === "string" && valid.has(id)))];
      if (ids.length && videoStageList(stages, ids).length < 2) {
        res.status(400).json({ error: "Escolha pelo menos uma etapa além da final." });
        return;
      }
      const card = (area.videoCards || []).find((item) => String(item.taskId) === String(task._id));
      const entry = { ...(card ? { stageId: card.stageId, autoStageId: card.autoStageId, movedAt: card.movedAt } : {}), taskId: task._id, stageIds: ids.map((id) => new Types.ObjectId(id)) };
      const updated = await ClientArea.updateOne({ _id: area._id, "videoCards.taskId": task._id }, { $set: { "videoCards.$.stageIds": entry.stageIds } });
      if (!updated.matchedCount) await ClientArea.updateOne({ _id: area._id }, { $push: { videoCards: entry } });
      area.set("videoCards", [...(area.videoCards || []).filter((item) => String(item.taskId) !== String(task._id)), entry]);
    }

    if (typeof body.stageId === "string") {
      if (!valid.has(body.stageId)) {
        res.status(400).json({ error: "Etapa não encontrada." });
        return;
      }
      const before = await taskStage(area, task._id);
      if (before?.stageId !== body.stageId) {
        const moved = await placeCard(area, task._id, body.stageId, {
          comment: `Movido para a etapa ${stages.find((item) => item.id === body.stageId)?.name || ""} no quadro da Área do cliente.`,
          authorName: req.user?.name || "Equipe",
        });
        if (moved) await logActivity(area._id, `${task.title} está agora na etapa ${moved.stage.name}.`, "stage_moved");
      }
    }
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /client-areas/:id/videos/:taskId/send { kind, title?, text?, scriptId?, url?, downloadUrl?, note? }
 * "Enviar para aprovação do cliente": roteiro (Roteiros), vídeo/entrega (Entregas), material ou imagem (Entregas).
 */
export async function sendAreaVideoForApproval(req: Request, res: Response, next: NextFunction) {
  try {
    const found = await loadAreaTask(req, res);
    if (!found) return;
    const { area, task } = found;
    const body = (req.body || {}) as Record<string, unknown>;
    const kind = oneOf(SEND_KINDS, body.kind);
    if (!kind) {
      res.status(400).json({ error: "Escolha o que enviar." });
      return;
    }

    if (kind === "roteiro") {
      const scriptId = oid(body.scriptId);
      const doc = scriptId ? await ToolDocument.findOne({ _id: scriptId, tool: "script" }).select("title").lean() : null;
      if (scriptId && !doc) {
        res.status(400).json({ error: "Roteiro da base não encontrado." });
        return;
      }
      const text = str(body.text, 20000) || "";
      // Reaproveita o roteiro da demanda que ainda não foi aprovado (nova rodada).
      let script = await ClientScript.findOne({ areaId: area._id, taskId: task._id, status: { $ne: "aprovado" } }).sort({ updatedAt: -1 });
      if (!script && !doc && !text) {
        res.status(400).json({ error: "Escolha um roteiro da base ou escreva o roteiro." });
        return;
      }
      if (!script) {
        script = new ClientScript({ areaId: area._id, taskId: task._id, code: str(body.code, 40) || "", title: str(body.title, 200) || doc?.title || task.title, sections: [] });
      } else if (str(body.title, 200)) {
        script.title = str(body.title, 200)!;
      }
      if (doc) script.scriptId = scriptId;
      if (text) script.set("sections", [{ title: "Roteiro", text }]);
      if (!script.scriptId && !script.sections.length) {
        res.status(400).json({ error: "Escolha um roteiro da base ou escreva o roteiro." });
        return;
      }
      script.status = "aguardando";
      script.approvedAt = undefined;
      await script.save();
      await logActivity(area._id, `O roteiro ${script.code || script.title} está pronto e aguarda a sua aprovação.`, "script_sent");
      res.status(201).json({ data: { id: String(script._id), tab: "roteiros" } });
      return;
    }

    const url = cleanUrl(body.url);
    if (!url) {
      res.status(400).json({ error: kind === "video" ? "Cole o link do vídeo." : "Envie o arquivo ou cole um link válido." });
      return;
    }

    if (kind === "video") {
      const title = str(body.title, 200) || task.title;
      const previous = await ClientDelivery.findOne({ areaId: area._id, taskId: task._id }).sort({ version: -1 }).select("version").lean();
      const version = previous ? previous.version + 1 : 1;
      const delivery = await ClientDelivery.create({ areaId: area._id, taskId: task._id, title, version, videoUrl: url, downloadUrl: cleanUrl(body.downloadUrl), status: "revisar" });
      await logActivity(area._id, `A Noma enviou a ${version === 1 ? "primeira versão" : `versão ${version}`} de ${title}.`, "delivery_sent");
      res.status(201).json({ data: { id: String(delivery._id), tab: "entregas" } });
      return;
    }

    const title = str(body.title, 200) || task.title;
    const approval = await ClientApproval.create({
      areaId: area._id,
      taskId: task._id,
      kind,
      title,
      note: str(body.note, 2000) || "",
      url,
      status: "aguardando",
      sentByName: req.user?.name || "",
    });
    await logActivity(area._id, `A Noma enviou ${kind === "imagem" ? "a imagem" : "o material"} ${title} para a sua aprovação.`, "approval_sent");
    res.status(201).json({ data: { id: String(approval._id), tab: "entregas" } });
  } catch (error) {
    next(error);
  }
}

/** DELETE /client-areas/:id/approvals/:approvalId — retira o material/imagem da área. */
export async function deleteAreaApproval(req: Request, res: Response, next: NextFunction) {
  try {
    const area = await loadArea(req, res);
    if (!area) return;
    if (isValidObjectId(req.params.approvalId)) await ClientApproval.deleteOne({ _id: req.params.approvalId, areaId: area._id });
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

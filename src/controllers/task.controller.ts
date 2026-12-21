import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Lead from "../models/Lead";
import Task, { type ITask } from "../models/Task";
import Project from "../models/Project";
import User from "../models/User";
import { notify } from "../lib/notifications";
import { applyCompletionSpace, onDemandCompleted } from "../lib/demandCompletion";
import { demandSnapshot, emitChangeRequest, emitDemandChanges } from "../lib/alerts/events";
import { projectScope } from "../lib/projectAccess";
import { recordScope } from "../lib/ownership";
import { removeEvent, syncTask } from "../lib/googleCalendar";
import { acrossOrgs, currentOrgId } from "../lib/tenant";
import { MAX_STEPS, applyDemandFields, applyStepChange, reorderSteps, stepDueDate, stepText, withDemandLinks } from "../lib/taskFields";
import { saveTaskAtomic } from "../lib/taskAtomic";
import { applyDemandTransitions, historyEntry } from "../lib/demandHistory";
import { FINISH_STAY } from "../lib/demandFlow";
import { CHANGE_LABEL_COLOR, CHANGE_LABEL_NAME, canRequestChange, changeRequestText, planChangeRequest } from "../lib/demandFlow";
import TaskLabel from "../models/TaskLabel";
import { labelKey } from "../lib/taskLabels";
import { stripTaskDocuments } from "../lib/projectMemberAccess";
import { attachmentsToFiles } from "../lib/fileEntries";
import { cloudinaryConfig } from "../lib/cloudinary";
import {
  decorateTasks,
  findAccessibleTask,
  normalizeAssignees,
  notifyNewMembers,
  memberOrStepFilter,
  taskLink,
  taskListScope,
  taskRecordScope,
  taskSections,
} from "../lib/taskAccess";
import { projectSections } from "../lib/projectAccess";
import { orgPeopleFilter } from "../lib/orgPeople";

/** Quem vê todas as atividades da empresa (admin ou equivalente). */
function seesAllTasks(req: Request) {
  return Object.keys(taskRecordScope(req)).length === 0;
}

/** Pessoa ativa da empresa atual (responsável por uma etapa). */
async function validOrgUserId(value: unknown) {
  if (typeof value !== "string" || !isValidObjectId(value)) return undefined;
  const orgId = currentOrgId();
  const exists = await User.exists({
    _id: value,
    isActive: { $ne: false },
    ...(orgId ? await orgPeopleFilter(orgId) : {}),
  });
  return exists ? new Types.ObjectId(value) : undefined;
}

async function validUserId(value: unknown) {
  if (typeof value !== "string" || !isValidObjectId(value)) return undefined;
  return (await User.exists({ _id: value })) ? new Types.ObjectId(value) : undefined;
}

/** Etapas (id e nome) do projeto da demanda e o destino dos cartões finalizados. */
async function projectFlow(projectId: unknown) {
  const project = projectId ? await Project.findById(projectId).select("phases._id phases.name finishPhaseId").lean() : null;
  return { phases: (project?.phases || []).map((phase) => ({ _id: phase._id, name: phase.name })), finishPhaseId: project?.finishPhaseId || "" };
}

async function projectPhases(projectId: unknown) {
  return (await projectFlow(projectId)).phases;
}

async function applyBody(req: Request, task: ITask, body: Record<string, unknown>) {
  if (typeof body.title === "string" && body.title.trim()) task.title = body.title.trim();
  if (typeof body.notes === "string") task.notes = body.notes;
  if (typeof body.type === "string") task.type = body.type.trim();
  if (typeof body.dueDate === "string") task.dueDate = body.dueDate.slice(0, 10);
  if (typeof body.time === "string") task.time = body.time.slice(0, 5);
  if (body.duration !== undefined) task.duration = Math.min(1440, Math.max(5, Math.round(Number(body.duration) || 60)));
  if (typeof body.status === "string" && ["todo", "doing", "done"].includes(body.status)) {
    task.status = body.status as ITask["status"];
  } else if (typeof body.done === "boolean") {
    task.done = body.done;
  }
  if (body.leadId !== undefined) {
    task.leadId = typeof body.leadId === "string" && isValidObjectId(body.leadId) ? (body.leadId as never) : undefined;
  }
  if (body.ownerId !== undefined) {
    const ownerId = await validUserId(body.ownerId);
    if (ownerId) task.ownerId = ownerId;
  }
  if (body.assigneeIds !== undefined) task.assigneeIds = normalizeAssignees(body.assigneeIds, task.ownerId);
  else if (task.isModified("ownerId")) task.assigneeIds = task.assigneeIds.filter((id) => String(id) !== String(task.ownerId));
  applyDemandFields(task, body);
  await applyCompletionSpace(req, task, body.completionSpace);
  // "Mostrar no CRM de projetos": desligado, a atividade fica só nas Atividades (fora do quadro do projeto).
  if (typeof body.hiddenFromProjectBoard === "boolean") task.hiddenFromProjectBoard = body.hiddenFromProjectBoard;
  // Etapa: só entre as etapas do projeto da demanda.
  if (body.phaseId !== undefined && task.projectId) {
    const phaseId = typeof body.phaseId === "string" ? body.phaseId : "";
    const phases = await projectPhases(task.projectId);
    task.phaseId = phases.some((phase) => String(phase._id) === phaseId) ? new Types.ObjectId(phaseId) : undefined;
  }
}

/**
 * Quem só vê as próprias atividades e passa a responsabilidade para outra pessoa continua
 * como membro (senão perderia o acesso à atividade que acabou de criar/editar).
 */
function keepActorAccess(req: Request, task: ITask) {
  if (seesAllTasks(req)) return;
  const actor = String(req.user!._id);
  if (String(task.ownerId) === actor || task.assigneeIds.some((id) => String(id) === actor)) return;
  task.assigneeIds.push(req.user!._id as Types.ObjectId);
}

/** Saída da API: nomes/fotos; os comentários completos só no detalhe. */
async function present<T extends { ownerId?: unknown; assigneeIds?: unknown[]; comments?: unknown[] }>(tasks: T[], withComments = false) {
  const data = (await decorateTasks(tasks)).map((task) => withDemandLinks(task as typeof task & { customFields?: { label: string; value: string }[] }));
  return withComments ? data : data.map(({ comments: _comments, ...rest }) => rest);
}

/** GET /tasks?leadId=&projectId=&status=pending|done&from=YYYY-MM-DD&to=YYYY-MM-DD&ownerId= */
export async function listTasks(req: Request, res: Response, next: NextFunction) {
  try {
    let filter: Record<string, unknown> = { ...taskListScope(req) };
    if (typeof req.query.leadId === "string" && isValidObjectId(req.query.leadId)) {
      // No painel da negociação, mostra as atividades dela de qualquer pessoa com acesso.
      filter = { leadId: req.query.leadId };
      const lead = await Lead.exists({ _id: req.query.leadId, ...recordScope(req) });
      if (!lead) {
        res.json({ data: [] });
        return;
      }
    }
    if (typeof req.query.projectId === "string" && isValidObjectId(req.query.projectId)) {
      // Demandas do projeto: de qualquer responsável, para quem acessa o projeto.
      filter = { projectId: req.query.projectId };
      const project = await Project.findOne({ _id: req.query.projectId, ...projectScope(req) }).select("ownerId supervisorId memberAccess").lean();
      if (!project) {
        res.json({ data: [] });
        return;
      }
      // Equipe com "só as suas demandas".
      if (!projectSections(req, project).includes("demandas")) filter = { ...filter, ...memberOrStepFilter(req.user!._id) };
    }
    if (req.query.status === "pending") filter.done = false;
    if (req.query.status === "done") filter.done = true;
    const from = typeof req.query.from === "string" ? req.query.from : "";
    const to = typeof req.query.to === "string" ? req.query.to : "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) filter.dueDate = { $gte: from, $lte: to };
    const docs = await Task.find(filter).sort({ done: 1, dueDate: 1, createdAt: 1 }).lean();
    // Sem data vai para o fim da lista de pendentes.
    docs.sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        `${a.dueDate || "9999"} ${a.time || "99:99"}`.localeCompare(`${b.dueDate || "9999"} ${b.time || "99:99"}`),
    );
    const data = await present(docs);
    // Agenda: compromissos da própria pessoa nas outras empresas em que ela trabalha (só leitura).
    if (req.query.otherOrgs === "1" && !filter.leadId && !filter.projectId) {
      res.json({ data: [...data, ...(await otherOrgTasks(req, filter.dueDate))] });
      return;
    }
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/**
 * Compromissos com data de quem está logado nas outras empresas que essa pessoa acessa
 * (ex.: uma reunião marcada pelo link de agendamento de outra empresa). Vêm marcados com `orgId` e `orgName`.
 */
async function otherOrgTasks(req: Request, dueDate: unknown) {
  const current = currentOrgId();
  const others = (req.access?.orgs || []).filter((org) => org._id !== current);
  if (!others.length) return [];
  const names = new Map(others.map((org) => [org._id, org.name]));
  const docs = await acrossOrgs(() =>
    Task.find({
      ownerId: req.user!._id,
      orgId: { $in: others.map((org) => org._id) },
      dueDate: dueDate || { $ne: "" },
    })
      .select("-comments")
      .sort({ dueDate: 1, time: 1 })
      .limit(500)
      .lean()
      .exec(),
  );
  return docs.map((task) => ({ ...task, ownerName: req.user!.name, leadName: "", orgName: names.get(String(task.orgId)) || "" }));
}

/** GET /tasks/:id — detalhe com comentários (painel da atividade). */
export async function getTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    // Anexos antigos ({ nome, link }) passam para "Arquivos" (uma vez só).
    if (task.attachments?.length) {
      for (const file of attachmentsToFiles(task.attachments, cloudinaryConfig()?.cloudName)) {
        task.files.push({ ...file, uploadedByName: "", createdAt: task.updatedAt || new Date() });
      }
      task.set("attachments", []);
      await saveTaskAtomic(task);
    }
    const [data] = await present([task.toObject()], true);
    // Equipe sem "Arquivos" ou "Roteiro" no projeto: a demanda vem sem eles.
    const sections = await taskSections(req, task);
    res.json({ data: stripTaskDocuments(data as unknown as Record<string, unknown>, sections) });
  } catch (error) {
    next(error);
  }
}

export async function createTask(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const task = new Task({ ownerId: req.user!._id });
    // Demanda de um projeto criada pelas Atividades: só em projetos a que a pessoa tem acesso.
    if (typeof body.projectId === "string" && isValidObjectId(body.projectId)) {
      const project = await Project.findOne({ _id: body.projectId, ...projectScope(req) }).select("phases._id leadId").lean();
      if (!project) {
        res.status(404).json({ error: "Projeto não encontrado." });
        return;
      }
      task.projectId = project._id;
      if (project.leadId && body.leadId === undefined) task.leadId = project.leadId;
      if (project.phases?.[0] && body.phaseId === undefined) task.phaseId = project.phases[0]._id;
    }
    await applyBody(req, task, body);
    if (!task.title) {
      res.status(400).json({ error: "Informe o título da atividade." });
      return;
    }
    keepActorAccess(req, task);
    await task.save();
    await syncTask(task);
    await notifyNewMembers(req, task, [req.user!._id]);
    await emitDemandChanges(req, null, task);
    const [data] = await present([task.toObject()], true);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function updateTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    const previousOwner = String(task.ownerId);
    const previousMembers = [task.ownerId, ...task.assigneeIds].map(String);
    const wasDone = task.done;
    const alertBefore = demandSnapshot(task);
    const previousPhase = task.phaseId;
    // Atividade sem projeto enviada para um quadro ("Caixa de entrada"): só em projetos a que a pessoa tem acesso.
    if (!task.projectId && typeof req.body?.projectId === "string" && isValidObjectId(req.body.projectId)) {
      const project = await Project.findOne({ _id: req.body.projectId, ...projectScope(req) }).select("phases._id leadId").lean();
      if (!project) {
        res.status(404).json({ error: "Projeto não encontrado." });
        return;
      }
      task.projectId = project._id;
      if (project.leadId && !task.leadId) task.leadId = project.leadId;
      if (project.phases?.[0] && req.body.phaseId === undefined) task.phaseId = project.phases[0]._id;
    }
    await applyBody(req, task, (req.body || {}) as Record<string, unknown>);
    // Demanda de projeto: etapa final conclui, sair dela reabre; registro de atividades.
    const { phases, finishPhaseId } = await projectFlow(task.projectId);
    // Concluir/reabrir pelas Atividades também move o cartão no quadro do projeto (etapa final).
    applyDemandTransitions(task, phases, { done: wasDone, phaseId: previousPhase }, req.user, new Date(), {
      syncPhase: true,
      finish: req.body?.stay === true ? FINISH_STAY : finishPhaseId,
      explicitDone: typeof req.body?.done === "boolean",
    });
    // Quem passou a própria atividade para outra pessoa continua com acesso.
    if (String(task.ownerId) !== previousOwner && previousOwner === String(req.user!._id)) keepActorAccess(req, task);
    // O evento do Google Agenda é do responsável: troca de dono remove do antigo e cria no novo.
    if (String(task.ownerId) !== previousOwner && task.googleEventId) {
      await removeEvent(previousOwner, task.googleEventId);
      task.googleEventId = "";
    }
    const completed = task.isModified("done") || task.isModified("status");
    // Gravação atômica: sem "No matching document found ... version" quando duas pessoas salvam juntas.
    const saved = await saveTaskAtomic(task);
    await syncTask(saved);
    await notifyNewMembers(req, saved, previousMembers);
    // Atividade concluída numa negociação conta como último contato.
    if (completed && saved.done && saved.leadId) await Lead.updateOne({ _id: saved.leadId }, { $set: { lastContactAt: new Date() } }, { timestamps: false });
    // Demanda de projeto concluída: avisa a equipe e posta no espaço de avisos do projeto.
    if (!wasDone && saved.done) await onDemandCompleted(req, saved);
    await emitDemandChanges(req, alertBefore, saved);
    const [data] = await present([saved.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function deleteTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    await task.deleteOne();
    if (task.googleEventId) await removeEvent(String(task.ownerId), task.googleEventId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/** Atividade atual (depois de uma gravação atômica) ou 404. */
async function freshOr404(res: Response, id: unknown, message = "Atividade não encontrada.") {
  const task = await Task.findById(id);
  if (!task) res.status(404).json({ error: message });
  return task;
}

/** POST /tasks/:id/comments { text } */
export async function addTaskComment(req: Request, res: Response, next: NextFunction) {
  try {
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 5000) : "";
    if (!text) {
      res.status(400).json({ error: "Escreva o comentário." });
      return;
    }
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    // $push atômico: dois comentários ao mesmo tempo não se perdem.
    const saved = await Task.findOneAndUpdate(
      { _id: task._id },
      { $push: { comments: { userId: req.user!._id, userName: req.user!.name, text, at: new Date() } } },
      { new: true, runValidators: true },
    );
    if (!saved) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    await notify(
      [saved.ownerId, ...saved.assigneeIds].filter((id) => String(id) !== String(req.user!._id)),
      {
        type: "task_comment",
        title: `${req.user!.name} comentou em: ${saved.title}`,
        body: text.length > 140 ? `${text.slice(0, 140)}…` : text,
        link: taskLink(saved),
      },
    );
    const [data] = await present([saved.toObject()], true);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/** DELETE /tasks/:id/comments/:commentId — só o autor (ou admin) apaga. */
export async function deleteTaskComment(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    const comment = task?.comments.id(String(req.params.commentId));
    if (!task || !comment) {
      res.status(404).json({ error: "Comentário não encontrado." });
      return;
    }
    if (String(comment.userId) !== String(req.user!._id) && req.user!.role !== "admin") {
      res.status(403).json({ error: "Só quem escreveu pode apagar o comentário." });
      return;
    }
    const saved = await Task.findOneAndUpdate({ _id: task._id }, { $pull: { comments: { _id: comment._id } } }, { new: true });
    const [data] = await present([(saved || task).toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** POST /tasks/:id/steps { text } — nova etapa no fim do checklist da demanda. */
export async function addTaskStep(req: Request, res: Response, next: NextFunction) {
  try {
    const text = stepText(req.body?.text);
    if (!text) {
      res.status(400).json({ error: "Escreva a etapa." });
      return;
    }
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    if (task.steps.length >= MAX_STEPS) {
      res.status(400).json({ error: `Limite de ${MAX_STEPS} etapas por demanda.` });
      return;
    }
    await Task.updateOne({ _id: task._id }, { $push: { steps: { text, done: false } } }, { runValidators: true });
    const saved = await freshOr404(res, task._id);
    if (!saved) return;
    const [data] = await present([saved.toObject()], true);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/**
 * PATCH /tasks/:id/steps/:stepId { done?, text?, dueDate?, assigneeId? } — marcar grava quando e quem
 * (não conclui a demanda). Gravação atômica na etapa (`steps.$`): não depende da ordem nem da versão.
 */
export async function updateTaskStep(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    const step = task?.steps.id(String(req.params.stepId));
    if (!task || !step) {
      res.status(404).json({ error: "Etapa não encontrada." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const previousAssignee = step.assigneeId ? String(step.assigneeId) : "";
    const error = applyStepChange(step, body, { _id: req.user!._id, name: req.user!.name });
    if (error) {
      res.status(400).json({ error });
      return;
    }
    if (body.assigneeId !== undefined) {
      if (body.assigneeId === null || body.assigneeId === "") step.assigneeId = undefined;
      else {
        const assigneeId = await validOrgUserId(body.assigneeId);
        if (!assigneeId) {
          res.status(400).json({ error: "Pessoa não encontrada." });
          return;
        }
        step.assigneeId = assigneeId;
      }
    }
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, 1> = {};
    const put = (key: string, value: unknown) => {
      if (value === undefined) $unset[`steps.$.${key}`] = 1;
      else $set[`steps.$.${key}`] = value;
    };
    if (body.text !== undefined) put("text", step.text);
    if (body.dueDate !== undefined) put("dueDate", stepDueDate(body.dueDate) ?? "");
    if (body.done !== undefined) {
      put("done", step.done);
      put("doneAt", step.doneAt);
      put("doneBy", step.doneBy);
      put("doneByName", step.doneByName || "");
    }
    if (body.assigneeId !== undefined) put("assigneeId", step.assigneeId);
    if (Object.keys($set).length || Object.keys($unset).length) {
      await Task.updateOne(
        { _id: task._id, "steps._id": step._id },
        { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
        { runValidators: true },
      );
    }
    const saved = await freshOr404(res, task._id, "Etapa não encontrada.");
    if (!saved) return;
    const assignee = step.assigneeId ? String(step.assigneeId) : "";
    if (assignee && assignee !== previousAssignee && assignee !== String(req.user!._id)) {
      await notify([assignee], {
        type: "task_step",
        title: `Etapa para você: ${step.text}`,
        body: `Demanda "${saved.title}"${step.dueDate ? ` · prazo ${step.dueDate.split("-").reverse().join("/")}` : ""} · por ${req.user!.name}.`,
        link: taskLink(saved),
        pref: "mentions",
      });
    }
    const [data] = await present([saved.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** DELETE /tasks/:id/steps/:stepId */
export async function deleteTaskStep(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    const step = task?.steps.id(String(req.params.stepId));
    if (!task || !step) {
      res.status(404).json({ error: "Etapa não encontrada." });
      return;
    }
    await Task.updateOne({ _id: task._id }, { $pull: { steps: { _id: step._id } } });
    const saved = await freshOr404(res, task._id);
    if (!saved) return;
    const [data] = await present([saved.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** PATCH /tasks/:id/steps/order { ids } — nova ordem das etapas (arrastar). */
export async function reorderTaskSteps(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    const ordered = reorderSteps(task.steps.map((step) => step.toObject()), req.body?.ids);
    if (!ordered) {
      res.status(400).json({ error: "Envie a lista de etapas na nova ordem." });
      return;
    }
    task.set("steps", ordered);
    const saved = await saveTaskAtomic(task);
    const [data] = await present([saved.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** Etiqueta "Alteração" da empresa (cria se não existir). */
async function changeLabelId(req: Request) {
  const labels = await TaskLabel.find().select("name").lean();
  const found = labels.find((label) => labelKey(label.name) === labelKey(CHANGE_LABEL_NAME));
  if (found) return String(found._id);
  const created = await TaskLabel.create({ name: CHANGE_LABEL_NAME, color: CHANGE_LABEL_COLOR, createdBy: req.user!._id });
  return String(created._id);
}

/**
 * POST /tasks/:id/change-request { text, phaseId? } — "Pedir alteração": a demanda volta para a etapa
 * escolhida (padrão: Edição), ganha a etiqueta "Alteração", soma uma rodada de ajuste, reabre se
 * estava concluída e o pedido fica guardado como comentário. Avisa o responsável e emite o alerta.
 */
export async function requestTaskChange(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    if (!task || !task.projectId) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    const text = changeRequestText(req.body?.text);
    const phases = await projectPhases(task.projectId);
    if (text && !canRequestChange(phases, task.phaseId)) {
      res.status(400).json({ error: "Esta demanda ainda não pode receber pedido de alteração nesta etapa." });
      return;
    }
    const labelId = text ? await changeLabelId(req) : "";
    const plan = planChangeRequest(task, phases, { text, targetPhaseId: req.body?.phaseId, changeLabelId: labelId });
    if ("error" in plan) {
      res.status(400).json({ error: plan.error });
      return;
    }
    const now = new Date();
    const $set: Record<string, unknown> = {
      phaseId: new Types.ObjectId(plan.phaseId),
      labelIds: plan.labelIds.map((id) => new Types.ObjectId(id)),
      adjustmentRounds: plan.adjustmentRounds,
      changeRequestOpen: true,
      changeRequestAt: now,
    };
    const history = [historyEntry("change_request", `pediu alteração · voltou para ${plan.phaseName}`, req.user, now)];
    if (plan.reopen) {
      Object.assign($set, { done: false, status: "todo" });
      history.push(historyEntry("reopened", "reaberta", req.user, now));
    }
    const saved = await Task.findOneAndUpdate(
      { _id: task._id },
      {
        $set,
        ...(plan.reopen ? { $unset: { doneAt: 1 } } : {}),
        $push: {
          comments: { userId: req.user!._id, userName: req.user!.name, text: plan.comment, at: now },
          history: { $each: history, $slice: -200 },
        },
      },
      { new: true, runValidators: true },
    );
    if (!saved) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    await notify(
      [saved.ownerId, ...saved.assigneeIds].filter((id) => String(id) !== String(req.user!._id)),
      {
        type: "task_change_request",
        title: `Pedido de alteração: ${saved.title}`,
        body: text.length > 140 ? `${text.slice(0, 140)}…` : text,
        link: taskLink(saved),
      },
    );
    // Avisos personalizados ("Pedido de alteração"): deduplica por demanda + rodada.
    await emitChangeRequest(req, saved, undefined, text).catch(() => 0);
    const [data] = await present([saved.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

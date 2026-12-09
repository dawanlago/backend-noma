import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Lead from "../models/Lead";
import Task, { type ITask } from "../models/Task";
import Project from "../models/Project";
import User from "../models/User";
import { notify } from "../lib/notifications";
import { onDemandCompleted } from "../lib/demandCompletion";
import { projectScope } from "../lib/projectAccess";
import { recordScope } from "../lib/ownership";
import { removeEvent, syncTask } from "../lib/googleCalendar";
import { acrossOrgs, currentOrgId } from "../lib/tenant";
import { MAX_STEPS, applyDemandFields, applyStepChange, reorderSteps, stepText } from "../lib/taskFields";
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
    ...(orgId ? { $or: [{ "memberships.orgId": new Types.ObjectId(orgId) }, { isSuperAdmin: true }] } : {}),
  });
  return exists ? new Types.ObjectId(value) : undefined;
}

async function validUserId(value: unknown) {
  if (typeof value !== "string" || !isValidObjectId(value)) return undefined;
  return (await User.exists({ _id: value })) ? new Types.ObjectId(value) : undefined;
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
  // Etapa: só entre as etapas do projeto da demanda.
  if (body.phaseId !== undefined && task.projectId) {
    const phaseId = typeof body.phaseId === "string" ? body.phaseId : "";
    const project = await Project.findById(task.projectId).select("phases._id").lean();
    task.phaseId = project?.phases.some((phase) => String(phase._id) === phaseId) ? new Types.ObjectId(phaseId) : undefined;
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
  const data = await decorateTasks(tasks);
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
      await task.save();
    }
    const [data] = await present([task.toObject()], true);
    // Equipe sem "Documentos e arquivos" no projeto: a demanda vem sem arquivos/anexos/roteiro.
    const sections = await taskSections(req, task);
    res.json({ data: sections.includes("documentos") ? data : stripTaskDocuments(data as unknown as Record<string, unknown>) });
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
    await applyBody(req, task, (req.body || {}) as Record<string, unknown>);
    // Quem passou a própria atividade para outra pessoa continua com acesso.
    if (String(task.ownerId) !== previousOwner && previousOwner === String(req.user!._id)) keepActorAccess(req, task);
    // O evento do Google Agenda é do responsável: troca de dono remove do antigo e cria no novo.
    if (String(task.ownerId) !== previousOwner && task.googleEventId) {
      await removeEvent(previousOwner, task.googleEventId);
      task.googleEventId = "";
    }
    const completed = task.isModified("done") || task.isModified("status");
    await task.save();
    await syncTask(task);
    await notifyNewMembers(req, task, previousMembers);
    // Atividade concluída numa negociação conta como último contato.
    if (completed && task.done && task.leadId) await Lead.updateOne({ _id: task.leadId }, { $set: { lastContactAt: new Date() } }, { timestamps: false });
    // Demanda de projeto concluída: avisa a equipe e posta no espaço de avisos do projeto.
    if (!wasDone && task.done) await onDemandCompleted(req, task);
    const [data] = await present([task.toObject()], true);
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
    task.comments.push({ userId: req.user!._id, userName: req.user!.name, text, at: new Date() });
    await task.save();
    await notify(
      [task.ownerId, ...task.assigneeIds].filter((id) => String(id) !== String(req.user!._id)),
      {
        type: "task_comment",
        title: `${req.user!.name} comentou em: ${task.title}`,
        body: text.length > 140 ? `${text.slice(0, 140)}…` : text,
        link: taskLink(task),
      },
    );
    const [data] = await present([task.toObject()], true);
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
    comment.deleteOne();
    await task.save();
    const [data] = await present([task.toObject()], true);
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
    task.steps.push({ text, done: false });
    await task.save();
    const [data] = await present([task.toObject()], true);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/** PATCH /tasks/:id/steps/:stepId { done?, text? } — marcar grava quando e quem (não conclui a demanda). */
export async function updateTaskStep(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await findAccessibleTask(req, String(req.params.id));
    const step = task?.steps.id(String(req.params.stepId));
    if (!task || !step) {
      res.status(404).json({ error: "Etapa não encontrada." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const error = applyStepChange(step, body, { _id: req.user!._id, name: req.user!.name });
    if (error) {
      res.status(400).json({ error });
      return;
    }
    const previousAssignee = step.assigneeId ? String(step.assigneeId) : "";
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
    await task.save();
    const assignee = step.assigneeId ? String(step.assigneeId) : "";
    if (assignee && assignee !== previousAssignee && assignee !== String(req.user!._id)) {
      await notify([assignee], {
        type: "task_step",
        title: `Etapa para você: ${step.text}`,
        body: `Demanda "${task.title}"${step.dueDate ? ` · prazo ${step.dueDate.split("-").reverse().join("/")}` : ""} · por ${req.user!.name}.`,
        link: taskLink(task),
        pref: "mentions",
      });
    }
    const [data] = await present([task.toObject()], true);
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
    step.deleteOne();
    await task.save();
    const [data] = await present([task.toObject()], true);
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
    await task.save();
    const [data] = await present([task.toObject()], true);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

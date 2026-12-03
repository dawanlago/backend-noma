import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Lead from "../models/Lead";
import Task, { type ITask } from "../models/Task";
import Project from "../models/Project";
import { projectScope } from "../lib/projectAccess";
import { ownerScope, recordScope, withOwnerNames } from "../lib/ownership";
import { removeEvent, syncTask } from "../lib/googleCalendar";
import { acrossOrgs, currentOrgId } from "../lib/tenant";

function applyBody(task: ITask, body: Record<string, unknown>) {
  if (typeof body.title === "string") task.title = body.title.trim();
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
}

/** Anexa o nome da negociação para mostrar no checklist. */
async function withLeadNames<T extends { leadId?: unknown }>(tasks: T[]) {
  const ids = [...new Set(tasks.map((task) => String(task.leadId || "")).filter(Boolean))];
  const leads = ids.length ? await Lead.find({ _id: { $in: ids } }).select("name").lean() : [];
  const names = new Map(leads.map((lead) => [String(lead._id), lead.name]));
  return tasks.map((task) => ({ ...task, leadName: task.leadId ? names.get(String(task.leadId)) || "" : "" }));
}

/** GET /tasks?leadId=&projectId=&status=pending|done&from=YYYY-MM-DD&to=YYYY-MM-DD */
export async function listTasks(req: Request, res: Response, next: NextFunction) {
  try {
    const filter: Record<string, unknown> = { ...ownerScope(req) };
    if (typeof req.query.leadId === "string" && isValidObjectId(req.query.leadId)) {
      // No painel da negociação, mostra as atividades dela de qualquer pessoa com acesso.
      delete filter.ownerId;
      filter.leadId = req.query.leadId;
      const lead = await Lead.exists({ _id: req.query.leadId, ...recordScope(req) });
      if (!lead) {
        res.json({ data: [] });
        return;
      }
    }
    if (typeof req.query.projectId === "string" && isValidObjectId(req.query.projectId)) {
      // Demandas do projeto: de qualquer responsável, para quem acessa o projeto.
      delete filter.ownerId;
      filter.projectId = req.query.projectId;
      const project = await Project.exists({ _id: req.query.projectId, ...projectScope(req) });
      if (!project) {
        res.json({ data: [] });
        return;
      }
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
    const data = await withOwnerNames(await withLeadNames(docs));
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
      .sort({ dueDate: 1, time: 1 })
      .limit(500)
      .lean()
      .exec(),
  );
  return docs.map((task) => ({ ...task, ownerName: req.user!.name, leadName: "", orgName: names.get(String(task.orgId)) || "" }));
}

export async function createTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = new Task({ ownerId: req.user!._id });
    applyBody(task, req.body);
    await task.save();
    await syncTask(task);
    const [data] = await withLeadNames([task.toJSON()]);
    res.status(201).json({ data: { ...data, ownerName: req.user!.name } });
  } catch (error) {
    next(error);
  }
}

export async function updateTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await Task.findOne({ _id: req.params.id, ...recordScope(req) });
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    applyBody(task, req.body);
    const completed = task.isModified("done") || task.isModified("status");
    await task.save();
    await syncTask(task);
    // Atividade concluída numa negociação conta como último contato.
    if (completed && task.done && task.leadId) await Lead.updateOne({ _id: task.leadId }, { $set: { lastContactAt: new Date() } }, { timestamps: false });
    const [data] = await withLeadNames([task.toJSON()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function deleteTask(req: Request, res: Response, next: NextFunction) {
  try {
    const task = await Task.findOneAndDelete({ _id: req.params.id, ...recordScope(req) });
    if (!task) {
      res.status(404).json({ error: "Atividade não encontrada." });
      return;
    }
    if (task.googleEventId) await removeEvent(String(task.ownerId), task.googleEventId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

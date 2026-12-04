import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import { customRolesOf, roleNameOf } from "../lib/access";
import { recordScope, useModuleScope } from "../lib/ownership";
import { projectScope } from "../lib/projectAccess";
import { findAccessibleTask, memberFilter } from "../lib/taskAccess";
import {
  MAX_ENTRY_SEC,
  addDays,
  dailySeries,
  dayKey,
  dayStart,
  entryDuration,
  entryTaskIds,
  isDateKey,
  loadPct,
  overlapSec,
  parseRange,
  rangeBounds,
  requestedTaskIds,
  sumBy,
  taskTitlesLabel,
  teamStatus,
  totalSec,
} from "../lib/timeTracking";
import Lead from "../models/Lead";
import Project from "../models/Project";
import Task from "../models/Task";
import TimeEntry, { type ITimeEntry } from "../models/TimeEntry";
import User from "../models/User";

class TimeError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function fail(res: Response, next: NextFunction, error: unknown) {
  if (error instanceof TimeError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  next(error);
}

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * Quem vê o tempo de todo mundo: administrador da empresa ou quem tem nível "Todos" em projetos.
 * Os demais veem os próprios registros (e o tempo da equipe num projeto/demanda a que têm acesso).
 */
export function seesAllTime(req: Request) {
  return req.user!.role === "admin" || req.access?.levels.projetos === "all";
}

/** Projeto acessível: pelo módulo de projetos ou por ser responsável/membro de alguma demanda dele. */
async function canAccessProject(req: Request, id: string) {
  if (!isValidObjectId(id)) return false;
  if (await Project.exists({ _id: id, ...projectScope(req) })) return true;
  return Boolean(await Task.exists({ projectId: id, ...memberFilter(req.user!._id) }));
}

async function canAccessLead(req: Request, id: string) {
  if (!isValidObjectId(id)) return false;
  const previous = req.scopeLevel;
  useModuleScope(req, "crm");
  const scope = req.access?.levels.crm && req.access.levels.crm !== "none" ? recordScope(req) : { ownerId: req.user!._id };
  req.scopeLevel = previous;
  return Boolean(await Lead.exists({ _id: id, ...scope }));
}

interface Links {
  projectId?: Types.ObjectId;
  /** = taskIds[0] (compatibilidade). */
  taskId?: Types.ObjectId;
  taskIds: Types.ObjectId[];
  leadId?: Types.ObjectId;
}

/**
 * Valida projeto/demandas/negociação do corpo (`taskIds` ou `taskId`).
 * A primeira demanda (com projeto) completa o projeto e a negociação do registro.
 */
async function resolveLinks(req: Request, body: Record<string, unknown>): Promise<Links> {
  const links: Links = { taskIds: [] };
  const projectId = str(body.projectId);
  const leadId = str(body.leadId);
  for (const taskId of requestedTaskIds(body) || []) {
    const task = await findAccessibleTask(req, taskId);
    if (!task) throw new TimeError(404, "Atividade não encontrada.");
    links.taskIds.push(task._id);
    if (task.projectId && !links.projectId) links.projectId = task.projectId;
    if (task.leadId && !links.leadId) links.leadId = task.leadId;
  }
  links.taskId = links.taskIds[0];
  if (projectId && !links.projectId) {
    if (!(await canAccessProject(req, projectId))) throw new TimeError(404, "Projeto não encontrado.");
    links.projectId = new Types.ObjectId(projectId);
  }
  if (leadId && !links.leadId) {
    if (!(await canAccessLead(req, leadId))) throw new TimeError(404, "Negociação não encontrada.");
    links.leadId = new Types.ObjectId(leadId);
  }
  return links;
}

/**
 * Filtro de leitura: quem vê tudo pode filtrar por ?userId=; com projeto/demanda acessível
 * mostra o tempo de todos nele; nos demais casos, só o próprio.
 */
async function readScope(req: Request): Promise<Record<string, unknown>> {
  const me = req.user!._id;
  const projectId = str(req.query.projectId);
  const taskId = str(req.query.taskId);
  const userId = str(req.query.userId);
  const filter: Record<string, unknown> = {};
  let shared = seesAllTime(req);
  if (taskId) {
    if (!isValidObjectId(taskId)) throw new TimeError(400, "Atividade inválida.");
    const id = new Types.ObjectId(taskId);
    // Registros antigos têm só taskId; os novos listam todas as demandas em taskIds.
    filter.$and = [{ $or: [{ taskId: id }, { taskIds: id }] }];
    if (!shared && (await findAccessibleTask(req, taskId))) shared = true;
  }
  if (projectId) {
    if (!isValidObjectId(projectId)) throw new TimeError(400, "Projeto inválido.");
    filter.projectId = new Types.ObjectId(projectId);
    if (!shared && (await canAccessProject(req, projectId))) shared = true;
  }
  if (!shared) filter.userId = me;
  else if (userId && isValidObjectId(userId)) filter.userId = new Types.ObjectId(userId);
  return filter;
}

/** Só o dono ou quem vê tudo altera um registro. */
function writeScope(req: Request): Record<string, unknown> {
  return seesAllTime(req) ? {} : { userId: req.user!._id };
}

type LeanEntry = Pick<ITimeEntry, "userId" | "projectId" | "taskId" | "taskIds" | "leadId" | "startedAt" | "endedAt" | "durationSec"> & {
  _id: unknown;
  [key: string]: unknown;
};

/** Nome do projeto, demandas mencionadas (títulos), título da primeira e foto de quem trabalhou. */
async function decorate<T extends LeanEntry>(entries: T[], now = new Date()) {
  const ids = (key: "projectId" | "userId") => [...new Set(entries.map((entry) => (entry[key] ? String(entry[key]) : "")).filter(Boolean))];
  const taskIds = [...new Set(entries.flatMap((entry) => entryTaskIds(entry)))];
  const [projects, tasks, users] = await Promise.all([
    ids("projectId").length ? Project.find({ _id: { $in: ids("projectId") } }).select("name clientName").lean() : [],
    taskIds.length ? Task.find({ _id: { $in: taskIds } }).select("title projectId done").lean() : [],
    ids("userId").length ? User.find({ _id: { $in: ids("userId") } }).select("name avatarUrl").lean() : [],
  ]);
  const projectNames = new Map(projects.map((item) => [String(item._id), item.name]));
  const taskById = new Map(tasks.map((item) => [String(item._id), item]));
  const people = new Map(users.map((item) => [String(item._id), item]));
  return entries.map((entry) => {
    const ids = entryTaskIds(entry);
    return {
      ...entry,
      taskIds: ids,
      durationSec: entryDuration(entry, now),
      projectName: entry.projectId ? projectNames.get(String(entry.projectId)) || "" : "",
      taskTitle: ids[0] ? taskById.get(ids[0])?.title || "" : "",
      /** Demandas mencionadas (as removidas saem da lista). */
      tasks: ids.flatMap((id) => {
        const task = taskById.get(id);
        return task ? [{ _id: id, title: task.title, projectId: task.projectId ? String(task.projectId) : "", done: Boolean(task.done) }] : [];
      }),
      userAvatar: people.get(String(entry.userId))?.avatarUrl || "",
    };
  });
}

async function decorateOne(entry: ITimeEntry | null) {
  if (!entry) return null;
  const [item] = await decorate([entry.toObject() as unknown as LeanEntry]);
  return item;
}

/** Encerra o timer da pessoa (o claim é atômico: só uma requisição encerra). */
async function stopRunning(userId: Types.ObjectId, now = new Date()) {
  const entry = await TimeEntry.findOneAndUpdate(
    { userId, running: true },
    { $set: { running: false, endedAt: now } },
    { returnDocument: "after" },
  );
  if (!entry) return null;
  const elapsed = Math.max(0, Math.floor((now.getTime() - entry.startedAt.getTime()) / 1000));
  // Timer esquecido ligado: fica com no máximo 24h (dá para ajustar depois na tela de registros).
  entry.durationSec = Math.min(elapsed, MAX_ENTRY_SEC);
  if (elapsed > MAX_ENTRY_SEC) entry.endedAt = new Date(entry.startedAt.getTime() + MAX_ENTRY_SEC * 1000);
  // Iniciou e parou no mesmo segundo (clique duplo, troca rápida): não vale um registro.
  if (entry.durationSec === 0) {
    await TimeEntry.deleteOne({ _id: entry._id });
    return entry;
  }
  await entry.save();
  return entry;
}

const isDuplicate = (error: unknown) => (error as { code?: number })?.code === 11000;

/** GET /time/active — timer rodando de quem está logado. */
export async function getActive(req: Request, res: Response, next: NextFunction) {
  try {
    const entry = await TimeEntry.findOne({ userId: req.user!._id, running: true });
    res.json({ data: await decorateOne(entry) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** POST /time/start — encerra o que estiver rodando e começa outro. */
export async function startTimer(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const links = await resolveLinks(req, body);
    const user = req.user!;
    const create = () =>
      TimeEntry.create({
        userId: user._id,
        userName: user.name,
        ...links,
        label: str(body.label).slice(0, 80),
        description: str(body.description).slice(0, 500),
        startedAt: new Date(),
        endedAt: null,
        durationSec: 0,
        source: "timer",
        running: true,
      });
    await stopRunning(user._id);
    let entry: ITimeEntry;
    try {
      entry = await create();
    } catch (error) {
      // Outro "iniciar" simultâneo ganhou a corrida: encerra o dele e tenta de novo uma vez.
      if (!isDuplicate(error)) throw error;
      await stopRunning(user._id);
      entry = await create();
    }
    res.status(201).json({ data: await decorateOne(entry) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** POST /time/stop — encerra o timer de quem está logado. */
export async function stopTimer(req: Request, res: Response, next: NextFunction) {
  try {
    const entry = await stopRunning(req.user!._id);
    res.json({ data: await decorateOne(entry) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** GET /time/entries?from&to&projectId&taskId&userId — mais recentes primeiro (padrão: últimos 30 dias). */
export async function listEntries(req: Request, res: Response, next: NextFunction) {
  try {
    const today = dayKey(new Date());
    const to = isDateKey(req.query.to) ? req.query.to : today;
    const from = isDateKey(req.query.from) ? req.query.from : addDays(to, -30);
    const filter = { ...(await readScope(req)), startedAt: { $gte: dayStart(from), $lt: dayStart(addDays(to, 1)) } };
    const entries = await TimeEntry.find(filter).sort({ startedAt: -1 }).limit(1000).lean();
    res.json({ data: await decorate(entries as unknown as LeanEntry[]) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** Início, fim e duração de um lançamento manual/editado (fim ou duração). */
function parseSpan(body: Record<string, unknown>, current?: { startedAt: Date; endedAt: Date | null; durationSec: number }) {
  const startedAt = body.startedAt !== undefined ? new Date(String(body.startedAt)) : current?.startedAt;
  if (!startedAt || Number.isNaN(startedAt.getTime())) throw new TimeError(400, "Informe o início.");
  if (startedAt.getTime() > Date.now() + 60_000) throw new TimeError(400, "O início não pode estar no futuro.");
  let endedAt: Date | null;
  if (body.endedAt !== undefined && body.endedAt !== null && body.endedAt !== "") {
    endedAt = new Date(String(body.endedAt));
    if (Number.isNaN(endedAt.getTime())) throw new TimeError(400, "Fim inválido.");
  } else if (body.durationSec !== undefined) {
    const sec = Math.round(Number(body.durationSec));
    if (!Number.isFinite(sec)) throw new TimeError(400, "Duração inválida.");
    endedAt = new Date(startedAt.getTime() + sec * 1000);
  } else if (current) {
    endedAt = current.endedAt;
  } else {
    throw new TimeError(400, "Informe o fim ou a duração.");
  }
  if (!endedAt) return { startedAt, endedAt: null, durationSec: 0 };
  const durationSec = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
  if (durationSec <= 0) throw new TimeError(400, "O fim precisa ser depois do início.");
  if (durationSec > MAX_ENTRY_SEC) throw new TimeError(400, "Um registro pode ter no máximo 24 horas.");
  return { startedAt, endedAt, durationSec };
}

/** POST /time/entries — lançamento manual de quem está logado. */
export async function createEntry(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const span = parseSpan(body);
    const links = await resolveLinks(req, body);
    const user = req.user!;
    const entry = await TimeEntry.create({
      userId: user._id,
      userName: user.name,
      ...links,
      label: str(body.label).slice(0, 80),
      description: str(body.description).slice(0, 500),
      ...span,
      source: "manual",
      running: false,
    });
    res.status(201).json({ data: await decorateOne(entry) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** PATCH /time/entries/:id — dono (ou quem vê tudo) ajusta vínculo, texto e horários. */
export async function updateEntry(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) throw new TimeError(404, "Registro não encontrado.");
    const entry = await TimeEntry.findOne({ _id: req.params.id, ...writeScope(req) });
    if (!entry) throw new TimeError(404, "Registro não encontrado.");
    const body = (req.body || {}) as Record<string, unknown>;
    if (["projectId", "taskId", "taskIds", "leadId"].some((key) => key in body)) {
      const links = await resolveLinks(req, body);
      entry.set("projectId", links.projectId);
      entry.set("taskId", links.taskId);
      entry.set("taskIds", links.taskIds);
      entry.set("leadId", links.leadId);
    }
    if (typeof body.label === "string") entry.label = str(body.label).slice(0, 80);
    if (typeof body.description === "string") entry.description = str(body.description).slice(0, 500);
    if (["startedAt", "endedAt", "durationSec"].some((key) => key in body)) {
      if (entry.running && ("endedAt" in body || "durationSec" in body)) throw new TimeError(400, "Pare o timer antes de definir o fim.");
      const span = parseSpan(body, entry);
      entry.startedAt = span.startedAt;
      if (!entry.running) {
        entry.endedAt = span.endedAt;
        entry.durationSec = span.durationSec;
      }
    }
    await entry.save();
    res.json({ data: await decorateOne(entry) });
  } catch (error) {
    fail(res, next, error);
  }
}

/** DELETE /time/entries/:id */
export async function deleteEntry(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) throw new TimeError(404, "Registro não encontrado.");
    const entry = await TimeEntry.findOneAndDelete({ _id: req.params.id, ...writeScope(req) });
    if (!entry) throw new TimeError(404, "Registro não encontrado.");
    res.status(204).end();
  } catch (error) {
    fail(res, next, error);
  }
}

/** Lançamentos que tocam [from, to): começaram antes do fim e terminaram depois do início (ou rodam). */
const touching = (from: Date, to: Date) => ({
  startedAt: { $lt: to },
  // Encerrados: no máximo 24h (MAX_ENTRY_SEC) antes do início do período, o que mantém o índice útil.
  $or: [{ endedAt: null }, { endedAt: { $gt: from }, startedAt: { $gte: new Date(from.getTime() - MAX_ENTRY_SEC * 1000) } }],
});

/**
 * GET /time/summary?range=today|week|month|all&projectId&taskId&userId
 * Sem `range`: "all" quando filtra por projeto/demanda (tempo acumulado), senão "today".
 * byProject também traz o tempo sem projeto agrupado pelo rótulo (projectId: null, name: rótulo).
 */
export async function getSummary(req: Request, res: Response, next: NextFunction) {
  try {
    const now = new Date();
    const range = parseRange(req.query.range, req.query.taskId || req.query.projectId ? "all" : "today");
    const bounds = rangeBounds(range, now);
    const seriesFrom = dayStart(bounds.days[0]);
    const queryFrom = seriesFrom < bounds.from ? seriesFrom : bounds.from;
    const queryTo = dayStart(addDays(bounds.days[bounds.days.length - 1], 1));
    const filter = { ...(await readScope(req)), ...touching(queryFrom, queryTo > bounds.to ? queryTo : bounds.to) };
    const entries = (await TimeEntry.find(filter).lean()) as unknown as (LeanEntry & { label?: string; userName?: string })[];

    const { from, to } = bounds;
    const projectTotals = sumBy(entries, (entry) => (entry.projectId ? String(entry.projectId) : entry.label ? `label:${entry.label}` : ""), from, to, now);
    const taskTotals = sumBy(entries, (entry) => entryTaskIds(entry), from, to, now);
    const userTotals = sumBy(entries, (entry) => entry.userId, from, to, now);
    const running = entries.filter((entry) => !entry.endedAt);
    for (const entry of running) {
      if (!userTotals.some((item) => item.id === String(entry.userId))) userTotals.push({ id: String(entry.userId), sec: 0 });
    }

    const projectIds = projectTotals.map((item) => item.id).filter((id) => !id.startsWith("label:"));
    const runningProjectIds = running.map((entry) => (entry.projectId ? String(entry.projectId) : "")).filter(Boolean);
    const taskIds = [...new Set([...taskTotals.map((item) => item.id), ...running.flatMap((entry) => entryTaskIds(entry))])];
    const [projects, tasks, users] = await Promise.all([
      Project.find({ _id: { $in: [...new Set([...projectIds, ...runningProjectIds])] } }).select("name").lean(),
      taskIds.length ? Task.find({ _id: { $in: taskIds } }).select("title").lean() : [],
      User.find({ _id: { $in: userTotals.map((item) => item.id) } }).select("name avatarUrl").lean(),
    ]);
    const projectNames = new Map(projects.map((item) => [String(item._id), item.name]));
    const taskTitles = new Map(tasks.map((item) => [String(item._id), item.title]));
    const people = new Map(users.map((item) => [String(item._id), item]));
    const runningOf = new Map(running.map((entry) => [String(entry.userId), entry]));

    res.json({
      data: {
        range,
        from: dayKey(from),
        to: dayKey(new Date(to.getTime() - 1)),
        totalSec: totalSec(entries, from, to, now),
        byProject: projectTotals.map((item) =>
          item.id.startsWith("label:")
            ? { projectId: null, name: item.id.slice(6), sec: item.sec }
            : { projectId: item.id, name: projectNames.get(item.id) || "Projeto removido", sec: item.sec },
        ),
        byTask: taskTotals.map((item) => ({ taskId: item.id, title: taskTitles.get(item.id) || "Atividade removida", sec: item.sec })),
        byUser: userTotals.map((item) => {
          const person = people.get(item.id);
          const live = runningOf.get(item.id);
          const fallbackName = entries.find((entry) => String(entry.userId) === item.id)?.userName || "";
          return {
            userId: item.id,
            name: person?.name || fallbackName,
            avatar: person?.avatarUrl || "",
            sec: item.sec,
            running: live
              ? {
                  projectName: live.projectId ? projectNames.get(String(live.projectId)) || "" : live.label || "",
                  taskTitle: taskTitlesLabel(entryTaskIds(live), taskTitles),
                  tasks: entryTaskIds(live).flatMap((id) => (taskTitles.has(id) ? [{ _id: id, title: taskTitles.get(id)! }] : [])),
                  startedAt: live.startedAt,
                }
              : null,
          };
        }),
        series: dailySeries(entries, bounds.days, now),
      },
    });
  } catch (error) {
    fail(res, next, error);
  }
}

/**
 * GET /time/team?range=today|week — visão da equipe (gestor). Quem não vê tudo recebe só a própria linha.
 * Carga (loadPct): ver `loadPct` em lib/timeTracking (maior entre atividades abertas ÷ 8 e tempo ÷ 8h por dia útil).
 * "Em andamento" (openTasks) = atividades/demandas não concluídas em que a pessoa é responsável ou membro.
 */
export async function getTeam(req: Request, res: Response, next: NextFunction) {
  try {
    const now = new Date();
    const range = req.query.range === "week" ? "week" : "today";
    const { from, to } = rangeBounds(range, now);
    const today = rangeBounds("today", now);
    const orgId = String(req.access!.org._id);
    const all = seesAllTime(req);

    const entryFilter: Record<string, unknown> = { ...touching(from < today.from ? from : today.from, to), ...(all ? {} : { userId: req.user!._id }) };
    const entries = (await TimeEntry.find(entryFilter).lean()) as unknown as (LeanEntry & { label?: string; userName?: string })[];

    const members = all
      ? await User.find({ isActive: true, $or: [{ "memberships.orgId": orgId }, { _id: { $in: [...new Set(entries.map((entry) => String(entry.userId)))] } }] })
      : [req.user!];
    const roles = await customRolesOf(members.flatMap((user) => user.memberships || []));
    const ids = members.map((user) => user._id);

    const todayKey = dayKey(now);
    const counts = await Task.aggregate<{ _id: Types.ObjectId; open: number; overdue: number }>([
      { $match: { done: false, $or: [{ ownerId: { $in: ids } }, { assigneeIds: { $in: ids } }] } },
      { $project: { dueDate: 1, people: { $setUnion: [["$ownerId"], { $ifNull: ["$assigneeIds", []] }] } } },
      { $unwind: "$people" },
      { $match: { people: { $in: ids } } },
      {
        $group: {
          _id: "$people",
          open: { $sum: 1 },
          overdue: { $sum: { $cond: [{ $and: [{ $ne: ["$dueDate", ""] }, { $lt: ["$dueDate", todayKey] }] }, 1, 0] } },
        },
      },
    ]);
    const countOf = new Map(counts.map((item) => [String(item._id), item]));

    const running = entries.filter((entry) => !entry.endedAt);
    const [projects, tasks] = await Promise.all([
      Project.find({ _id: { $in: running.map((entry) => (entry.projectId ? String(entry.projectId) : "")).filter(Boolean) } }).select("name").lean(),
      Task.find({ _id: { $in: running.flatMap((entry) => entryTaskIds(entry)) } }).select("title").lean(),
    ]);
    const projectNames = new Map(projects.map((item) => [String(item._id), item.name]));
    const taskTitles = new Map(tasks.map((item) => [String(item._id), item.title]));

    const rows = members.map((user) => {
      const id = String(user._id);
      const mine = entries.filter((entry) => String(entry.userId) === id);
      const live = mine.find((entry) => !entry.endedAt);
      const sec = mine.reduce((sum, entry) => sum + overlapSec(entry, from, to, now), 0);
      const secToday = mine.reduce((sum, entry) => sum + overlapSec(entry, today.from, today.to, now), 0);
      const membership = user.isSuperAdmin
        ? { role: "admin" as const, roleId: null }
        : user.memberships.find((item) => String(item.orgId) === orgId) || { role: "seller" as const, roleId: null };
      const count = countOf.get(id);
      const openTasks = count?.open || 0;
      return {
        userId: id,
        name: user.name,
        role: membership.role,
        roleName: roleNameOf(membership, roles),
        avatar: user.avatarUrl || "",
        status: teamStatus(Boolean(live), secToday),
        current: live
          ? {
              projectName: live.projectId ? projectNames.get(String(live.projectId)) || "" : live.label || "",
              // Demandas mencionadas ao iniciar o timer ("Natal – ACN, Teaser"); sem elas, a descrição.
              taskTitle: taskTitlesLabel(entryTaskIds(live), taskTitles) || live.description || "",
              tasks: entryTaskIds(live).flatMap((id) => (taskTitles.has(id) ? [{ _id: id, title: taskTitles.get(id)! }] : [])),
              startedAt: live.startedAt,
            }
          : null,
        openTasks,
        overdueTasks: count?.overdue || 0,
        sec,
        loadPct: loadPct(openTasks, sec, range === "week" ? 5 : 1),
      };
    });
    const order = { ativo: 0, pausa: 1, livre: 2 };
    rows.sort((a, b) => order[a.status] - order[b.status] || b.sec - a.sec || a.name.localeCompare(b.name));
    res.json({ data: rows });
  } catch (error) {
    fail(res, next, error);
  }
}

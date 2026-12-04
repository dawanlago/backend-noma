import type { Request } from "express";
import { Types, isValidObjectId } from "mongoose";
import { findAccessibleTask } from "./taskAccess";

/*
 * Demandas mencionadas nos pareceres e filtros do histórico de pareceres.
 * O parecer guarda as demandas em `links.taskIds`; ao abrir, cada uma vem com as etapas atuais
 * (Task.steps) para quem tem acesso à demanda. Marcar uma etapa no parecer chama a rota da demanda
 * (PATCH /tasks/:id/steps/:stepId), que confere o acesso de novo.
 */

type Id = Types.ObjectId | string;

export interface StepLike {
  _id: unknown;
  text?: string;
  done?: boolean;
}

export interface MentionTaskLike {
  _id: unknown;
  title?: string;
  done?: boolean;
  dueDate?: string;
  projectId?: unknown;
  leadId?: unknown;
  steps?: StepLike[];
}

export interface MentionView {
  _id: string;
  title: string;
  done: boolean;
  dueDate: string;
  projectId?: string;
  /** Sem acesso à demanda: só o título (sem etapas, sem marcar). */
  accessible: boolean;
  steps: { _id: string; text: string; done: boolean }[];
}

const BR_OFFSET = "-03:00";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Ids das demandas mencionadas (sem repetir, só ids válidos). */
export function mentionedTaskIds(links: { taskIds?: unknown[] } | undefined): string[] {
  return [...new Set((links?.taskIds || []).map(String).filter((id) => isValidObjectId(id)))];
}

/** Como a demanda aparece no parecer: quem não tem acesso vê só o título. */
export function mentionView(task: MentionTaskLike, accessible: boolean): MentionView {
  return {
    _id: String(task._id),
    title: task.title || "Demanda",
    done: Boolean(task.done),
    dueDate: accessible ? task.dueDate || "" : "",
    projectId: accessible && task.projectId ? String(task.projectId) : undefined,
    accessible,
    steps: accessible ? (task.steps || []).map((step) => ({ _id: String(step._id), text: step.text || "", done: Boolean(step.done) })) : [],
  };
}

/**
 * Itens do checklist ligados a uma etapa (ou à demanda inteira) acompanham o estado atual dela:
 * se alguém marcou a etapa no cartão da demanda, o parecer já abre marcado.
 */
export function syncChecklistWithSteps<T extends { done: boolean; taskId?: unknown; stepId?: unknown }>(checklist: T[], mentions: MentionView[]): T[] {
  const byId = new Map(mentions.filter((mention) => mention.accessible).map((mention) => [mention._id, mention]));
  return checklist.map((item) => {
    if (!item.taskId) return item;
    const task = byId.get(String(item.taskId));
    if (!task) return item;
    if (!item.stepId) return { ...item, done: task.done };
    const step = task.steps.find((entry) => entry._id === String(item.stepId));
    return step ? { ...item, done: step.done } : item;
  });
}

/** Quem pode marcar etapas pelo parecer: quem edita o parecer (e, na rota da demanda, quem acessa a demanda). */
export function canTickFromNote(canEdit: boolean, mention: Pick<MentionView, "accessible">) {
  return canEdit && mention.accessible;
}

const oid = (value: unknown) => (typeof value === "string" && isValidObjectId(value) ? new Types.ObjectId(value) : undefined);

/** Início do dia (horário de Brasília) de YYYY-MM-DD; `end` = início do dia seguinte. */
export function brDayBoundary(day: string, end = false) {
  if (!DAY.test(day)) return undefined;
  const date = new Date(`${day}T00:00:00${BR_OFFSET}`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (end) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

/**
 * Filtros do histórico (GET /notes): ?authorId= &from= &to= (YYYY-MM-DD) &projectId= &contactId= &leadId=
 * &taskId= (vínculo ou menção) &checklist=completo|incompleto. Ids inválidos são ignorados.
 */
export function historyFilter(query: Record<string, unknown>) {
  const and: Record<string, unknown>[] = [];
  const authorId = oid(query.authorId);
  if (authorId) and.push({ ownerId: authorId });
  const from = brDayBoundary(String(query.from || ""));
  const to = brDayBoundary(String(query.to || ""), true);
  if (from || to) and.push({ createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } });
  for (const key of ["projectId", "contactId", "leadId"] as const) {
    const id = oid(query[key]);
    if (id) and.push({ [`links.${key}`]: id });
  }
  const taskId = oid(query.taskId);
  if (taskId) and.push({ $or: [{ "links.taskId": taskId }, { "links.taskIds": taskId }, { "checklist.taskId": taskId }] });
  if (query.checklist === "completo") and.push({ "checklist.0": { $exists: true } }, { checklist: { $not: { $elemMatch: { done: false } } } });
  if (query.checklist === "incompleto") and.push({ checklist: { $elemMatch: { done: false } } });
  return and;
}

/**
 * Demanda acessível com o alcance do módulo de atividades (as rotas de notas usam o nível de "anotacoes";
 * aqui vale o mesmo critério da rota GET /tasks/:id).
 */
export async function findTaskForNote(req: Request, id: Id) {
  const previous = req.scopeLevel;
  req.scopeLevel = undefined;
  try {
    return await findAccessibleTask(req, String(id));
  } finally {
    req.scopeLevel = previous;
  }
}

/** Mantém só as demandas que a pessoa consegue abrir (não dá para mencionar o que não se vê). */
export async function accessibleTaskIds(req: Request, ids: Id[], keep: Id[] = []) {
  const kept = new Set(keep.map(String));
  const result: Types.ObjectId[] = [];
  for (const id of ids) {
    if (kept.has(String(id)) || (await findTaskForNote(req, id))) result.push(new Types.ObjectId(String(id)));
  }
  return result;
}

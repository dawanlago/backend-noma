import type { Request } from "express";
import { Types, isValidObjectId } from "mongoose";
import Funnel from "../models/Funnel";
import Lead from "../models/Lead";
import { recordScope } from "./ownership";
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
  for (const key of ["projectId", "contactId"] as const) {
    const id = oid(query[key]);
    if (id) and.push({ [`links.${key}`]: id });
  }
  // Negociação: vinculada ou mencionada.
  const leadId = oid(query.leadId);
  if (leadId) and.push({ $or: [{ "links.leadId": leadId }, { "links.leadIds": leadId }] });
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

/* ---------- Negociações (CRM) mencionadas nas notas do espaço Comercial ---------- */

export interface LeadMentionView {
  _id: string;
  name: string;
  stageName: string;
  status: string;
  value: number;
  /** Sem acesso à negociação: só o nome. */
  accessible: boolean;
}

/** Ids das negociações mencionadas (sem repetir, só ids válidos). */
export function mentionedLeadIds(links: { leadIds?: unknown[] } | undefined): string[] {
  return [...new Set((links?.leadIds || []).map(String).filter((id) => isValidObjectId(id)))];
}

/**
 * Escopo das negociações com o nível do módulo CRM (as rotas de notas usam o de "anotacoes").
 * Sem acesso ao CRM: null.
 */
export function leadScopeForNote(req: Request): Record<string, unknown> | null {
  const level = req.access?.levels?.crm;
  if (!level || level === "none") return req.user?.isSuperAdmin ? {} : null;
  const previous = req.scopeLevel;
  req.scopeLevel = level;
  try {
    return recordScope(req);
  } finally {
    req.scopeLevel = previous;
  }
}

/** Mantém só as negociações que a pessoa acessa (as que já estavam mencionadas ficam). */
export async function accessibleLeadIds(req: Request, ids: Id[], keep: Id[] = []) {
  const kept = new Set(keep.map(String));
  const scope = leadScopeForNote(req);
  const fresh = ids.map(String).filter((id) => !kept.has(id));
  const allowed = scope && fresh.length ? await Lead.find({ _id: { $in: fresh }, ...scope }).select("_id").lean() : [];
  const ok = new Set([...kept, ...allowed.map((lead) => String(lead._id))]);
  return ids.map(String).filter((id) => ok.has(id)).map((id) => new Types.ObjectId(id));
}

interface LeadLike {
  _id: unknown;
  name?: string;
  funnelId?: unknown;
  stageId?: unknown;
  status?: string;
  value?: number;
}

/** Nome da etapa do funil de cada negociação. */
async function stageNames(leads: LeadLike[]) {
  const funnelIds = [...new Set(leads.map((lead) => String(lead.funnelId || "")).filter(Boolean))];
  const funnels = funnelIds.length ? await Funnel.find({ _id: { $in: funnelIds } }).select("stages._id stages.name").lean() : [];
  const names = new Map<string, string>();
  for (const funnel of funnels) for (const stage of funnel.stages || []) names.set(String(stage._id), stage.name);
  return names;
}

/** Como a negociação aparece na nota (com etapa e valor para quem acessa). */
export function leadMentionView(lead: LeadLike, stageName: string, accessible: boolean): LeadMentionView {
  return {
    _id: String(lead._id),
    name: lead.name || "Negociação",
    stageName: accessible ? stageName : "",
    status: accessible ? lead.status || "open" : "",
    value: accessible ? Number(lead.value) || 0 : 0,
    accessible,
  };
}

/** Negociações mencionadas, na ordem da nota. */
export async function leadMentions(req: Request, ids: string[]): Promise<LeadMentionView[]> {
  if (!ids.length) return [];
  const scope = leadScopeForNote(req);
  const leads = await Lead.find({ _id: { $in: ids } }).select("name funnelId stageId status value ownerId").lean();
  const allowed = scope ? new Set((await Lead.find({ _id: { $in: ids }, ...scope }).select("_id").lean()).map((lead) => String(lead._id))) : new Set<string>();
  const stages = await stageNames(leads as LeadLike[]);
  return ids
    .map((id) => leads.find((lead) => String(lead._id) === id))
    .filter(Boolean)
    .map((lead) => leadMentionView(lead as LeadLike, stages.get(String(lead!.stageId)) || "", allowed.has(String(lead!._id))));
}

/** Busca de negociações em aberto para mencionar (GET /notes/leads?q=). */
export async function searchOpenLeads(req: Request, q: string, limit = 20): Promise<LeadMentionView[]> {
  const scope = leadScopeForNote(req);
  if (!scope) return [];
  const filter: Record<string, unknown> = { ...scope, status: "open" };
  const text = q.trim().slice(0, 100);
  if (text) {
    const pattern = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: pattern }, { contactName: pattern }, { company: pattern }];
  }
  const leads = await Lead.find(filter).select("name funnelId stageId status value").sort({ updatedAt: -1 }).limit(limit).lean();
  const stages = await stageNames(leads as LeadLike[]);
  return leads.map((lead) => leadMentionView(lead as LeadLike, stages.get(String(lead.stageId)) || "", true));
}

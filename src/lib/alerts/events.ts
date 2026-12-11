import type { Request } from "express";
import { Types } from "mongoose";
import Funnel from "../../models/Funnel";
import Project from "../../models/Project";
import TaskLabel from "../../models/TaskLabel";
import { currentOrgId, runWithOrg } from "../tenant";
import { taskLink } from "../taskAccess";
import { deliverRuleEvent, type RuleDeliveryOptions } from "./deliver";
import type { AlertEvent, AlertEventType } from "./types";

/*
 * Eventos de domínio que os avisos personalizados observam. Os controllers chamam:
 * - `emitAlertEvent(req | orgId, evento)` direto (ex.: "Pedir alteração");
 * - `demandSnapshot(task)` antes de aplicar o corpo e `emitDemandChanges(req, antes, task)` depois de salvar
 *   (nova demanda, mudança de etapa, etiqueta "Alteração");
 * - `leadSnapshot(lead)` / `emitLeadChanges(req, antes, lead)` (nova negociação, etapa, ficou quente).
 * Prazo chegando, atrasou, follow-up do dia e parada há dias saem da rodada diária (scan.ts).
 * Nada aqui derruba a ação que gerou o evento.
 */

export type AlertContext = Request | string | Types.ObjectId;

const str = (value: unknown) => (value === undefined || value === null ? "" : String(value));
const br = (date: string) => date.split("-").reverse().join("/");

function orgOf(ctx: AlertContext): string {
  if (typeof ctx === "string" || ctx instanceof Types.ObjectId) return String(ctx);
  return currentOrgId() || str(ctx.access?.org?._id);
}

/**
 * Dispara um evento para os avisos personalizados da empresa. Com `req`, quem fez a ação vem da sessão
 * (e não recebe aviso pessoal do que ele mesmo fez). Devolve quantas regras dispararam.
 */
export async function emitAlertEvent(ctx: AlertContext, event: AlertEvent, options: RuleDeliveryOptions = {}): Promise<number> {
  try {
    const orgId = orgOf(ctx);
    if (!orgId) return 0;
    const full: AlertEvent = { ...event };
    if (typeof ctx === "object" && !(ctx instanceof Types.ObjectId) && ctx.user) {
      full.actorId = full.actorId || String(ctx.user._id);
      full.actorName = full.actorName || ctx.user.name;
    }
    if (currentOrgId() === orgId) return await deliverRuleEvent(full, options);
    return await runWithOrg(orgId, () => deliverRuleEvent(full, options));
  } catch (error) {
    console.error("[avisos:evento]", error instanceof Error ? error.message : error);
    return 0;
  }
}

/* ---------- Demandas ---------- */

interface TaskLike {
  _id: unknown;
  title: string;
  projectId?: unknown;
  phaseId?: unknown;
  ownerId?: unknown;
  assigneeIds?: unknown[];
  labelIds?: unknown[];
  adjustmentRounds?: number;
  dueDate?: string;
  done?: boolean;
  isTemplate?: boolean;
  isNew?: boolean;
}

interface ProjectLike {
  _id: unknown;
  name: string;
  ownerId?: unknown;
  supervisorId?: unknown;
  memberIds?: unknown[];
  phases?: { _id: unknown; name: string }[];
}

export interface DemandSnapshot {
  isNew: boolean;
  phaseId: string;
  labelIds: string[];
  done: boolean;
}

/** Estado da demanda antes de aplicar a alteração (chame antes de mexer no documento). */
export function demandSnapshot(task: TaskLike): DemandSnapshot {
  return { isNew: Boolean(task.isNew), phaseId: str(task.phaseId), labelIds: (task.labelIds || []).map(String), done: Boolean(task.done) };
}

const codeOf = (task: TaskLike) => str((task as { code?: string }).code);

/** Monta o evento de uma demanda (título no formato da conversa do espaço). */
export function demandEvent(type: AlertEventType, task: TaskLike, project: ProjectLike, extra: Partial<AlertEvent> = {}): AlertEvent {
  const code = codeOf(task);
  const name = code ? `${code} – ${task.title}` : task.title;
  const where = project.name ? ` · ${project.name}` : "";
  const actor = extra.actorName || "Alguém";
  const titles: Partial<Record<AlertEventType, string>> = {
    demand_finished: `✅ ${actor} concluiu ${name}${where}`,
    demand_created: `🆕 Nova demanda: ${name}${where}`,
    demand_stage: `📌 ${name} entrou em ${extra.stageName || "outra etapa"}${where}`,
    demand_due_soon: `⏰ Prazo chegando: ${name}${task.dueDate ? ` (${br(task.dueDate)})` : ""}${where}`,
    demand_overdue: `⚠️ Atrasou: ${name}${task.dueDate ? ` (prazo ${br(task.dueDate)})` : ""}${where}`,
    demand_change_request: `✏️ Pedido de alteração: ${name}${where}`,
  };
  return {
    area: "operacional",
    type,
    taskId: str(task._id),
    taskTitle: task.title,
    taskCode: code,
    projectId: str(project._id),
    projectName: project.name,
    ownerIds: [project.ownerId, project.supervisorId, ...(project.memberIds || []), task.ownerId, ...(task.assigneeIds || [])].filter(Boolean).map(String),
    title: titles[type] || task.title,
    body: project.name ? `Projeto "${project.name}"` : "",
    link: taskLink({ _id: task._id, projectId: task.projectId } as never),
    ...extra,
  };
}

async function projectOf(task: TaskLike) {
  if (!task.projectId || task.isTemplate) return null;
  return Project.findById(task.projectId).select("name ownerId supervisorId memberIds phases._id phases.name").lean() as unknown as Promise<ProjectLike | null>;
}

/** Nome da etiqueta que marca pedido de alteração. */
export const CHANGE_LABEL = /^altera[cç][aã]o$/i;

/**
 * Depois de salvar a demanda: nova demanda, entrou em outra etapa, ganhou a etiqueta "Alteração".
 * (Concluída sai por onDemandCompleted, que também alimenta os avisos.) `before` null = criada agora.
 */
export async function emitDemandChanges(ctx: AlertContext, before: DemandSnapshot | null, task: TaskLike) {
  try {
    const project = await projectOf(task);
    if (!project) return;
    const actorName = typeof ctx === "object" && !(ctx instanceof Types.ObjectId) ? ctx.user?.name : undefined;
    if (!before || before.isNew) await emitAlertEvent(ctx, demandEvent("demand_created", task, project, { actorName, key: `created:${str(task._id)}` }));
    const phaseId = str(task.phaseId);
    if (phaseId && (!before || before.phaseId !== phaseId)) {
      const phase = (project.phases || []).find((item) => str(item._id) === phaseId);
      if (phase) await emitAlertEvent(ctx, demandEvent("demand_stage", task, project, { actorName, stageId: phaseId, stageName: phase.name }));
    }
    const added = (task.labelIds || []).map(String).filter((id) => !(before?.labelIds || []).includes(id));
    if (added.length && before) {
      const labels = await TaskLabel.find({ _id: { $in: added } }).select("name").lean();
      if (labels.some((label) => CHANGE_LABEL.test(label.name.trim()))) await emitChangeRequest(ctx, task, project);
    }
  } catch (error) {
    console.error("[avisos:demanda]", error instanceof Error ? error.message : error);
  }
}

/**
 * Pedido de alteração (botão "Pedir alteração" ou etiqueta "Alteração"). A chave usa a rodada de ajuste,
 * então chamar pelos dois caminhos na mesma rodada avisa uma vez só.
 */
export async function emitChangeRequest(ctx: AlertContext, task: TaskLike, project?: ProjectLike | null, comment?: string) {
  const owner = project || (await projectOf(task));
  if (!owner) return 0;
  const actorName = typeof ctx === "object" && !(ctx instanceof Types.ObjectId) ? ctx.user?.name : undefined;
  const event = demandEvent("demand_change_request", task, owner, { actorName, key: `change:${str(task._id)}:${task.adjustmentRounds ?? 0}` });
  if (comment) event.body = `${event.body ? `${event.body} · ` : ""}${comment.slice(0, 300)}`;
  return emitAlertEvent(ctx, event);
}

/** Demanda concluída (chamado por onDemandCompleted). `postedSpaceId`: espaço que já recebeu a mensagem. */
export async function emitDemandFinished(ctx: AlertContext, task: TaskLike, project: ProjectLike, actorName: string, postedSpaceId?: string) {
  const event = demandEvent("demand_finished", task, project, { actorName });
  return emitAlertEvent(ctx, event, { postedSpaceIds: postedSpaceId ? [postedSpaceId] : [] });
}

/* ---------- Negociações ---------- */

interface LeadLike {
  _id: unknown;
  name: string;
  ownerId?: unknown;
  funnelId?: unknown;
  stageId?: unknown;
  temperature?: string;
  status?: string;
}

export interface LeadSnapshot {
  funnelId: string;
  stageId: string;
  temperature: string;
}

export function leadSnapshot(lead: LeadLike): LeadSnapshot {
  return { funnelId: str(lead.funnelId), stageId: str(lead.stageId), temperature: str(lead.temperature) };
}

/** Monta o evento de uma negociação. */
export function leadEvent(type: AlertEventType, lead: LeadLike, funnel: { _id?: unknown; name?: string } | null, extra: Partial<AlertEvent> = {}): AlertEvent {
  const where = funnel?.name ? ` · ${funnel.name}` : "";
  const titles: Partial<Record<AlertEventType, string>> = {
    lead_created: `🆕 Nova negociação: ${lead.name}${where}`,
    lead_stage: `📌 ${lead.name} entrou em ${extra.stageName || "outra etapa"}${where}`,
    lead_hot: `🔥 ${lead.name} ficou quente${where}`,
    lead_followup_today: `📞 Follow-up hoje: ${lead.name}${where}`,
    lead_stale: `💤 ${lead.name} está parada há ${extra.idleDays ?? 0} dias${where}`,
  };
  return {
    area: "comercial",
    type,
    leadId: str(lead._id),
    leadName: lead.name,
    funnelId: str(lead.funnelId),
    funnelName: funnel?.name || "",
    ownerIds: lead.ownerId ? [str(lead.ownerId)] : [],
    title: titles[type] || lead.name,
    link: `/crm/${str(lead._id)}`,
    ...extra,
  };
}

/** Depois de salvar a negociação: criada, mudou de etapa (ou de funil), ficou quente. `before` null = criada agora. */
export async function emitLeadChanges(ctx: AlertContext, before: LeadSnapshot | null, lead: LeadLike) {
  try {
    const funnel = lead.funnelId ? await Funnel.findById(lead.funnelId).select("name stages._id stages.name").lean() : null;
    const stage = funnel?.stages?.find((item) => str(item._id) === str(lead.stageId));
    if (!before) {
      await emitAlertEvent(ctx, leadEvent("lead_created", lead, funnel, { key: `lead:${str(lead._id)}` }));
      if (stage) await emitAlertEvent(ctx, leadEvent("lead_stage", lead, funnel, { stageId: str(stage._id), stageName: stage.name }));
    } else if (stage && (before.stageId !== str(lead.stageId) || before.funnelId !== str(lead.funnelId))) {
      await emitAlertEvent(ctx, leadEvent("lead_stage", lead, funnel, { stageId: str(stage._id), stageName: stage.name }));
    }
    if (lead.temperature === "hot" && (!before || before.temperature !== "hot")) await emitAlertEvent(ctx, leadEvent("lead_hot", lead, funnel));
  } catch (error) {
    console.error("[avisos:negociação]", error instanceof Error ? error.message : error);
  }
}

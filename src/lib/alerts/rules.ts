import { Types } from "mongoose";
import { sanitizeChannels } from "./prefs";
import {
  CHANNEL_LABELS,
  COMMERCIAL_EVENTS,
  OPERATIONAL_EVENTS,
  type AlertArea,
  type AlertChannel,
  type AlertEvent,
  type AlertEventType,
  type RuleLike,
  type RuleScope,
} from "./types";

/*
 * Avisos personalizados: validação, frase e casamento com os eventos (funções puras, ver rules.test.ts).
 */

const str = (value: unknown) => (value === undefined || value === null ? "" : String(value));
const oid = (value: unknown) => (Types.ObjectId.isValid(str(value)) && str(value).length === 24 ? new Types.ObjectId(str(value)) : undefined);

/** Compara nomes de etapa sem acento, caixa e espaços extras ("Aprovação interna" = "aprovacao  interna"). */
export function sameStageName(a: unknown, b: unknown) {
  const norm = (value: unknown) =>
    str(value)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  return Boolean(norm(a)) && norm(a) === norm(b);
}

export const DEFAULT_STALE_DAYS = 7;

export interface SanitizedRule {
  area: AlertArea;
  event: AlertEventType;
  scope: RuleScope;
  projectId?: Types.ObjectId;
  taskId?: Types.ObjectId;
  funnelId?: Types.ObjectId;
  stageId: string;
  stageName: string;
  days?: number;
  channels: AlertChannel[];
}

/** Valida o corpo de "criar aviso personalizado". Devolve a regra ou o erro (em português). */
export function sanitizeRule(input: unknown): { rule?: SanitizedRule; error?: string } {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const area = body.area === "comercial" ? "comercial" : body.area === "operacional" ? "operacional" : null;
  if (!area) return { error: "Escolha a área (Operacional ou Comercial)." };
  const events: readonly string[] = area === "operacional" ? OPERATIONAL_EVENTS : COMMERCIAL_EVENTS;
  if (!events.includes(str(body.event))) return { error: "Escolha o que aconteceu." };
  const event = str(body.event) as AlertEventType;
  let scope: RuleScope = "all";
  const rule: SanitizedRule = { area, event, scope, stageId: "", stageName: "", channels: [] };
  if (area === "operacional") {
    if (body.scope === "project") {
      rule.projectId = oid(body.projectId);
      if (!rule.projectId) return { error: "Escolha o projeto." };
      scope = "project";
    } else if (body.scope === "task" && event !== "demand_created") {
      rule.taskId = oid(body.taskId);
      if (!rule.taskId) return { error: "Escolha a demanda." };
      scope = "task";
    }
  } else if (body.scope === "funnel") {
    rule.funnelId = oid(body.funnelId);
    if (!rule.funnelId) return { error: "Escolha o funil." };
    scope = "funnel";
  }
  rule.scope = scope;
  if (event === "demand_stage" || event === "lead_stage") {
    rule.stageId = str(body.stageId).slice(0, 64);
    rule.stageName = str(body.stageName).trim().slice(0, 120);
    if (!rule.stageId && !rule.stageName) return { error: "Escolha a etapa." };
  }
  if (event === "lead_stale") {
    const days = Math.round(Number(body.days));
    rule.days = Number.isFinite(days) && days >= 1 && days <= 365 ? days : DEFAULT_STALE_DAYS;
  }
  rule.channels = sanitizeChannels(body.channels, []);
  if (!rule.channels.length) return { error: "Escolha por onde avisar." };
  return { rule };
}

/** A regra vale para este evento? (área, tipo, onde, etapa e dias parados). */
export function ruleMatches(rule: RuleLike, event: AlertEvent): boolean {
  if (!rule.enabled || rule.area !== event.area || rule.event !== event.type) return false;
  if (rule.scope === "project" && str(rule.projectId) !== str(event.projectId)) return false;
  if (rule.scope === "task" && str(rule.taskId) !== str(event.taskId)) return false;
  if (rule.scope === "funnel" && str(rule.funnelId) !== str(event.funnelId)) return false;
  if (event.type === "demand_stage" || event.type === "lead_stage") {
    const byId = rule.stageId && event.stageId && rule.stageId === event.stageId;
    const byName = rule.stageName && sameStageName(rule.stageName, event.stageName);
    if ((rule.stageId || rule.stageName) && !byId && !byName) return false;
  }
  if (event.type === "lead_stale" && (event.idleDays ?? 0) < (rule.days || DEFAULT_STALE_DAYS)) return false;
  return true;
}

/** "a", "a e b", "a, b e c". */
export function joinPt(items: string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

export interface SentenceNames {
  projectName?: string;
  taskName?: string;
  funnelName?: string;
  spaceName?: string;
}

/** A regra em uma frase: "Quando uma demanda do projeto X entrar em Aprovação interna, avisar no sistema e na conversa do espaço Produção". */
export function ruleSentence(rule: Pick<RuleLike, "area" | "event" | "scope" | "stageName" | "days" | "channels">, names: SentenceNames = {}) {
  const operational = rule.area === "operacional";
  const subject = operational
    ? rule.scope === "project"
      ? `uma demanda do projeto ${names.projectName || "escolhido"}`
      : rule.scope === "task"
        ? `a demanda ${names.taskName || "escolhida"}`
        : "uma demanda"
    : rule.scope === "funnel"
      ? `uma negociação do funil ${names.funnelName || "escolhido"}`
      : "uma negociação";
  const stage = rule.stageName || "a etapa escolhida";
  const when: Record<AlertEventType, string> = {
    demand_finished: `${subject} for finalizada pelo editor (check)`,
    demand_created: rule.scope === "project" ? `uma nova demanda for criada no projeto ${names.projectName || "escolhido"}` : "uma nova demanda for criada",
    demand_stage: `${subject} entrar em ${stage}`,
    demand_due_soon: `o prazo de ${subject} estiver chegando`,
    demand_overdue: `${subject} atrasar`,
    demand_change_request: `${subject} receber um pedido de alteração`,
    lead_created: rule.scope === "funnel" ? `uma nova negociação for criada no funil ${names.funnelName || "escolhido"}` : "uma nova negociação for criada",
    lead_stage: `${subject} entrar em ${stage}`,
    lead_hot: `${subject} ficar quente`,
    lead_followup_today: `${subject} tiver follow-up no dia`,
    lead_stale: `${subject} ficar parada há ${rule.days || DEFAULT_STALE_DAYS} dias`,
  };
  // "Espaço Produção" já diz "espaço": "na conversa do Espaço Produção"; "Produção": "na conversa do espaço Produção".
  const space = !names.spaceName ? "na conversa do espaço" : /^espa[cç]o\b/i.test(names.spaceName) ? `na conversa do ${names.spaceName}` : `na conversa do espaço ${names.spaceName}`;
  const channels = rule.channels.map((channel) => (channel === "space" ? space : CHANNEL_LABELS[channel]));
  return `Quando ${when[rule.event]}, avisar ${joinPt(channels)}`;
}

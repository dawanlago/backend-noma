/*
 * Avisos por espaço: constantes e tipos compartilhados (preferências da pessoa no espaço,
 * avisos personalizados e eventos de domínio). Sem banco aqui: só o vocabulário.
 */

/** Por onde avisar. "space" = mensagem automática na conversa do espaço. */
export const ALERT_CHANNELS = ["system", "email", "whatsapp", "space"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** Na hora, resumo diário às 08:00 ou resumo semanal (segunda, 08:00). */
export const ALERT_FREQUENCIES = ["instant", "daily", "weekly"] as const;
export type AlertFrequency = (typeof ALERT_FREQUENCIES)[number];

/** Tipos de acontecimento do espaço que a pessoa regula (Tudo / Só menções / Nada). */
export const SPACE_EVENTS = ["pagesNew", "pagesEdited", "mural", "chat", "members"] as const;
export type SpaceEventKind = (typeof SPACE_EVENTS)[number];

export const ALERT_LEVELS = ["all", "mentions", "none"] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/**
 * Categoria de um aviso que passa pelo espaço: os 5 tipos acima ou "system" (avisos automáticos do
 * espaço, como a conclusão de demanda): esses só respeitam o interruptor geral, os canais e a frequência.
 */
export type SpaceAlertCategory = SpaceEventKind | "system";

export const ALERT_AREAS = ["operacional", "comercial"] as const;
export type AlertArea = (typeof ALERT_AREAS)[number];

export const OPERATIONAL_EVENTS = ["demand_finished", "demand_created", "demand_stage", "demand_due_soon", "demand_overdue", "demand_change_request"] as const;
export const COMMERCIAL_EVENTS = ["lead_created", "lead_stage", "lead_hot", "lead_followup_today", "lead_stale"] as const;
export type OperationalEvent = (typeof OPERATIONAL_EVENTS)[number];
export type CommercialEvent = (typeof COMMERCIAL_EVENTS)[number];
export type AlertEventType = OperationalEvent | CommercialEvent;

/** Onde: todas as demandas / um projeto / uma demanda; todos os funis / um funil. */
export const RULE_SCOPES = ["all", "project", "task", "funnel"] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

export const EVENT_LABELS: Record<AlertEventType, string> = {
  demand_finished: "Editor finalizou (check)",
  demand_created: "Nova demanda",
  demand_stage: "Entrou em uma etapa",
  demand_due_soon: "Prazo chegando",
  demand_overdue: "Atrasou",
  demand_change_request: "Pedido de alteração",
  lead_created: "Nova negociação",
  lead_stage: "Entrou em uma etapa",
  lead_hot: "Ficou quente",
  lead_followup_today: "Follow-up do dia",
  lead_stale: "Parada há dias",
};

export const CHANNEL_LABELS: Record<AlertChannel, string> = {
  system: "no sistema",
  email: "por e-mail",
  whatsapp: "pelo WhatsApp",
  space: "na conversa do espaço",
};

/** Evento de domínio que os avisos personalizados observam. */
export interface AlertEvent {
  area: AlertArea;
  type: AlertEventType;
  /** Identifica o acontecimento para não avisar duas vezes (ex.: `change:<task>:<rodada>`). */
  key?: string;
  actorId?: string;
  actorName?: string;
  /* Operacional */
  taskId?: string;
  taskTitle?: string;
  taskCode?: string;
  projectId?: string;
  projectName?: string;
  /* Comercial */
  leadId?: string;
  leadName?: string;
  funnelId?: string;
  funnelName?: string;
  /** Etapa em que entrou (fase da demanda ou etapa do funil). */
  stageId?: string;
  stageName?: string;
  /** "Parada há dias": há quantos dias está parada. */
  idleDays?: number;
  /** Para quem pode ver o registro (acesso "Só os meus"). */
  ownerIds?: string[];
  /** Texto do aviso (título curto) e detalhe. */
  title: string;
  body?: string;
  link?: string;
}

/** Regra como o motor enxerga (sem Mongoose). */
export interface RuleLike {
  _id?: unknown;
  userId: unknown;
  spaceId: unknown;
  area: AlertArea;
  event: AlertEventType;
  scope: RuleScope;
  projectId?: unknown;
  taskId?: unknown;
  funnelId?: unknown;
  stageId?: string;
  stageName?: string;
  days?: number;
  channels: AlertChannel[];
  enabled: boolean;
}

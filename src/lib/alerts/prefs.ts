import {
  ALERT_CHANNELS,
  ALERT_FREQUENCIES,
  ALERT_LEVELS,
  SPACE_EVENTS,
  type AlertChannel,
  type AlertFrequency,
  type AlertLevel,
  type SpaceAlertCategory,
  type SpaceEventKind,
} from "./types";

/*
 * Preferências de avisos de uma pessoa num espaço (funções puras, testadas em prefs.test.ts).
 */

export interface SpacePrefs {
  enabled: boolean;
  channels: AlertChannel[];
  frequency: AlertFrequency;
  events: Record<SpaceEventKind, AlertLevel>;
  phone: string;
}

/** Padrão de quem nunca mexeu: tudo ligado, no sistema, na hora (o comportamento de antes). Páginas editadas: só menções. */
export function defaultPrefs(): SpacePrefs {
  return {
    enabled: true,
    channels: ["system"],
    frequency: "instant",
    events: { pagesNew: "all", pagesEdited: "mentions", mural: "all", chat: "all", members: "all" },
    phone: "",
  };
}

const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => (list.includes(value as T) ? (value as T) : fallback);

export function sanitizeChannels(value: unknown, fallback: AlertChannel[] = ["system"]): AlertChannel[] {
  if (!Array.isArray(value)) return fallback;
  return ALERT_CHANNELS.filter((channel) => value.includes(channel));
}

/** Junta o que veio (parcial) por cima das preferências atuais, ignorando valores inválidos. */
export function mergePrefs(current: Partial<SpacePrefs> | null | undefined, input: unknown): SpacePrefs {
  const base = { ...defaultPrefs(), ...(current || {}) };
  base.events = { ...defaultPrefs().events, ...(current?.events || {}) };
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const events = (body.events && typeof body.events === "object" ? body.events : {}) as Record<string, unknown>;
  return {
    enabled: typeof body.enabled === "boolean" ? body.enabled : base.enabled,
    channels: body.channels !== undefined ? sanitizeChannels(body.channels, base.channels) : base.channels,
    frequency: oneOf(ALERT_FREQUENCIES, body.frequency, base.frequency),
    events: Object.fromEntries(SPACE_EVENTS.map((kind) => [kind, oneOf(ALERT_LEVELS, events[kind], base.events[kind])])) as Record<SpaceEventKind, AlertLevel>,
    phone: typeof body.phone === "string" ? body.phone.replace(/[^\d+()\s-]/g, "").trim().slice(0, 30) : base.phone,
  };
}

export interface SpaceDecision {
  deliver: boolean;
  channels: AlertChannel[];
  frequency: AlertFrequency;
}

/**
 * A pessoa recebe este aviso do espaço? Desligado = nada. Por tipo: "Tudo" recebe, "Só menções" só
 * quando foi mencionada, "Nada" não recebe. Os avisos automáticos ("system") só olham o interruptor.
 * Sem nenhum canal marcado também não recebe.
 */
export function spaceDecision(prefs: SpacePrefs | null | undefined, category: SpaceAlertCategory, mentioned = false): SpaceDecision {
  const p = prefs || defaultPrefs();
  const none = { deliver: false, channels: [], frequency: p.frequency };
  if (!p.enabled || !p.channels.length) return none;
  if (category !== "system") {
    const level = p.events?.[category] || defaultPrefs().events[category];
    if (level === "none" || (level === "mentions" && !mentioned)) return none;
  }
  return { deliver: true, channels: [...p.channels], frequency: p.frequency };
}

/** Canais que saem agora e os que vão para o resumo. A conversa do espaço é sempre na hora. */
export function splitByFrequency(decision: SpaceDecision): { now: AlertChannel[]; later: AlertChannel[] } {
  if (decision.frequency === "instant") return { now: decision.channels, later: [] };
  return {
    now: decision.channels.filter((channel) => channel === "space"),
    later: decision.channels.filter((channel) => channel !== "space"),
  };
}

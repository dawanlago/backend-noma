import { Types } from "mongoose";

/**
 * Colunas (etapas) personalizáveis da visão geral de demandas. Cada coluna é uma regra que filtra
 * as demandas (a mesma demanda pode aparecer em mais de uma coluna) ou uma coluna manual,
 * onde as demandas entram arrastando.
 */
export const OVERVIEW_KINDS = ["builtin", "label", "phase", "due", "status", "project", "person", "manual"] as const;
export type OverviewKind = (typeof OVERVIEW_KINDS)[number];

export const BUILTIN_VALUES = ["prazo", "andamento", "alteracao", "entregues"] as const;
export const DUE_VALUES = ["late", "today", "week", "next7", "next30", "nodate"] as const;
export const STATUS_VALUES = ["open", "done", "late", "change"] as const;

export const MAX_OVERVIEW_COLUMNS = 12;
export const MAX_MANUAL_CARDS = 300;

export interface OverviewColumnInput {
  _id?: string;
  name: string;
  kind: OverviewKind;
  value: string;
  taskIds: string[];
}

/** Conjunto inicial: as quatro colunas fixas de antes. */
export const DEFAULT_OVERVIEW_COLUMNS: OverviewColumnInput[] = [
  { name: "Por prazo", kind: "builtin", value: "prazo", taskIds: [] },
  { name: "Em andamento", kind: "builtin", value: "andamento", taskIds: [] },
  { name: "Em alteração", kind: "builtin", value: "alteracao", taskIds: [] },
  { name: "Entregues", kind: "builtin", value: "entregues", taskIds: [] },
];

function isKind(value: unknown): value is OverviewKind {
  return typeof value === "string" && (OVERVIEW_KINDS as readonly string[]).includes(value);
}

function validValue(kind: OverviewKind, raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim().slice(0, 60) : "";
  switch (kind) {
    case "builtin":
      return (BUILTIN_VALUES as readonly string[]).includes(value) ? value : null;
    case "due":
      return (DUE_VALUES as readonly string[]).includes(value) ? value : null;
    case "status":
      return (STATUS_VALUES as readonly string[]).includes(value) ? value : null;
    case "label":
    case "project":
    case "person":
      return Types.ObjectId.isValid(value) ? value : null;
    case "phase":
      return value || null;
    case "manual":
      return "";
  }
}

function ids(value: unknown, limit: number) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && Types.ObjectId.isValid(item)) seen.add(item);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

/**
 * Valida a lista enviada pelo cliente: nome obrigatório (até 40), regra conhecida com valor válido,
 * no máximo 12 colunas. Colunas inválidas são descartadas; `_id` só é mantido se for um ObjectId.
 */
export function sanitizeOverviewColumns(value: unknown): OverviewColumnInput[] {
  if (!Array.isArray(value)) return [];
  const out: OverviewColumnInput[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name.trim().slice(0, 40) : "";
    if (!name || !isKind(item.kind)) continue;
    const ruleValue = validValue(item.kind, item.value);
    if (ruleValue === null) continue;
    const id = typeof item._id === "string" && Types.ObjectId.isValid(item._id) ? item._id : undefined;
    out.push({ ...(id ? { _id: id } : {}), name, kind: item.kind, value: ruleValue, taskIds: item.kind === "manual" ? ids(item.taskIds, MAX_MANUAL_CARDS) : [] });
    if (out.length >= MAX_OVERVIEW_COLUMNS) break;
  }
  return out;
}

/** Ordem das demandas de uma coluna manual (ids válidos, sem repetição). */
export function sanitizeManualIds(value: unknown) {
  return ids(value, MAX_MANUAL_CARDS);
}

/**
 * Registro de tempo: contas puras (sem banco) para durações, períodos, resumos e a visão da equipe.
 * Tudo em horário de Brasília (UTC−3, sem horário de verão desde 2019).
 */
import { TZ_OFFSET_MINUTES } from "./availability";

export type TimeRange = "today" | "week" | "month" | "all";
export type TeamStatus = "ativo" | "livre" | "pausa";

const DAY = 86_400_000;
const OFFSET = TZ_OFFSET_MINUTES * 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** Maior lançamento aceito (manual ou editado): 24 horas. */
export const MAX_ENTRY_SEC = 24 * 3600;

/**
 * Carga (loadPct) da visão da equipe — heurística simples, documentada aqui:
 * - por atividades: atividades abertas (responsável ou membro) ÷ OPEN_TASKS_CAPACITY (8 abertas = 100%);
 * - por tempo: tempo registrado no período ÷ capacidade do período (8h por dia; 40h na semana);
 * vale o maior dos dois, arredondado e limitado a 0–100.
 */
export const OPEN_TASKS_CAPACITY = 8;
export const DAILY_CAPACITY_SEC = 8 * 3600;

export interface EntryLike {
  startedAt: Date | string;
  endedAt?: Date | string | null;
  durationSec?: number;
}

const ms = (value: Date | string) => new Date(value).getTime();

/** Data (YYYY-MM-DD) em Brasília de um instante. */
export function dayKey(value: Date | string | number): string {
  const local = new Date(new Date(value).getTime() + OFFSET);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
}

/** Início do dia (00:00 em Brasília) de uma data YYYY-MM-DD, como instante UTC. */
export function dayStart(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - OFFSET);
}

export function addDays(date: string, days: number): string {
  return dayKey(dayStart(date).getTime() + days * DAY);
}

export const isDateKey = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Segundos de um lançamento: o salvo quando encerrado, ou o que já correu quando está rodando. */
export function entryDuration(entry: EntryLike, now: Date = new Date()): number {
  if (entry.endedAt) {
    if (typeof entry.durationSec === "number" && entry.durationSec >= 0) return Math.round(entry.durationSec);
    return Math.max(0, Math.floor((ms(entry.endedAt) - ms(entry.startedAt)) / 1000));
  }
  return Math.max(0, Math.floor((now.getTime() - ms(entry.startedAt)) / 1000));
}

/** Segundos do lançamento que caem dentro de [from, to) (um timer que virou a noite conta em cada dia). */
export function overlapSec(entry: EntryLike, from: Date, to: Date, now: Date = new Date()): number {
  const start = ms(entry.startedAt);
  const end = entry.endedAt ? start + entryDuration(entry, now) * 1000 : now.getTime();
  const overlap = Math.min(end, to.getTime()) - Math.max(start, from.getTime());
  return overlap > 0 ? Math.floor(overlap / 1000) : 0;
}

export interface RangeBounds {
  from: Date;
  to: Date;
  /** Dias (YYYY-MM-DD) da série do gráfico. */
  days: string[];
}

export function parseRange(value: unknown, fallback: TimeRange = "today"): TimeRange {
  return value === "today" || value === "week" || value === "month" || value === "all" ? value : fallback;
}

/**
 * Período do resumo:
 * - today: hoje (a série mostra os últimos 7 dias, para o gráfico ter contexto);
 * - week: semana atual, de segunda a domingo;
 * - month: mês atual;
 * - all: todo o período (tempo acumulado de uma demanda/projeto); a série mostra os últimos 30 dias.
 */
export function rangeBounds(range: TimeRange, now: Date = new Date()): RangeBounds {
  const today = dayKey(now);
  if (range === "all") {
    return { from: new Date(0), to: dayStart(addDays(today, 1)), days: Array.from({ length: 30 }, (_, i) => addDays(today, i - 29)) };
  }
  if (range === "today") {
    return { from: dayStart(today), to: dayStart(addDays(today, 1)), days: Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)) };
  }
  if (range === "week") {
    const [y, m, d] = today.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
    const monday = addDays(today, -((dow + 6) % 7));
    const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    return { from: dayStart(monday), to: dayStart(addDays(monday, 7)), days };
  }
  const first = `${today.slice(0, 7)}-01`;
  const [y, m] = first.split("-").map(Number);
  const nextFirst = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`;
  const days: string[] = [];
  for (let day = first; day < nextFirst; day = addDays(day, 1)) days.push(day);
  return { from: dayStart(first), to: dayStart(nextFirst), days };
}

/** Série diária (segundos por dia) dos lançamentos. */
export function dailySeries(entries: EntryLike[], days: string[], now: Date = new Date()) {
  return days.map((date) => ({
    date,
    sec: entries.reduce((sum, entry) => sum + overlapSec(entry, dayStart(date), dayStart(addDays(date, 1)), now), 0),
  }));
}

export interface SummaryEntry extends EntryLike {
  userId: unknown;
  projectId?: unknown;
  taskId?: unknown;
}

/** Soma por chave (projeto, atividade ou pessoa) dentro do período, maior primeiro. */
export function sumBy<T extends SummaryEntry>(entries: T[], key: (entry: T) => unknown, from: Date, to: Date, now: Date = new Date()) {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    const id = key(entry);
    if (!id) continue;
    const sec = overlapSec(entry, from, to, now);
    if (!sec) continue;
    totals.set(String(id), (totals.get(String(id)) || 0) + sec);
  }
  return [...totals.entries()].map(([id, sec]) => ({ id, sec })).sort((a, b) => b.sec - a.sec);
}

export function totalSec(entries: EntryLike[], from: Date, to: Date, now: Date = new Date()) {
  return entries.reduce((sum, entry) => sum + overlapSec(entry, from, to, now), 0);
}

/** Situação na visão da equipe: com timer rodando = ativo; registrou hoje mas parou = pausa; nada = livre. */
export function teamStatus(running: boolean, secToday: number): TeamStatus {
  if (running) return "ativo";
  return secToday > 0 ? "pausa" : "livre";
}

/** Carga da pessoa (ver OPEN_TASKS_CAPACITY / DAILY_CAPACITY_SEC). `days` = dias úteis do período (1 hoje, 5 na semana). */
export function loadPct(openTasks: number, trackedSec: number, days = 1): number {
  const byTasks = openTasks / OPEN_TASKS_CAPACITY;
  const byTime = trackedSec / (DAILY_CAPACITY_SEC * Math.max(1, days));
  const pct = Math.round(Math.max(byTasks, byTime) * 100);
  return Math.min(100, Math.max(0, pct));
}

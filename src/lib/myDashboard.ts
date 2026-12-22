/**
 * "Meu painel" (dashboard individual): contas puras, sem banco.
 * Datas em horário de Brasília (ver lib/timeTracking).
 */
import { DAILY_CAPACITY_SEC, addDays, dayKey, dayStart, rangeBounds } from "./timeTracking";

export type DashRange = "week" | "month";

/**
 * Capacidade semanal usada no medidor "Produtividade": 40h (8h × 5 dias úteis), a mesma
 * base da carga da visão da equipe (DAILY_CAPACITY_SEC). Não há configuração por empresa.
 */
export const WEEKLY_CAPACITY_SEC = DAILY_CAPACITY_SEC * 5;

export const parseDashRange = (value: unknown): DashRange => (value === "month" ? "month" : "week");

export interface DashPeriod {
  /** Período atual inteiro: [from, to). */
  from: Date;
  to: Date;
  /** Período anterior até o mesmo ponto já decorrido do atual: [prevFrom, prevTo). */
  prevFrom: Date;
  prevTo: Date;
  /** Dias (YYYY-MM-DD) do período atual. */
  days: string[];
}

/**
 * Semana (seg–dom) ou mês atual e o período anterior equivalente.
 * A comparação usa o mesmo trecho decorrido (ex.: seg–qua desta semana × seg–qua da anterior),
 * para a tendência não parecer queda só porque o período atual ainda não acabou.
 */
export function dashPeriod(range: DashRange, now: Date = new Date()): DashPeriod {
  const { from, to, days } = rangeBounds(range, now);
  const prevFrom = range === "week" ? dayStart(addDays(dayKey(from), -7)) : previousMonthStart(from);
  const elapsed = Math.max(0, Math.min(now.getTime(), to.getTime()) - from.getTime());
  // O mês anterior pode ser mais curto: não passa do início do período atual.
  const prevTo = new Date(Math.min(prevFrom.getTime() + elapsed, from.getTime()));
  return { from, to, prevFrom, prevTo, days };
}

function previousMonthStart(from: Date): Date {
  const key = dayKey(from);
  const [y, m] = key.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
  return dayStart(prev);
}

/** % de execução: concluídas ÷ (concluídas + abertas com prazo no período). null sem nenhuma. */
export function executionPct(done: number, openDue: number): number | null {
  const total = done + openDue;
  return total > 0 ? Math.round((done / total) * 100) : null;
}

/** Variação em relação ao período anterior (pct null quando o anterior é zero). */
export function trend(current: number, previous: number): { delta: number; pct: number | null; direction: "up" | "down" | "flat" } {
  const delta = current - previous;
  return {
    delta,
    pct: previous > 0 ? Math.round((delta / previous) * 100) : null,
    direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat",
  };
}

/** % da capacidade (sem teto: 110% mostra hora extra), inteiro. */
export function capacityPct(sec: number, capacitySec = WEEKLY_CAPACITY_SEC): number {
  if (capacitySec <= 0) return 0;
  return Math.max(0, Math.round((sec / capacitySec) * 100));
}

/** Dias inteiros desde uma data (0 no próprio dia). */
export function daysSince(value: Date | string | undefined | null, now: Date = new Date()): number {
  if (!value) return 0;
  const start = dayStart(dayKey(value)).getTime();
  const today = dayStart(dayKey(now)).getTime();
  return Math.max(0, Math.round((today - start) / 86_400_000));
}

/** Concluída dentro de [from, to)? */
export function doneWithin(task: { done?: boolean; doneAt?: Date | string | null }, from: Date, to: Date): boolean {
  if (!task.done || !task.doneAt) return false;
  const at = new Date(task.doneAt).getTime();
  return at >= from.getTime() && at < to.getTime();
}

/** Aberta com prazo (YYYY-MM-DD) dentro dos dias [fromKey, toKey]. */
export function openDueWithin(task: { done?: boolean; dueDate?: string }, fromKey: string, toKey: string): boolean {
  return !task.done && Boolean(task.dueDate) && task.dueDate! >= fromKey && task.dueDate! <= toKey;
}

export interface SplitItem {
  key: string;
  name: string;
  sec: number;
}

/** "Modelo de trabalho": os maiores `top` itens e o resto somado em "Outros", com % de cada. */
export function splitWithOthers(items: SplitItem[], top = 4) {
  const sorted = [...items].filter((item) => item.sec > 0).sort((a, b) => b.sec - a.sec);
  const head = sorted.slice(0, top);
  const restSec = sorted.slice(top).reduce((sum, item) => sum + item.sec, 0);
  const list = restSec > 0 ? [...head, { key: "others", name: "Outros", sec: restSec }] : head;
  const total = list.reduce((sum, item) => sum + item.sec, 0);
  // Arredonda e ajusta o maior para a soma dar 100.
  const parts = list.map((item) => ({ ...item, pct: total ? Math.round((item.sec / total) * 100) : 0 }));
  if (total && parts.length) {
    const diff = 100 - parts.reduce((sum, item) => sum + item.pct, 0);
    parts[0].pct += diff;
  }
  return { totalSec: total, parts };
}

/** Quantidade de atividades por dia (YYYY-MM-DD) e quantas estão abertas, para os pontos do calendário. */
export function calendarDots(tasks: { dueDate?: string; done?: boolean }[]) {
  const days: Record<string, { total: number; open: number }> = {};
  for (const task of tasks) {
    if (!task.dueDate) continue;
    const day = (days[task.dueDate] ||= { total: 0, open: 0 });
    day.total += 1;
    if (!task.done) day.open += 1;
  }
  return days;
}

/** Primeiro e último dia (YYYY-MM-DD) de um mês "AAAA-MM"; inválido → mês de `now`. */
export function monthBounds(month: unknown, now: Date = new Date()) {
  const value = typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : dayKey(now).slice(0, 7);
  const [y, m] = value.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month: value, first: `${value}-01`, last: `${value}-${String(last).padStart(2, "0")}` };
}

/* ---------- Visão geral dos projetos (cartão do Meu painel) ---------- */

export interface ProjectOverviewCounts {
  /** Em aberto com prazo vencido (coluna "Por prazo" da visão geral, parte "Atrasadas"). */
  late: number;
  /** Em aberto com prazo até o fim desta semana (domingo), sem as atrasadas. */
  thisWeek: number;
  /** Em aberto sem prazo nesta semana. */
  inProgress: number;
  /** Em aberto com alteração pedida (etiqueta "Alteração" ou pedido de alteração aberto). */
  inChange: number;
  /** Entregues (concluídas) dentro do período do painel. */
  delivered: number;
}

interface OverviewTaskLike {
  done?: boolean;
  doneAt?: Date | string | null;
  dueDate?: string;
  labelIds?: unknown[];
  changeRequestOpen?: boolean;
}

/**
 * Contagem das demandas de projeto por situação, com a mesma regra de colunas da visão geral
 * (`overviewColumn`): concluída → entregue; alteração pedida → em alteração; prazo até o domingo →
 * por prazo (atrasada se antes de hoje); o resto → em andamento.
 */
export function projectOverviewCounts(
  tasks: OverviewTaskLike[],
  opts: { today: string; weekEnd: string; from: Date; to: Date; changeLabelIds: Set<string> },
): ProjectOverviewCounts {
  const counts: ProjectOverviewCounts = { late: 0, thisWeek: 0, inProgress: 0, inChange: 0, delivered: 0 };
  for (const task of tasks) {
    if (task.done) {
      if (doneWithin(task, opts.from, opts.to)) counts.delivered += 1;
      continue;
    }
    const inChange = task.changeRequestOpen === true || (task.labelIds || []).some((id) => opts.changeLabelIds.has(String(id)));
    if (inChange) counts.inChange += 1;
    else if (task.dueDate && task.dueDate < opts.today) counts.late += 1;
    else if (task.dueDate && task.dueDate <= opts.weekEnd) counts.thisWeek += 1;
    else counts.inProgress += 1;
  }
  return counts;
}

/* ---------- Acesso rápido e resumo do mês ---------- */

export interface Shortcut {
  label: string;
  href: string;
}

/** Atalhos da pessoa: página do sistema ("/crm") ou link https. O que não for um dos dois é descartado. */
export function sanitizeShortcuts(value: unknown): Shortcut[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: Shortcut[] = [];
  for (const raw of value) {
    const item = (raw || {}) as Record<string, unknown>;
    const label = typeof item.label === "string" ? item.label.trim().slice(0, 40) : "";
    let href = typeof item.href === "string" ? item.href.trim().slice(0, 1000) : "";
    const local = href.startsWith("/");
    if (local && /^\/[/\\]/.test(href)) continue;
    if (!local) {
      try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(href) ? href : `https://${href}`);
        href = (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".") ? url.toString() : "";
      } catch {
        href = "";
      }
    }
    if (!label || !href || seen.has(href)) continue;
    seen.add(href);
    items.push({ label, href });
  }
  return items.slice(0, 16);
}

/** Recebido x meta do mês. Sem meta: `pct` null. */
export function goalProgress(received: number, goal: number) {
  const cents = (value: number) => Math.round(value * 100) / 100;
  return { received: cents(received), goal: cents(goal), pct: goal > 0 ? Math.round((received / goal) * 100) : null, missing: cents(Math.max(0, goal - received)) };
}

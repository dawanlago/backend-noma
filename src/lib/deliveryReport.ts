import { daysBetween } from "./lateCharge";
import { dayKey } from "./timeTracking";

/*
 * Dashboard de entregas: o que foi entregue no período, atraso em relação ao prazo e pedidos de alteração.
 * Regras puras (o controller só busca as demandas). O dia da entrega é o da conclusão, em Brasília.
 */

export interface ReportTask {
  _id: unknown;
  title: string;
  projectId?: unknown;
  ownerId?: unknown;
  dueDate?: string;
  done?: boolean;
  doneAt?: Date | string | null;
  createdAt?: Date | string;
  adjustmentRounds?: number;
  deliveryType?: string;
  history?: { kind?: string }[];
}

export interface ReportProject {
  name: string;
  client: string;
}

export interface DeliveryRow {
  id: string;
  title: string;
  projectId: string;
  project: string;
  client: string;
  ownerId: string;
  owner: string;
  type: string;
  dueDate: string;
  doneDate: string;
  /** Dias depois do prazo (0 = no prazo); null = sem prazo definido. */
  lateDays: number | null;
  changes: number;
  /** Dias entre criar a demanda e entregar. */
  leadDays: number;
}

/** Pedidos de alteração: o contador da demanda ou, nas antigas, o que está no histórico. */
export function changesOf(task: Pick<ReportTask, "adjustmentRounds" | "history">): number {
  const logged = (task.history || []).filter((item) => item.kind === "change_request").length;
  return Math.max(Number(task.adjustmentRounds) || 0, logged);
}

export function deliveryRow(task: ReportTask, project: ReportProject | undefined, owner: string): DeliveryRow {
  const doneDate = task.doneAt ? dayKey(task.doneAt) : "";
  const dueDate = task.dueDate || "";
  return {
    id: String(task._id),
    title: task.title,
    projectId: String(task.projectId || ""),
    project: project?.name || "",
    client: project?.client || "",
    ownerId: String(task.ownerId || ""),
    owner,
    type: task.deliveryType || "",
    dueDate,
    doneDate,
    lateDays: dueDate && doneDate ? Math.max(0, daysBetween(dueDate, doneDate)) : null,
    changes: changesOf(task),
    leadDays: task.createdAt && doneDate ? Math.max(0, daysBetween(dayKey(task.createdAt), doneDate)) : 0,
  };
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const share = (part: number, total: number) => (total ? Math.round((part / total) * 100) : null);

export function deliveryTotals(rows: DeliveryRow[]) {
  const withDue = rows.filter((row) => row.lateDays !== null);
  const late = withDue.filter((row) => row.lateDays! > 0);
  const lateDays = late.reduce((sum, row) => sum + row.lateDays!, 0);
  const changes = rows.reduce((sum, row) => sum + row.changes, 0);
  return {
    delivered: rows.length,
    withDue: withDue.length,
    onTime: withDue.length - late.length,
    late: late.length,
    /** % das entregas com prazo que saíram depois dele; null = nenhuma tinha prazo. */
    lateRate: share(late.length, withDue.length),
    lateDays,
    avgLateDays: late.length ? round1(lateDays / late.length) : 0,
    changes,
    avgChanges: rows.length ? round1(changes / rows.length) : 0,
    /** % entregue sem nenhum pedido de alteração. */
    firstTimeRate: share(rows.filter((row) => !row.changes).length, rows.length),
    avgLeadDays: rows.length ? round1(rows.reduce((sum, row) => sum + row.leadDays, 0) / rows.length) : 0,
  };
}

/** Meses (AAAA-MM) entre duas datas, inclusive (no máximo 24). */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let [year, month] = from.split("-").map(Number);
  while (months.length < 24) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > to.slice(0, 7)) break;
    months.push(key);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

export function monthlySeries(rows: DeliveryRow[], months: string[]) {
  return months.map((month) => {
    const list = rows.filter((row) => row.doneDate.startsWith(month));
    const late = list.filter((row) => (row.lateDays || 0) > 0).length;
    return { month, onTime: list.length - late, late, changes: list.reduce((sum, row) => sum + row.changes, 0) };
  });
}

/** Totais por cliente, projeto, pessoa ou tipo, do que mais entregou para o que menos entregou. */
export function groupDeliveries(rows: DeliveryRow[], key: (row: DeliveryRow) => string, label: (row: DeliveryRow) => string) {
  const groups = new Map<string, DeliveryRow[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) || []), row]);
  return [...groups.entries()]
    .map(([id, list]) => {
      const { delivered, late, lateRate, lateDays, changes } = deliveryTotals(list);
      return { id, label: label(list[0]), delivered, late, lateRate, lateDays, changes };
    })
    .sort((a, b) => b.delivered - a.delivered || a.label.localeCompare(b.label, "pt-BR"));
}

/** Período pedido (AAAA-MM-DD); inválido ou invertido = últimos 6 meses. */
export function reportPeriod(from: unknown, to: unknown, today: string) {
  const valid = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
  if (valid(from) && valid(to) && from <= to) return { from, to };
  const [year, month] = today.split("-").map(Number);
  return { from: new Date(Date.UTC(year, month - 6, 1)).toISOString().slice(0, 10), to: today };
}

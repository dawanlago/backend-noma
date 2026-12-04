/**
 * Duração dos projetos.
 *
 * - Projeto único (avulso): duração opcional (dias, semanas ou meses) a partir do início.
 * - Projeto recorrente: duração do contrato (normalmente em meses) a partir do início.
 *
 * O fim é inclusivo: 12 meses a partir de 15/01/2026 terminam em 14/01/2027.
 */

export const PROJECT_KINDS = ["unico", "recorrente"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const DURATION_UNITS = ["dias", "semanas", "meses"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function toISO(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** Soma meses mantendo o dia (limitado ao último dia do mês de destino). */
function addMonths(year: number, month: number, day: number, months: number) {
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target;
}

/** Último dia do período (YYYY-MM-DD) ou "" sem início/duração válidos. */
export function computeEndDate(startDate: string, value: number, unit: DurationUnit): string {
  const match = ISO.exec(startDate || "");
  const amount = Math.round(Number(value) || 0);
  if (!match || amount <= 0) return "";
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (unit === "meses") {
    const end = addMonths(year, month, day, amount);
    // Mês de destino mais curto (ex.: 31/01 + 1 mês): termina no último dia dele.
    if (end.getUTCDate() === day) end.setUTCDate(day - 1);
    return toISO(end);
  }
  const end = new Date(Date.UTC(year, month - 1, day + amount * (unit === "semanas" ? 7 : 1) - 1));
  return toISO(end);
}

/** Normaliza duração recebida do corpo da requisição (0 = sem duração; máximo 10 anos). */
export function sanitizeDuration(value: unknown, unit: DurationUnit): number {
  const amount = Math.round(Number(value) || 0);
  const max = unit === "meses" ? 120 : unit === "semanas" ? 520 : 3650;
  return Math.min(max, Math.max(0, amount));
}

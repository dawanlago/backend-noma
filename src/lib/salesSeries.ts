/**
 * "Resultado de vendas" do painel: valor ganho (negociações fechadas) por período.
 * - week: os 7 dias da semana atual (segunda a domingo)
 * - month: semanas do mês atual (1–7, 8–14, 15–21, 22–28, 29–fim)
 * - year: os 12 meses do ano atual
 * Datas no horário de Brasília. `current` marca o período em que "hoje" cai.
 */

export interface SalesBucket {
  key: string;
  label: string;
  value: number;
  count: number;
  current: boolean;
}

export interface SalesSeries {
  week: SalesBucket[];
  month: SalesBucket[];
  year: SalesBucket[];
}

const WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

/** "AAAA-MM-DD" de uma data no horário de Brasília. */
export function dateKeyBR(date: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(date);
}

function addDays(day: string, amount: number) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + amount)).toISOString().slice(0, 10);
}

/** Segunda-feira da semana de `day`. */
export function weekStart(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  const weekday = (new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % 7; // 0 = segunda
  return addDays(day, -weekday);
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function salesSeries(won: { wonAt?: Date | string | null; value?: number | null }[], today: string): SalesSeries {
  const [year, month, date] = today.split("-").map(Number);
  const monday = weekStart(today);
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  const lastDay = daysInMonth(year, month);
  const monthBuckets = Array.from({ length: Math.ceil(lastDay / 7) }, (_, index) => {
    const from = index * 7 + 1;
    const to = Math.min(from + 6, lastDay);
    return { from, to };
  });

  const series: SalesSeries = {
    week: weekDays.map((day, index) => ({ key: day, label: WEEKDAYS[index], value: 0, count: 0, current: day === today })),
    month: monthBuckets.map(({ from, to }) => ({
      key: `${today.slice(0, 7)}-w${Math.ceil(from / 7)}`,
      label: from === to ? `${from}` : `${from}–${to}`,
      value: 0,
      count: 0,
      current: date >= from && date <= to,
    })),
    year: MONTHS.map((label, index) => ({
      key: `${year}-${String(index + 1).padStart(2, "0")}`,
      label,
      value: 0,
      count: 0,
      current: index + 1 === month,
    })),
  };

  const add = (bucket: SalesBucket | undefined, value: number) => {
    if (!bucket) return;
    bucket.value += value;
    bucket.count += 1;
  };

  for (const lead of won) {
    if (!lead.wonAt) continue;
    const at = lead.wonAt instanceof Date ? lead.wonAt : new Date(lead.wonAt);
    if (Number.isNaN(at.getTime())) continue;
    const day = dateKeyBR(at);
    const value = Number(lead.value) || 0;
    // A semana pode começar no ano anterior, então é conferida antes do filtro de ano.
    const weekIndex = weekDays.indexOf(day);
    if (weekIndex >= 0) add(series.week[weekIndex], value);
    const [wonYear, wonMonth, wonDate] = day.split("-").map(Number);
    if (wonYear !== year) continue;
    add(series.year[wonMonth - 1], value);
    if (wonMonth === month) add(series.month[Math.floor((wonDate - 1) / 7)], value);
  }
  return series;
}

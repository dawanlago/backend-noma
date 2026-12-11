/*
 * Parcelamento de uma movimentação (ex.: compra no cartão em 3x, venda em boletos).
 * O valor principal e os juros do parcelamento são divididos em parcelas mensais;
 * os centavos que sobram ficam na primeira parcela.
 */

export interface InstallmentPart {
  number: number;
  date: string;
  value: number;
  interest: number;
  /** Taxa do cartão desta parcela (R$, descontada). */
  cardFee: number;
}

/** Soma `months` meses a uma data YYYY-MM-DD, mantendo o dia (ou o último dia do mês, se ele não existir). */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function splitCents(total: number, count: number): number[] {
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / count);
  return Array.from({ length: count }, (_, index) => (base + (index === 0 ? cents - base * count : 0)) / 100);
}

/**
 * Divide `value` (principal), `interest` (juros totais) e `cardFee` (taxa total do cartão)
 * em `count` parcelas mensais a partir de `firstDate`.
 */
export function splitInstallments(value: number, interest: number, count: number, firstDate: string, cardFee = 0): InstallmentPart[] {
  const n = Math.min(60, Math.max(1, Math.floor(count)));
  const values = splitCents(Math.max(0, value), n);
  const interests = splitCents(Math.max(0, interest), n);
  const fees = splitCents(Math.max(0, cardFee), n);
  return values.map((part, index) => ({
    number: index + 1,
    date: addMonths(firstDate, index),
    value: part,
    interest: interests[index],
    cardFee: fees[index],
  }));
}

/** Juros totais de um parcelamento com taxa mensal (tabela Price: parcelas iguais). */
export function priceInterest(value: number, monthlyRate: number, count: number): number {
  const i = monthlyRate / 100;
  if (!(value > 0) || !(i > 0) || count < 1) return 0;
  const payment = (value * i) / (1 - Math.pow(1 + i, -count));
  return Math.round((payment * count - value) * 100) / 100;
}

/** Parcela editada à mão antes de salvar: vencimento e valor bruto (principal + juros). */
export interface ScheduleItem {
  date: string;
  value: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Divide `total` proporcionalmente aos pesos (centavos que sobram na 1ª parte). */
function proportional(total: number, weights: number[]): number[] {
  const totalCents = Math.round(Math.max(0, total) * 100);
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (!(sum > 0)) return weights.map((_, index) => (index === 0 ? totalCents / 100 : 0));
  const parts = weights.map((weight) => Math.floor((totalCents * weight) / sum));
  parts[0] += totalCents - parts.reduce((acc, part) => acc + part, 0);
  return parts.map((part) => part / 100);
}

/**
 * Parcelas com datas/valores escolhidos pelo usuário. Cada item traz o valor bruto da parcela
 * (principal + juros); a soma precisa bater com `value + interest` (tolerância de 1 centavo por parcela).
 * Juros e taxa do cartão são distribuídos proporcionalmente ao valor de cada parcela, então o
 * total da compra/venda continua igual ao do parcelamento automático.
 * Devolve `{ error }` quando o cronograma é inválido.
 */
export function scheduleInstallments(
  value: number,
  interest: number,
  cardFee: number,
  schedule: unknown,
): { parts: InstallmentPart[] } | { error: string } {
  if (!Array.isArray(schedule) || schedule.length < 1 || schedule.length > 60) return { error: "Informe de 1 a 60 parcelas." };
  const items: ScheduleItem[] = [];
  for (const raw of schedule) {
    const item = (raw || {}) as Record<string, unknown>;
    const date = String(item.date || "");
    const amount = Math.round((Number(item.value) || 0) * 100) / 100;
    if (!ISO_DATE.test(date)) return { error: "Informe a data de cada parcela." };
    if (!(amount > 0)) return { error: "Cada parcela precisa ter valor maior que zero." };
    items.push({ date, value: amount });
  }
  const gross = Math.round((Math.max(0, value) + Math.max(0, interest)) * 100);
  const sum = items.reduce((acc, item) => acc + Math.round(item.value * 100), 0);
  if (Math.abs(sum - gross) > items.length) {
    return { error: `A soma das parcelas (${(sum / 100).toFixed(2)}) não bate com o total (${(gross / 100).toFixed(2)}).` };
  }
  // Pequena diferença de arredondamento: ajusta a 1ª parcela para fechar o total exato.
  const weights = items.map((item) => Math.round(item.value * 100));
  weights[0] += gross - sum;
  const interests = proportional(Math.max(0, interest), weights);
  const fees = proportional(Math.max(0, cardFee), weights);
  return {
    parts: items.map((item, index) => ({
      number: index + 1,
      date: item.date,
      value: Math.round((weights[index] / 100 - interests[index]) * 100) / 100,
      interest: interests[index],
      cardFee: fees[index],
    })),
  };
}

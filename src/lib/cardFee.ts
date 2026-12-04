/*
 * Taxa do cartão (MDR / juros de parcelamento cobrados pela maquininha) em vendas no cartão.
 *
 * Decisões:
 * - A taxa é DESCONTADA do valor: líquido = valor + juros do cliente − taxa do cartão.
 *   (O campo `interest` continua sendo o juro que o cliente paga e soma no total.)
 * - A taxa incide sobre o valor bruto da venda (valor + juros do cliente).
 * - "Receber parcelado": a taxa total é dividida entre as parcelas (centavos na 1ª).
 * - "Receber de uma vez" (antecipação): uma única entrada com o valor cheio e uma taxa única;
 *   `cardPlan.installments` guarda em quantas vezes o cliente pagou (só referência).
 * - Os totais do financeiro (recebido, a receber, planilha, resumo do ano) usam o líquido.
 *   Lançamentos antigos não têm taxa (0), então nada muda para eles.
 */

export type CardReceive = "installments" | "anticipation";

export interface CardPlan {
  receive: CardReceive;
  /** Em quantas vezes o cliente pagou no cartão. */
  installments: number;
}

export interface CardSale {
  /** Quantas movimentações serão criadas (1 na antecipação). */
  count: number;
  /** Taxa total da venda, em R$. */
  cardFee: number;
  /** Taxa em % do valor bruto. */
  cardFeeRate: number;
  cardPlan?: CardPlan;
}

const cents = (value: number) => Math.round(value * 100) / 100;
const MAX_INSTALLMENTS = 60;

function clampCount(value: unknown) {
  return Math.min(MAX_INSTALLMENTS, Math.max(1, Math.floor(Number(value) || 1)));
}

/**
 * Taxa do cartão a partir do que foi digitado: em % (do bruto) ou em R$.
 * Nunca negativa nem maior que o bruto; devolve sempre os dois (R$ e %).
 */
export function computeCardFee(gross: number, mode: "percent" | "amount", input: number): { amount: number; rate: number } {
  const base = Math.max(0, Number(gross) || 0);
  const value = Math.max(0, Number(input) || 0);
  if (!(base > 0) || !(value > 0)) return { amount: 0, rate: 0 };
  if (mode === "percent") {
    const rate = Math.min(100, value);
    return { amount: cents((base * rate) / 100), rate: Math.round(rate * 100) / 100 };
  }
  const amount = cents(Math.min(base, value));
  return { amount, rate: Math.round((amount / base) * 10000) / 100 };
}

/** Valor líquido: o que de fato entra (valor + juros do cliente − taxa do cartão). */
export function netAmount(entry: { value: number; interest?: number | null; cardFee?: number | null }) {
  return cents((Number(entry.value) || 0) + (Number(entry.interest) || 0) - (Number(entry.cardFee) || 0));
}

/**
 * Lê do corpo da requisição o parcelamento e a taxa do cartão de uma venda.
 * `installments` = parcelas pedidas; `cardPlan.receive` = "anticipation" junta tudo numa entrada só.
 */
export function normalizeCardSale(body: Record<string, unknown>): CardSale {
  const requested = clampCount(body.installments);
  const rawPlan = body.cardPlan as Partial<CardPlan> | undefined;
  const anticipation = rawPlan?.receive === "anticipation";
  const planInstallments = Math.max(requested, clampCount(rawPlan?.installments));
  const cardFee = cents(Math.max(0, Number(body.cardFee) || 0));
  const cardFeeRate = Math.min(100, Math.max(0, Math.round((Number(body.cardFeeRate) || 0) * 100) / 100));
  const cardPlan: CardPlan | undefined =
    anticipation || (rawPlan && planInstallments > 1)
      ? { receive: anticipation ? "anticipation" : "installments", installments: planInstallments }
      : undefined;
  return {
    count: anticipation ? 1 : requested,
    cardFee,
    cardFeeRate,
    cardPlan,
  };
}

/** Divide um total em partes proporcionais aos pesos (centavos que sobram vão na 1ª). */
export function splitProportional(total: number, weights: number[]): number[] {
  const totalCents = Math.round(Math.max(0, total) * 100);
  const sum = weights.reduce((acc, weight) => acc + Math.max(0, weight), 0);
  if (!weights.length) return [];
  if (!(sum > 0)) return weights.map((_, index) => (index === 0 ? totalCents / 100 : 0));
  const parts = weights.map((weight) => Math.floor((totalCents * Math.max(0, weight)) / sum));
  parts[0] += totalCents - parts.reduce((acc, part) => acc + part, 0);
  return parts.map((part) => part / 100);
}

/** Chave da taxa lembrada: forma de pagamento + como recebe + parcelas. */
export function cardFeeKey(payment: string, receive: CardReceive, installments: number) {
  return `${String(payment || "").trim().toLowerCase()}|${receive}|${clampCount(installments)}`;
}

export interface CardFeeMemory {
  key: string;
  payment: string;
  receive: CardReceive;
  installments: number;
  rate: number;
  updatedAt: Date;
}

/** Atualiza a lista de taxas lembradas (a mais recente primeiro, no máximo 100). */
export function rememberCardFee(list: CardFeeMemory[], item: Omit<CardFeeMemory, "key" | "updatedAt">, now = new Date()): CardFeeMemory[] {
  const key = cardFeeKey(item.payment, item.receive, item.installments);
  const next: CardFeeMemory = { ...item, installments: clampCount(item.installments), key, updatedAt: now };
  return [next, ...list.filter((entry) => entry.key !== key)].slice(0, 100);
}

/** É pagamento no cartão (crédito, débito, parcelado...). */
export function isCardPayment(payment: string) {
  return /cart[aã]o|cr[eé]dito|d[eé]bito/i.test(String(payment || ""));
}

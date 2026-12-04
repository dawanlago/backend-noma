import { describe, expect, it } from "vitest";
import { cardFeeKey, computeCardFee, isCardPayment, netAmount, normalizeCardSale, rememberCardFee, splitProportional } from "./cardFee";
import { splitInstallments } from "./installments";
import { entryTotal } from "./lateCharge";

describe("financeiro: taxa do cartão", () => {
  it("calcula a taxa em % ou em R$ e devolve os dois", () => {
    expect(computeCardFee(1000, "percent", 4.99)).toEqual({ amount: 49.9, rate: 4.99 });
    expect(computeCardFee(1000, "amount", 50)).toEqual({ amount: 50, rate: 5 });
    // Nunca passa do valor bruto nem fica negativa.
    expect(computeCardFee(100, "amount", 500)).toEqual({ amount: 100, rate: 100 });
    expect(computeCardFee(100, "percent", -3)).toEqual({ amount: 0, rate: 0 });
    expect(computeCardFee(0, "percent", 3)).toEqual({ amount: 0, rate: 0 });
  });

  it("líquido = valor + juros do cliente − taxa; o total do mês usa o líquido", () => {
    expect(netAmount({ value: 1000, interest: 0, cardFee: 49.9 })).toBe(950.1);
    expect(netAmount({ value: 1000, interest: 100, cardFee: 55 })).toBe(1045);
    expect(entryTotal({ value: 1000, interest: 0, cardFee: 49.9, lateCharge: { total: 10 } })).toBe(960.1);
    // Lançamentos antigos (sem taxa) não mudam.
    expect(entryTotal({ value: 1000, interest: 20 })).toBe(1020);
  });

  it("recebendo parcelado, a taxa é dividida entre as parcelas", () => {
    const parts = splitInstallments(1000, 0, 3, "2026-12-10", 50);
    expect(parts.map((part) => part.cardFee)).toEqual([16.68, 16.66, 16.66]);
    const net = parts.reduce((sum, part) => sum + netAmount(part), 0);
    expect(Math.round(net * 100) / 100).toBe(950);
  });

  it("antecipação: uma entrada só, guardando em quantas vezes o cliente pagou", () => {
    const sale = normalizeCardSale({ installments: 6, cardFee: 87.5, cardFeeRate: 8.75, cardPlan: { receive: "anticipation" } });
    expect(sale).toEqual({ count: 1, cardFee: 87.5, cardFeeRate: 8.75, cardPlan: { receive: "anticipation", installments: 6 } });
  });

  it("parcelado mês a mês: mantém o número de parcelas", () => {
    expect(normalizeCardSale({ installments: 3, cardFee: 30, cardFeeRate: 3, cardPlan: { receive: "installments" } })).toEqual({
      count: 3,
      cardFee: 30,
      cardFeeRate: 3,
      cardPlan: { receive: "installments", installments: 3 },
    });
    // Sem plano de cartão (ex.: boleto) continua como antes.
    expect(normalizeCardSale({ installments: 2 })).toEqual({ count: 2, cardFee: 0, cardFeeRate: 0, cardPlan: undefined });
    expect(normalizeCardSale({ installments: 500, cardFee: -1 }).count).toBe(60);
  });

  it("divide a taxa proporcionalmente a parcelas de valores diferentes", () => {
    expect(splitProportional(30, [500, 250, 250])).toEqual([15, 7.5, 7.5]);
    expect(splitProportional(10, [1, 1, 1])).toEqual([3.34, 3.33, 3.33]);
    expect(splitProportional(5, [0, 0])).toEqual([5, 0]);
  });

  it("lembra a última taxa por forma de pagamento, recebimento e parcelas", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    let list = rememberCardFee([], { payment: "Cartão", receive: "installments", installments: 3, rate: 4.2 }, now);
    list = rememberCardFee(list, { payment: "Cartão", receive: "anticipation", installments: 3, rate: 9 }, now);
    list = rememberCardFee(list, { payment: "cartão", receive: "installments", installments: 3, rate: 4.5 }, now);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ key: cardFeeKey("Cartão", "installments", 3), rate: 4.5 });
    expect(list[1]).toMatchObject({ receive: "anticipation", rate: 9 });
  });

  it("reconhece formas de pagamento no cartão", () => {
    expect(isCardPayment("Cartão")).toBe(true);
    expect(isCardPayment("Cartão de crédito")).toBe(true);
    expect(isCardPayment("Débito")).toBe(true);
    expect(isCardPayment("Pix")).toBe(false);
  });
});

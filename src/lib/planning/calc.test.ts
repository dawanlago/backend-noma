import { describe, expect, it } from "vitest";
import {
  aggregate,
  actualRow,
  compare,
  computePlan,
  computeProjection,
  emptyActual,
  emptyInputs,
  estimateTermEffect,
  evaluateKr,
  evaluateObjective,
  itemMonthly,
  statusOf,
  summarize,
  type KeyResult,
  type MonthActual,
} from "./calc";
import { sampleInputs } from "./sample";

const close = (value: unknown, expected: number, tolerance = 1) => {
  expect(typeof value).toBe("number");
  expect(Math.abs((value as number) - expected)).toBeLessThanOrEqual(tolerance);
};

describe("planejamento: teste de aceitação (template, cenário Realista)", () => {
  const inputs = sampleInputs();
  const projection = computeProjection(inputs);
  const summary = summarize(inputs, projection);

  it("reproduz os valores do template", () => {
    expect(summary.gross).toBeCloseTo(600000, 6);
    expect(summary.cm).toBeCloseTo(348816, 6);
    expect(summary.ebitda).toBeCloseTo(96589.6, 6);
    expect(summary.netProfit).toBeCloseTo(90589.6, 6);
    expect(summary.finalCash).toBeCloseTo(54294.8, 6);
    expect(summary.fixedTotal).toBeCloseTo(252226.4, 6);
    close(summary.fixedPerMonth, 21019);
    expect(summary.taxes).toBeCloseTo(63360, 6);
    expect(summary.net).toBeCloseTo(536640, 6);
  });

  it("bate os trimestres (receita / EBITDA / lucro / caixa no fim)", () => {
    const expected = [
      [132000, 13844, 12344, 27172],
      [144000, 20713, 19213, 32778],
      [156000, 27582, 26082, 41819],
      [168000, 34451, 32951, 54295],
    ];
    projection.quarters.forEach((row, index) => {
      close(row.gross, expected[index][0]);
      close(row.ebitda, expected[index][1]);
      close(row.netProfit, expected[index][2]);
      close(row.cash, expected[index][3]);
    });
  });

  it("bate os três cenários do protótipo (diferença de até R$ 1)", () => {
    const plan = computePlan(inputs);
    const table = {
      pessimista: [480000, 279053, 27900, 21900, 19950],
      realista: [600000, 348816, 96590, 90590, 54295],
      otimista: [720000, 418579, 165280, 159280, 88640],
    } as const;
    for (const [key, values] of Object.entries(table)) {
      const s = plan.scenarios[key as keyof typeof table];
      close(s.gross, values[0]);
      close(s.cm, values[1]);
      close(s.ebitda, values[2]);
      close(s.netProfit, values[3]);
      close(s.finalCash, values[4]);
    }
  });

  it("ponto de equilíbrio: sem dívidas (especificação) ≈ 29; com dívidas (protótipo) 29,6 → 30", () => {
    close(summary.cmPerProject, 8720.4, 0.01);
    close(summary.breakevenExact, 28.92, 0.01);
    expect(summary.breakevenProjects).toBe(29);
    expect(summary.slackProjects).toBe(11);
    close(summary.breakevenAltExact, 29.61, 0.01);
    const withDebt = summarize({ ...inputs, breakevenWithDebt: true }, projection);
    expect(withDebt.breakevenProjects).toBe(30);
    expect(withDebt.slackProjects).toBe(10);
  });

  it("para onde vai a receita soma a receita bruta", () => {
    const total = summary.whereRevenueGoes.reduce((acc, item) => acc + item.value, 0);
    expect(total).toBeCloseTo(600000, 6);
  });

  it("pior trimestre de resultado é o 1º", () => {
    expect(summary.worstQuarter.index).toBe(0);
  });

  it("estimativa do efeito do prazo: a receber em 1º/jan − receita de dezembro ÷ 30 × prazo", () => {
    expect(estimateTermEffect(inputs.cash, 56000)).toBeCloseTo(-16000, 6);
    // Sem o valor digitado, a projeção usa a estimativa (dá o mesmo −16.000 com 40.000 a receber e 30 dias).
    const auto = computeProjection({ ...inputs, cash: { ...inputs.cash, termEffect: null } });
    expect(auto.termEffectIsEstimate).toBe(true);
    expect(auto.year.cash).toBeCloseTo(54294.8, 6);
  });
});

describe("planejamento: regras de cálculo", () => {
  it("plano vazio não quebra e dá zero", () => {
    const plan = computePlan(emptyInputs());
    expect(plan.summary.gross).toBe(0);
    expect(plan.summary.breakevenExact).toBeNull();
    expect(plan.actualYear).toBeNull();
    expect(plan.comparison.ytd.every((line) => line.status === "none")).toBe(true);
  });

  it("item com meses escolhidos divide o total só por eles", () => {
    const months = Array.from({ length: 12 }, (_, index) => index >= 5);
    const values = itemMonthly({ id: "x", name: "Filmmaker", qty: 7, unit: 3000, months });
    expect(values.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(values[5]).toBe(3000);
    expect(values.reduce((a, b) => a + b, 0)).toBe(21000);
  });

  it("contratação planejada entra na equipe só a partir do mês de entrada", () => {
    const inputs = sampleInputs();
    inputs.collaborators = inputs.collaborators.map((person) => (person.id === "film" ? { ...person, plannedFixed: 3000 } : person));
    const projection = computeProjection(inputs);
    expect(projection.months[4].team).toBe(10700);
    expect(projection.months[5].team).toBe(13700);
  });

  it("economias e comissões reduzem/compõem a margem", () => {
    const inputs = sampleInputs();
    inputs.variable = { ...inputs.variable, cashPortionPct: 50, cashDiscountPct: 10, execSavingPct: 5, salesCommissionPct: 5, salesSharePct: 50, treasuryCommissionPct: 10, execCommissionPct: 20 };
    const y = computeProjection(inputs).year;
    const net = 536640;
    const vcGross = net * 0.35;
    const treasury = vcGross * 0.5 * 0.1;
    const exec = vcGross * 0.05;
    const commissions = net * 0.5 * 0.05 + treasury * 0.1 + exec * 0.2;
    expect(y.treasurySaving).toBeCloseTo(treasury, 6);
    expect(y.execSaving).toBeCloseTo(exec, 6);
    expect(y.variableCost).toBeCloseTo(vcGross - treasury - exec, 6);
    expect(y.commissions).toBeCloseTo(commissions, 6);
    expect(y.cm).toBeCloseTo(net - (vcGross - treasury - exec) - commissions, 6);
  });

  it("regimes tributários", () => {
    const inputs = sampleInputs();
    const taxesOf = (taxes: Partial<typeof inputs.taxes>) => computeProjection({ ...inputs, taxes: { ...inputs.taxes, ...taxes } }).year.taxes as number;
    expect(taxesOf({ regime: "mei", meiMonthly: 80 })).toBeCloseTo(960, 6);
    expect(taxesOf({ regime: "simples_hibrido", hybridDasRate: 8, hybridCbsRate: 3, hybridCbsCreditRate: 1 })).toBeCloseTo(60000, 6);
    // Presumido: ISS 5% + PIS 0,65% + COFINS 3% + IRPJ 15% e CSLL 9% sobre 32% (+10% do que passar de 20 mil/mês na base).
    const presumido = taxesOf({ regime: "presumido", issRate: 5, pisRate: 0.65, cofinsRate: 3 });
    const base = 600000 * 0.32;
    const additional = [44000, 48000, 52000, 56000].reduce((acc, gross) => acc + 3 * Math.max(0, gross * 0.32 - 20000) * 0.1, 0);
    expect(presumido).toBeCloseTo(600000 * 0.0865 + base * 0.15 + base * 0.09 + additional, 6);
    // Lucro Real: imposto sobre o lucro consistente (ponto fixo).
    const inputsReal = { ...inputs, taxes: { ...inputs.taxes, regime: "real" as const, issRate: 5, pisRate: 1.65, cofinsRate: 7.6, realIncomeRate: 34 } };
    const real = computeProjection(inputsReal);
    real.detail.forEach((detail, index) => {
      const pretax = (real.months[index].netProfit as number) + detail.incomeTax;
      expect(detail.incomeTax).toBeCloseTo(0.34 * Math.max(0, pretax), 6);
    });
  });
});

describe("planejamento: Realizado (vazio ≠ zero) e Projetado × Realizado", () => {
  const full = (values: Partial<MonthActual>): MonthActual => ({ ...emptyActual(), ...values });
  const january: MonthActual = full({
    projects: 3,
    gross: 40000,
    taxes: 4224,
    variableCost: 12000,
    treasurySaving: 0,
    execSaving: 0,
    commissions: 0,
    partners: 1300,
    structure: 1950,
    team: 10700,
    subscriptions: 1200,
    mediaExtras: 1500,
    proLabore: 4300,
    debts: 500,
    distribution: 0,
    cash: 26000,
  });

  it("calculados só existem com tudo informado", () => {
    const row = actualRow(january);
    expect(row.net).toBe(35776);
    expect(row.cm).toBe(23776);
    expect(row.fixedTotal).toBe(20950);
    expect(row.ebitda).toBe(2826);
    expect(row.netProfit).toBe(2326);
    expect(row.ticket).toBeCloseTo(13333.33, 2);
    const partial = actualRow(full({ gross: 40000 }));
    expect(partial.net).toBeNull();
    expect(partial.ticket).toBeNull();
    const zero = actualRow(full({ gross: 0, taxes: 0 }));
    expect(zero.net).toBe(0);
  });

  it("acumulado estrito: mês faltando = sem dado", () => {
    const rows = [actualRow(january), actualRow(emptyActual())];
    expect(aggregate(rows, 1, 2).gross).toBeNull();
    expect(aggregate(rows, 1, 2, false).gross).toBe(40000);
    expect(aggregate(rows, 1, 1).gross).toBe(40000);
  });

  it("status: mais é melhor, menos é melhor e pontos percentuais", () => {
    expect(statusOf(100, 100, 1)).toBe("ok");
    expect(statusOf(100, 91, 1)).toBe("warn");
    expect(statusOf(100, 90, 1)).toBe("warn");
    expect(statusOf(100, 89, 1)).toBe("bad");
    expect(statusOf(100, 105, -1)).toBe("warn");
    expect(statusOf(100, 111, -1)).toBe("bad");
    expect(statusOf(100, 95, -1)).toBe("ok");
    expect(statusOf(35, 35.8, -1, "pct")).toBe("warn");
    expect(statusOf(35, 36.5, -1, "pct")).toBe("bad");
    expect(statusOf(100, null, 1)).toBe("none");
    expect(statusOf(null, 5, 1)).toBe("none");
  });

  it("comparação do mês, acumulado e fechamento previsto", () => {
    const inputs = sampleInputs();
    inputs.actuals[0] = january;
    const plan = computePlan(inputs);
    expect(plan.refMonth).toBe(1);
    const gross = plan.comparison.month.find((line) => line.key === "gross")!;
    expect(gross.projected).toBeCloseTo(44000, 6);
    expect(gross.actual).toBe(40000);
    expect(gross.variation).toBeCloseTo(-9.0909, 3);
    expect(gross.status).toBe("warn");
    const forecast = plan.comparison.forecast.find((line) => line.key === "gross")!;
    expect(forecast.actual).toBeCloseTo(596000, 6);
    const cash = plan.comparison.forecast.find((line) => line.key === "cash")!;
    // Caixa previsto = caixa final projetado + (realizado − projetado) no mês de referência.
    expect(cash.actual).toBeCloseTo((plan.projection.year.cash as number) + (26000 - (plan.projection.months[0].cash as number)), 6);
    expect(compare(plan.projection.months, plan.actualRows, 2).month.every((line) => line.status === "none")).toBe(true);
  });
});

describe("planejamento: OKRs", () => {
  const kr = (values: Partial<KeyResult>): KeyResult => ({
    id: "kr",
    title: "",
    owner: "",
    source: "gross",
    count: "ytd",
    type: "advance",
    unit: "currency",
    start: 0,
    target: 600000,
    manual: Array.from({ length: 12 }, () => null),
    override: null,
    ...values,
  });
  const inputs = sampleInputs();
  inputs.actuals[0] = { ...emptyActual(), gross: 44000, projects: 3 };
  inputs.actuals[1] = { ...emptyActual(), gross: 40000, projects: 3 };
  const plan = computePlan(inputs, 2);

  it("fonte financeira acumulada: esperado cresce linear até a meta", () => {
    const result = evaluateKr(kr({}), plan.projection.months, plan.actualRows, 2);
    expect(result.actual).toBe(84000);
    expect(result.expected).toBeCloseTo(100000, 6);
    expect(result.progress).toBeCloseTo(0.14, 6);
    expect(result.status).toBe("bad");
    expect(result.projection).toBeCloseTo(600000, 6);
  });

  it("razão (ticket), manutenção e valor digitado por cima", () => {
    const ticket = evaluateKr(kr({ source: "ticket", type: "maintain", target: 15000 }), plan.projection.months, plan.actualRows, 2);
    expect(ticket.actual).toBe(14000);
    expect(ticket.status).toBe("warn");
    const override = evaluateKr(kr({ source: "ticket", type: "maintain", target: 15000, override: 15500 }), plan.projection.months, plan.actualRows, 2);
    expect(override.status).toBe("ok");
    expect(override.automatic).toBe(14000);
  });

  it("manual: valor do mês, média e sem dado", () => {
    const manual = Array.from({ length: 12 }, () => null as number | null);
    manual[0] = 3100;
    manual[1] = 3300;
    const followers = evaluateKr(kr({ source: "manual", count: "month", start: 3000, target: 3600, unit: "number", manual }), [], [], 2);
    expect(followers.actual).toBe(3300);
    expect(followers.expected).toBeCloseTo(3100, 6);
    expect(followers.status).toBe("ok");
    expect(followers.progress).toBeCloseTo(0.5, 6);
    const avg = evaluateKr(kr({ source: "manual", count: "avg", type: "maintain", target: 9, unit: "score", manual }), [], [], 2);
    expect(avg.actual).toBe(3200);
    const empty = evaluateKr(kr({ source: "manual", count: "month", manual }), [], [], 5);
    expect(empty.status).toBe("none");
  });

  it("status do objetivo: algum fora → fora; nenhum dado → sem dado", () => {
    const objective = evaluateObjective(
      { id: "o", title: "", owner: "", krs: [kr({ id: "a" }), kr({ id: "b", source: "ticket", type: "maintain", target: 15000 })] },
      plan.projection.months,
      plan.actualRows,
      2,
    );
    expect(objective.status).toBe("bad");
    expect(objective.onTargetPct).toBe(0);
    const none = evaluateObjective({ id: "o", title: "", owner: "", krs: [kr({ source: "manual" })] }, [], [], 2);
    expect(none.status).toBe("none");
  });
});

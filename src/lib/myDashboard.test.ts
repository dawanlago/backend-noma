import { describe, expect, it } from "vitest";
import {
  WEEKLY_CAPACITY_SEC,
  calendarDots,
  capacityPct,
  dashPeriod,
  daysSince,
  doneWithin,
  executionPct,
  monthBounds,
  openDueWithin,
  parseDashRange,
  projectOverviewCounts,
  splitWithOthers,
  trend,
} from "./myDashboard";
import { dayKey } from "./timeTracking";
import { canViewOthers } from "../controllers/myDashboard.controller";

// Quarta-feira, 2 de dezembro de 2026, 15:00 em Brasília (18:00 UTC).
const NOW = new Date("2026-12-02T18:00:00Z");

describe("dashPeriod", () => {
  it("semana: seg–dom atual e o mesmo trecho decorrido da semana anterior", () => {
    const period = dashPeriod("week", NOW);
    expect(period.days[0]).toBe("2026-11-30");
    expect(period.days).toHaveLength(7);
    expect(dayKey(period.prevFrom)).toBe("2026-11-23");
    // Decorrido: seg 00:00 → qua 15:00 = 2 dias e 15h.
    expect(period.prevTo.getTime() - period.prevFrom.getTime()).toBe(NOW.getTime() - period.from.getTime());
  });

  it("mês: começa no mês anterior e não passa do início do mês atual", () => {
    const period = dashPeriod("month", new Date("2026-03-31T15:00:00Z"));
    expect(dayKey(period.from)).toBe("2026-03-01");
    expect(dayKey(period.prevFrom)).toBe("2026-02-01");
    // Fevereiro é mais curto: o trecho anterior para no fim de fevereiro.
    expect(period.prevTo.getTime()).toBe(period.from.getTime());
  });

  it("mês de janeiro compara com dezembro do ano anterior", () => {
    const period = dashPeriod("month", new Date("2027-01-10T12:00:00Z"));
    expect(dayKey(period.prevFrom)).toBe("2026-12-01");
  });

  it("range inválido vira semana", () => {
    expect(parseDashRange("year")).toBe("week");
    expect(parseDashRange("month")).toBe("month");
  });
});

describe("indicadores", () => {
  it("execução = concluídas ÷ (concluídas + abertas com prazo)", () => {
    expect(executionPct(3, 1)).toBe(75);
    expect(executionPct(0, 4)).toBe(0);
    expect(executionPct(0, 0)).toBeNull();
  });

  it("tendência com direção e % (sem % quando o anterior é zero)", () => {
    expect(trend(12, 10)).toEqual({ delta: 2, pct: 20, direction: "up" });
    expect(trend(5, 10)).toEqual({ delta: -5, pct: -50, direction: "down" });
    expect(trend(3, 0)).toEqual({ delta: 3, pct: null, direction: "up" });
    expect(trend(0, 0).direction).toBe("flat");
  });

  it("capacidade semanal de 40h, sem teto", () => {
    expect(WEEKLY_CAPACITY_SEC).toBe(40 * 3600);
    expect(capacityPct(20 * 3600)).toBe(50);
    expect(capacityPct(44 * 3600)).toBe(110);
    expect(capacityPct(10, 0)).toBe(0);
  });

  it("dias desde a entrada (no horário de Brasília)", () => {
    expect(daysSince("2026-11-02T12:00:00Z", NOW)).toBe(30);
    expect(daysSince(undefined, NOW)).toBe(0);
  });

  it("concluída no período e aberta com prazo no período", () => {
    const from = new Date("2026-11-30T03:00:00Z");
    const to = new Date("2026-12-07T03:00:00Z");
    expect(doneWithin({ done: true, doneAt: "2026-12-01T10:00:00Z" }, from, to)).toBe(true);
    expect(doneWithin({ done: true, doneAt: "2026-11-29T10:00:00Z" }, from, to)).toBe(false);
    expect(doneWithin({ done: false, doneAt: "2026-12-01T10:00:00Z" }, from, to)).toBe(false);
    expect(openDueWithin({ done: false, dueDate: "2026-12-06" }, "2026-11-30", "2026-12-06")).toBe(true);
    expect(openDueWithin({ done: false, dueDate: "" }, "2026-11-30", "2026-12-06")).toBe(false);
    expect(openDueWithin({ done: true, dueDate: "2026-12-01" }, "2026-11-30", "2026-12-06")).toBe(false);
  });
});

describe("splitWithOthers", () => {
  it("mantém os maiores, soma o resto em Outros e fecha 100%", () => {
    const { totalSec, parts } = splitWithOthers(
      [
        { key: "a", name: "A", sec: 100 },
        { key: "b", name: "B", sec: 100 },
        { key: "c", name: "C", sec: 100 },
        { key: "d", name: "D", sec: 0 },
      ],
      2,
    );
    expect(totalSec).toBe(300);
    expect(parts.map((part) => part.name)).toEqual(["A", "B", "Outros"]);
    expect(parts.reduce((sum, part) => sum + part.pct, 0)).toBe(100);
  });

  it("sem tempo: lista vazia", () => {
    expect(splitWithOthers([])).toEqual({ totalSec: 0, parts: [] });
  });
});

describe("agenda", () => {
  it("pontos do calendário por dia com abertas", () => {
    expect(
      calendarDots([
        { dueDate: "2026-12-02", done: false },
        { dueDate: "2026-12-02", done: true },
        { dueDate: "", done: false },
      ]),
    ).toEqual({ "2026-12-02": { total: 2, open: 1 } });
  });

  it("limites do mês e fallback para o mês atual", () => {
    expect(monthBounds("2026-02")).toEqual({ month: "2026-02", first: "2026-02-01", last: "2026-02-28" });
    expect(monthBounds("2026-13", NOW).month).toBe("2026-12");
  });
});

describe("canViewOthers", () => {
  const req = (role: string, projetos: string) =>
    ({ user: { role }, access: { levels: { projetos } } }) as unknown as Parameters<typeof canViewOthers>[0];
  it("admin ou nível Todos em projetos veem outras pessoas", () => {
    expect(canViewOthers(req("admin", "none"))).toBe(true);
    expect(canViewOthers(req("manager", "all"))).toBe(true);
    expect(canViewOthers(req("seller", "own"))).toBe(false);
  });
});

describe("visão geral dos projetos no painel", () => {
  const opts = {
    today: "2026-12-14",
    weekEnd: "2026-12-20",
    from: new Date("2026-12-14T03:00:00Z"),
    to: new Date("2026-12-21T03:00:00Z"),
    changeLabelIds: new Set(["chg"]),
  };
  it("separa as demandas como as colunas da visão geral", () => {
    const counts = projectOverviewCounts(
      [
        { done: false, dueDate: "2026-12-10" },
        { done: false, dueDate: "2026-12-14" },
        { done: false, dueDate: "2026-12-20" },
        { done: false, dueDate: "2026-12-28" },
        { done: false },
        { done: false, dueDate: "2026-12-01", labelIds: ["chg"] },
        { done: false, changeRequestOpen: true },
        { done: true, doneAt: new Date("2026-12-15T12:00:00Z") },
        { done: true, doneAt: new Date("2026-12-10T12:00:00Z") },
      ],
      opts,
    );
    expect(counts).toEqual({ late: 1, thisWeek: 2, inProgress: 2, inChange: 2, delivered: 1 });
  });
  it("lista vazia zera tudo", () => {
    expect(projectOverviewCounts([], opts)).toEqual({ late: 0, thisWeek: 0, inProgress: 0, inChange: 0, delivered: 0 });
  });
});

describe("acesso rápido e meta do mês", () => {
  it("aceita páginas do sistema e links; descarta o resto", async () => {
    const { sanitizeShortcuts } = await import("./myDashboard");
    expect(
      sanitizeShortcuts([
        { label: "CRM", href: "/crm" },
        { label: "Repetido", href: "/crm" },
        { label: "Drive", href: "drive.google.com/x" },
        { label: "Ruim", href: "javascript:alert(1)" },
        { label: "Outro site", href: "//mal.com" },
        { label: "", href: "/agenda" },
      ]),
    ).toEqual([
      { label: "CRM", href: "/crm" },
      { label: "Drive", href: "https://drive.google.com/x" },
    ]);
  });

  it("calcula quanto falta para a meta", async () => {
    const { goalProgress } = await import("./myDashboard");
    expect(goalProgress(7500, 10000)).toEqual({ received: 7500, goal: 10000, pct: 75, missing: 2500 });
    expect(goalProgress(500, 0)).toMatchObject({ pct: null, missing: 0 });
    expect(goalProgress(12000, 10000)).toMatchObject({ pct: 120, missing: 0 });
  });
});

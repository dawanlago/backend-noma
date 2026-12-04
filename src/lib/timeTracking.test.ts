import { describe, expect, it } from "vitest";
import {
  addDays,
  dailySeries,
  dayKey,
  dayStart,
  entryDuration,
  entryTaskIds,
  MAX_ENTRY_TASKS,
  requestedTaskIds,
  taskTitlesLabel,
  loadPct,
  overlapSec,
  parseRange,
  rangeBounds,
  sumBy,
  teamStatus,
  totalSec,
} from "./timeTracking";

// Quarta-feira, 2 de dezembro de 2026, 15:00 em Brasília (18:00 UTC).
const NOW = new Date("2026-12-02T18:00:00Z");
const at = (iso: string) => new Date(iso);

describe("registro de tempo: datas em Brasília", () => {
  it("dia local de um instante (UTC−3)", () => {
    expect(dayKey(at("2026-12-02T02:59:00Z"))).toBe("2026-12-01");
    expect(dayKey(at("2026-12-02T03:00:00Z"))).toBe("2026-12-02");
  });

  it("início do dia e soma de dias", () => {
    expect(dayStart("2026-12-02").toISOString()).toBe("2026-12-02T03:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("registro de tempo: duração", () => {
  it("encerrado usa a duração gravada", () => {
    expect(entryDuration({ startedAt: at("2026-12-02T12:00:00Z"), endedAt: at("2026-12-02T13:00:00Z"), durationSec: 3600 }, NOW)).toBe(3600);
  });

  it("encerrado sem duração calcula pelo início e fim", () => {
    expect(entryDuration({ startedAt: at("2026-12-02T12:00:00Z"), endedAt: at("2026-12-02T12:30:00Z") }, NOW)).toBe(1800);
  });

  it("rodando conta até agora", () => {
    expect(entryDuration({ startedAt: at("2026-12-02T17:00:00Z"), endedAt: null }, NOW)).toBe(3600);
  });

  it("nunca negativo", () => {
    expect(entryDuration({ startedAt: at("2026-12-02T19:00:00Z"), endedAt: null }, NOW)).toBe(0);
  });

  it("um timer que virou a noite conta em cada dia", () => {
    const entry = { startedAt: at("2026-12-02T02:00:00Z"), endedAt: at("2026-12-02T04:00:00Z"), durationSec: 7200 }; // 23h → 1h local
    expect(overlapSec(entry, dayStart("2026-12-01"), dayStart("2026-12-02"), NOW)).toBe(3600);
    expect(overlapSec(entry, dayStart("2026-12-02"), dayStart("2026-12-03"), NOW)).toBe(3600);
  });
});

describe("registro de tempo: períodos", () => {
  it("hoje: um dia, série dos últimos 7", () => {
    const bounds = rangeBounds("today", NOW);
    expect(bounds.from.toISOString()).toBe("2026-12-02T03:00:00.000Z");
    expect(bounds.to.toISOString()).toBe("2026-12-03T03:00:00.000Z");
    expect(bounds.days).toEqual(["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
  });

  it("semana: de segunda a domingo", () => {
    const bounds = rangeBounds("week", NOW);
    expect(bounds.days[0]).toBe("2026-11-30");
    expect(bounds.days[6]).toBe("2026-12-06");
    // Domingo ainda é da semana que começou na segunda anterior.
    expect(rangeBounds("week", at("2026-12-06T20:00:00Z")).days[0]).toBe("2026-11-30");
  });

  it("mês: todos os dias do mês", () => {
    const bounds = rangeBounds("month", NOW);
    expect(bounds.days).toHaveLength(31);
    expect(bounds.days[0]).toBe("2026-12-01");
    expect(rangeBounds("month", at("2027-02-10T12:00:00Z")).days).toHaveLength(28);
  });

  it("todo o período: desde sempre, série dos últimos 30 dias", () => {
    const bounds = rangeBounds("all", NOW);
    expect(bounds.from.getTime()).toBe(0);
    expect(bounds.days).toHaveLength(30);
    expect(bounds.days[29]).toBe("2026-12-02");
  });

  it("range inválido cai no padrão", () => {
    expect(parseRange("week")).toBe("week");
    expect(parseRange("ano")).toBe("today");
    expect(parseRange(undefined, "month")).toBe("month");
  });
});

describe("registro de tempo: resumo", () => {
  const entries = [
    { userId: "u1", projectId: "p1", taskId: "t1", startedAt: at("2026-12-02T12:00:00Z"), endedAt: at("2026-12-02T13:30:00Z"), durationSec: 5400 },
    { userId: "u2", projectId: "p2", startedAt: at("2026-12-02T14:00:00Z"), endedAt: at("2026-12-02T14:30:00Z"), durationSec: 1800 },
    { userId: "u1", projectId: "p1", startedAt: at("2026-12-01T12:00:00Z"), endedAt: at("2026-12-01T14:00:00Z"), durationSec: 7200 },
    { userId: "u2", startedAt: at("2026-12-02T17:30:00Z"), endedAt: null },
  ];
  const today = rangeBounds("today", NOW);

  it("total do período", () => {
    expect(totalSec(entries, today.from, today.to, NOW)).toBe(5400 + 1800 + 1800);
  });

  it("por projeto, maior primeiro, ignorando o que não tem projeto", () => {
    expect(sumBy(entries, (entry) => entry.projectId, today.from, today.to, NOW)).toEqual([
      { id: "p1", sec: 5400 },
      { id: "p2", sec: 1800 },
    ]);
  });

  it("por pessoa conta o timer rodando", () => {
    expect(sumBy(entries, (entry) => entry.userId, today.from, today.to, NOW)).toEqual([
      { id: "u1", sec: 5400 },
      { id: "u2", sec: 3600 },
    ]);
  });

  it("série diária", () => {
    const series = dailySeries(entries, ["2026-12-01", "2026-12-02"], NOW);
    expect(series).toEqual([
      { date: "2026-12-01", sec: 7200 },
      { date: "2026-12-02", sec: 9000 },
    ]);
  });
});

describe("registro de tempo: visão da equipe", () => {
  it("situação: ativo, pausa ou livre", () => {
    expect(teamStatus(true, 0)).toBe("ativo");
    expect(teamStatus(false, 60)).toBe("pausa");
    expect(teamStatus(false, 0)).toBe("livre");
  });

  it("carga: maior entre atividades abertas ÷ 8 e tempo ÷ 8h por dia", () => {
    expect(loadPct(0, 0)).toBe(0);
    expect(loadPct(2, 0)).toBe(25);
    expect(loadPct(4, 0)).toBe(50);
    expect(loadPct(1, 6 * 3600)).toBe(75);
    expect(loadPct(20, 0)).toBe(100);
    expect(loadPct(0, 20 * 3600, 5)).toBe(50);
  });
});

describe("registro de tempo: demandas mencionadas", () => {
  it("junta taskIds e o taskId antigo, sem repetir", () => {
    expect(entryTaskIds({ taskId: "a", taskIds: ["a", "b"] })).toEqual(["a", "b"]);
    expect(entryTaskIds({ taskId: "a" })).toEqual(["a"]);
    expect(entryTaskIds({ taskIds: ["b", "c"] })).toEqual(["b", "c"]);
    expect(entryTaskIds({})).toEqual([]);
  });

  it("lê taskIds ou taskId do corpo", () => {
    expect(requestedTaskIds({})).toBeUndefined();
    expect(requestedTaskIds({ projectId: "p" })).toBeUndefined();
    expect(requestedTaskIds({ taskId: "a" })).toEqual(["a"]);
    expect(requestedTaskIds({ taskId: "" })).toEqual([]);
    expect(requestedTaskIds({ taskIds: [" a ", "b", "a", ""] })).toEqual(["a", "b"]);
    expect(requestedTaskIds({ taskIds: [], taskId: "a" })).toEqual([]);
    expect(requestedTaskIds({ taskIds: null })).toEqual([]);
    const many = Array.from({ length: 15 }, (_, i) => `t${i}`);
    expect(requestedTaskIds({ taskIds: many })).toHaveLength(MAX_ENTRY_TASKS);
  });

  it("rótulo com os títulos na ordem", () => {
    const titles = new Map([
      ["a", "[P02.12] Natal – ACN"],
      ["b", "Teaser"],
    ]);
    expect(taskTitlesLabel(["a", "b", "x"], titles)).toBe("[P02.12] Natal – ACN, Teaser");
    expect(taskTitlesLabel([], titles)).toBe("");
  });

  it("tempo conta inteiro para cada demanda mencionada", () => {
    const day = rangeBounds("today", NOW);
    const list = [
      { userId: "u1", taskIds: ["a", "b"], taskId: "a", startedAt: at("2026-12-02T12:00:00Z"), endedAt: at("2026-12-02T13:00:00Z"), durationSec: 3600 },
      { userId: "u1", taskId: "b", startedAt: at("2026-12-02T14:00:00Z"), endedAt: at("2026-12-02T14:30:00Z"), durationSec: 1800 },
    ];
    expect(sumBy(list, (entry) => entryTaskIds(entry), day.from, day.to, NOW)).toEqual([
      { id: "b", sec: 5400 },
      { id: "a", sec: 3600 },
    ]);
  });
});

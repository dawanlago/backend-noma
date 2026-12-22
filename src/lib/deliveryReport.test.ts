import { describe, expect, it } from "vitest";
import { changesOf, deliveryRow, deliveryTotals, groupDeliveries, monthlySeries, monthsBetween, reportPeriod } from "./deliveryReport";

const project = { name: "Reels", client: "Clínica" };
const row = (id: string, dueDate: string, doneAt: string, extra = {}) => deliveryRow({ _id: id, title: id, projectId: "p", ownerId: "u", dueDate, doneAt, createdAt: "2026-11-01T12:00:00Z", ...extra }, project, "Ana");

describe("dashboard de entregas", () => {
  it("conta os dias depois do prazo no horário de Brasília", () => {
    expect(row("a", "2026-11-10", "2026-11-13T15:00:00Z").lateDays).toBe(3);
    // 01h UTC do dia 11 ainda é dia 10 em Brasília: no prazo.
    expect(row("b", "2026-11-10", "2026-11-11T01:00:00Z")).toMatchObject({ lateDays: 0, doneDate: "2026-11-10" });
    expect(row("c", "", "2026-11-11T12:00:00Z").lateDays).toBeNull();
  });

  it("usa o contador de alterações ou o histórico, o que for maior", () => {
    expect(changesOf({ adjustmentRounds: 2, history: [{ kind: "change_request" }] })).toBe(2);
    expect(changesOf({ history: [{ kind: "change_request" }, { kind: "done" }, { kind: "change_request" }] })).toBe(2);
    expect(changesOf({})).toBe(0);
  });

  it("calcula a taxa de atraso só sobre as entregas com prazo", () => {
    const rows = [
      row("a", "2026-11-10", "2026-11-13T15:00:00Z", { adjustmentRounds: 3 }),
      row("b", "2026-11-10", "2026-11-09T15:00:00Z"),
      row("c", "", "2026-12-02T12:00:00Z", { adjustmentRounds: 1 }),
    ];
    expect(deliveryTotals(rows)).toMatchObject({ delivered: 3, withDue: 2, onTime: 1, late: 1, lateRate: 50, lateDays: 3, avgLateDays: 3, changes: 4, avgChanges: 1.3, firstTimeRate: 33 });
    expect(monthlySeries(rows, monthsBetween("2026-11-01", "2026-12-22"))).toEqual([
      { month: "2026-11", onTime: 1, late: 1, changes: 3 },
      { month: "2026-12", onTime: 1, late: 0, changes: 1 },
    ]);
    expect(groupDeliveries(rows, (item) => item.client, (item) => item.client)).toEqual([{ id: "Clínica", label: "Clínica", delivered: 3, late: 1, lateRate: 50, lateDays: 3, changes: 4 }]);
  });

  it("sem entregas não inventa taxa", () => {
    expect(deliveryTotals([])).toMatchObject({ delivered: 0, lateRate: null, firstTimeRate: null, avgLateDays: 0 });
  });

  it("período padrão: 6 meses até hoje", () => {
    expect(reportPeriod(undefined, undefined, "2026-12-22")).toEqual({ from: "2026-07-01", to: "2026-12-22" });
    expect(reportPeriod("2026-03-10", "2026-03-01", "2026-02-10")).toEqual({ from: "2025-09-01", to: "2026-02-10" });
    expect(reportPeriod("2026-01-01", "2026-01-31", "2026-12-22")).toEqual({ from: "2026-01-01", to: "2026-01-31" });
  });
});

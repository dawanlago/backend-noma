import { describe, expect, it } from "vitest";
import { toInstant } from "./availability";
import { lastWeeklySlot } from "./cron";

// 2026-12-07 é uma segunda-feira (weekday 1).
describe("lastWeeklySlot", () => {
  it("na rodada diária das 8h do dia escolhido, o horário já passou mesmo com hora marcada para depois", () => {
    const tick = toInstant("2026-12-07", "08:00");
    expect(lastWeeklySlot(tick, 1, 18)).toBe(toInstant("2026-12-07", "08:00"));
  });

  it("hora antes das 8h vale a hora marcada", () => {
    const tick = toInstant("2026-12-07", "08:00");
    expect(lastWeeklySlot(tick, 1, 6)).toBe(toInstant("2026-12-07", "06:00"));
  });

  it("se a rodada do dia falhou, o horário previsto continua sendo o da segunda (envia na próxima rodada)", () => {
    const nextDay = toInstant("2026-12-08", "08:00");
    expect(lastWeeklySlot(nextDay, 1, 9)).toBe(toInstant("2026-12-07", "08:00"));
  });

  it("antes do horário no próprio dia, vale o da semana anterior", () => {
    const early = toInstant("2026-12-07", "07:00");
    expect(lastWeeklySlot(early, 1, 9)).toBe(toInstant("2026-11-30", "08:00"));
  });
});

import { describe, expect, it } from "vitest";
import { lastMonths } from "./dashboard.controller";

describe("lastMonths", () => {
  it("lista os meses até o informado, o próprio mês por último", () => {
    expect(lastMonths("2026-12", 3)).toEqual(["2026-10", "2026-11", "2026-12"]);
  });

  it("atravessa a virada do ano", () => {
    expect(lastMonths("2026-02", 6)).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

import { describe, expect, it } from "vitest";
import { computeEndDate, sanitizeDuration } from "./projectDuration";

describe("computeEndDate", () => {
  it("conta meses de contrato com fim inclusivo", () => {
    expect(computeEndDate("2026-01-15", 12, "meses")).toBe("2027-01-14");
    expect(computeEndDate("2026-03-01", 6, "meses")).toBe("2026-08-31");
    expect(computeEndDate("2026-01-01", 1, "meses")).toBe("2026-01-31");
  });

  it("limita ao último dia do mês de destino", () => {
    expect(computeEndDate("2026-01-31", 1, "meses")).toBe("2026-02-28");
    expect(computeEndDate("2026-01-31", 2, "meses")).toBe("2026-03-30");
    expect(computeEndDate("2024-01-31", 1, "meses")).toBe("2024-02-29");
  });

  it("conta dias e semanas", () => {
    expect(computeEndDate("2026-12-03", 1, "dias")).toBe("2026-12-03");
    expect(computeEndDate("2026-12-03", 30, "dias")).toBe("2027-01-01");
    expect(computeEndDate("2026-12-03", 2, "semanas")).toBe("2026-12-16");
  });

  it("sem início ou duração não calcula", () => {
    expect(computeEndDate("", 12, "meses")).toBe("");
    expect(computeEndDate("2026-01-01", 0, "meses")).toBe("");
    expect(computeEndDate("lixo", 3, "dias")).toBe("");
  });
});

describe("sanitizeDuration", () => {
  it("arredonda e limita por unidade", () => {
    expect(sanitizeDuration("12", "meses")).toBe(12);
    expect(sanitizeDuration(3.6, "dias")).toBe(4);
    expect(sanitizeDuration(-5, "meses")).toBe(0);
    expect(sanitizeDuration(999, "meses")).toBe(120);
    expect(sanitizeDuration("abc", "semanas")).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { salesSeries, weekStart } from "./salesSeries";

// Meio-dia em Brasília (15h UTC) para não depender do fuso da máquina.
const at = (day: string, hour = "15:00") => new Date(`${day}T${hour}:00Z`);

describe("weekStart", () => {
  it("volta para a segunda-feira", () => {
    expect(weekStart("2026-12-03")).toBe("2026-11-30"); // quinta
    expect(weekStart("2026-11-30")).toBe("2026-11-30"); // segunda
    expect(weekStart("2026-12-06")).toBe("2026-11-30"); // domingo
  });
});

describe("salesSeries", () => {
  const today = "2026-12-03"; // quinta-feira
  const won = [
    { wonAt: at("2026-12-03"), value: 1000 },
    { wonAt: at("2026-12-01"), value: 500 },
    { wonAt: at("2026-11-30"), value: 200 }, // segunda desta semana, mês anterior
    { wonAt: at("2026-12-20"), value: 300 },
    { wonAt: at("2026-03-10"), value: 50 },
    { wonAt: at("2025-12-03"), value: 9999 }, // outro ano
    { wonAt: null, value: 7 },
  ];
  const series = salesSeries(won, today);

  it("semana: segunda a domingo, com o dia de hoje marcado", () => {
    expect(series.week.map((b) => b.label)).toEqual(["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"]);
    expect(series.week.map((b) => b.value)).toEqual([200, 500, 0, 1000, 0, 0, 0]);
    expect(series.week.findIndex((b) => b.current)).toBe(3);
  });

  it("mês: blocos de 7 dias até o fim do mês", () => {
    expect(series.month.map((b) => b.label)).toEqual(["1–7", "8–14", "15–21", "22–28", "29–31"]);
    expect(series.month.map((b) => b.value)).toEqual([1500, 0, 300, 0, 0]);
    expect(series.month.map((b) => b.count)).toEqual([2, 0, 1, 0, 0]);
    expect(series.month.findIndex((b) => b.current)).toBe(0);
  });

  it("ano: 12 meses do ano atual, ignora outros anos", () => {
    expect(series.year).toHaveLength(12);
    expect(series.year[2].value).toBe(50);
    expect(series.year[10].value).toBe(200);
    expect(series.year[11].value).toBe(1800);
    expect(series.year.findIndex((b) => b.current)).toBe(11);
  });

  it("usa o dia de Brasília (01h UTC ainda é o dia anterior)", () => {
    const result = salesSeries([{ wonAt: new Date("2026-12-04T01:00:00Z"), value: 10 }], today);
    expect(result.week[3].value).toBe(10);
  });

  it("semana que começa no ano anterior", () => {
    const result = salesSeries([{ wonAt: at("2025-12-29"), value: 40 }], "2026-01-01");
    expect(result.week[0].value).toBe(40);
    expect(result.year[11].value).toBe(0);
  });
});

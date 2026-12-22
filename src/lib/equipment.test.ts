import { describe, expect, it } from "vitest";
import { equipmentSummary, sanitizeEquipment } from "./equipment";

describe("inventário de equipamentos", () => {
  it("exige o nome e aplica os padrões", () => {
    expect(sanitizeEquipment({}).error).toBe("Informe o nome do equipamento.");
    expect(sanitizeEquipment({ name: " FX3 ", unitValue: "21999.9", links: [{ url: "loja.com/x" }, { url: "" }] }).data).toMatchObject({
      name: "FX3",
      quantity: 1,
      unitValue: 21999.9,
      dailyRate: 0,
      status: "available",
      links: [{ label: "", url: "https://loja.com/x" }],
    });
  });

  it("recusa quantidade, valor, situação, data e foto inválidos", () => {
    expect(sanitizeEquipment({ name: "X", quantity: 0 }).error).toBe("Quantidade inválida.");
    expect(sanitizeEquipment({ name: "X", quantity: 1.5 }).error).toBe("Quantidade inválida.");
    expect(sanitizeEquipment({ name: "X", unitValue: -1 }).error).toBe("Valor unitário inválido.");
    expect(sanitizeEquipment({ name: "X", status: "perdido" }).error).toBe("Situação inválida.");
    expect(sanitizeEquipment({ name: "X", returnDate: "2026-02-31" }).error).toBe("Data de devolução inválida.");
    expect(sanitizeEquipment({ name: "X", photo: "javascript:alert(1)" }).error).toBe("Foto inválida.");
  });

  it("ao voltar para disponível, limpa com quem estava", () => {
    expect(sanitizeEquipment({ status: "available" }, true).data).toEqual({ status: "available", holder: "", returnDate: "" });
    expect(sanitizeEquipment({ status: "loaned", holder: "Ana", returnDate: "2026-12-30" }, true).data).toEqual({ status: "loaned", holder: "Ana", returnDate: "2026-12-30" });
  });

  it("soma o patrimônio por unidade e deixa a baixa de fora", () => {
    const summary = equipmentSummary(
      [
        { status: "available", quantity: 2, unitValue: 100.1 },
        { status: "loaned", quantity: 1, unitValue: 50, returnDate: "2026-12-01" },
        { status: "maintenance", quantity: 1, unitValue: 10 },
        { status: "retired", quantity: 5, unitValue: 999 },
      ],
      "2026-12-22",
    );
    expect(summary).toEqual({ patrimony: 260.2, active: 4, models: 3, available: 2, out: 1, maintenance: 1, overdue: 1 });
  });
});

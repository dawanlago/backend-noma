import { describe, expect, it } from "vitest";
import { categoryToActual, suggestFromFinance } from "./finance";

describe("planejamento: puxar do Financeiro", () => {
  it("mapeia as categorias padrão do Financeiro", () => {
    expect(categoryToActual("Impostos")).toBe("taxes");
    expect(categoryToActual("Contabilidade")).toBe("partners");
    expect(categoryToActual("Estrutura")).toBe("structure");
    expect(categoryToActual("Software")).toBe("subscriptions");
    expect(categoryToActual("Marketing")).toBe("mediaExtras");
    expect(categoryToActual("Freelancer")).toBe("variableCost");
    expect(categoryToActual("Outros")).toBeNull();
  });

  it("soma entradas do mês como receita bruta e despesas pagas por linha", () => {
    const result = suggestFromFinance([
      { type: "income", status: "received", category: "Evento", total: 10000 },
      { type: "income", status: "pending", category: "Contrato mensal", total: 5000.1 },
      { type: "expense", status: "paid", category: "Impostos", total: 1584 },
      { type: "expense", status: "planned", category: "Impostos", total: 999 },
      { type: "expense", status: "paid", category: "Outros", total: 50 },
    ]);
    expect(result.fields).toEqual({ gross: 15000.1, taxes: 1584 });
    expect(result.unmapped).toEqual([{ category: "Outros", total: 50 }]);
    expect(result.incomeCount).toBe(2);
    expect(result.expenseCount).toBe(2);
  });
});

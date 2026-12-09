import { describe, expect, it } from "vitest";
import { TASK_LABEL_COLORS, isTaskLabelColor, labelKey, labelName, sanitizeLabelIds } from "./taskLabels";

describe("etiquetas das demandas", () => {
  it("só aceita as cores da paleta", () => {
    expect(TASK_LABEL_COLORS).toContain("sage");
    expect(isTaskLabelColor("sky")).toBe(true);
    expect(isTaskLabelColor("#ff0000")).toBe(false);
    expect(isTaskLabelColor(undefined)).toBe(false);
  });

  it("nome limpo (até 40) e chave sem acento/caixa", () => {
    expect(labelName("  Aguardando   cliente ")).toBe("Aguardando cliente");
    expect(labelName("x".repeat(60))).toHaveLength(40);
    expect(labelName(42)).toBe("");
    expect(labelKey("Aprovação ")).toBe(labelKey("aprovacao"));
  });

  it("ids da demanda: só etiquetas conhecidas, sem repetir, no máximo 10", () => {
    const known = Array.from({ length: 12 }, (_, i) => `id${i}`);
    expect(sanitizeLabelIds(["id1", "id1", "x", 3, "id2"], known)).toEqual(["id1", "id2"]);
    expect(sanitizeLabelIds(known, known)).toHaveLength(10);
    expect(sanitizeLabelIds("id1", known)).toEqual([]);
  });
});

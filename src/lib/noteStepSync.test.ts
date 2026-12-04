import { describe, expect, it } from "vitest";
import { diffSteps, hasStepChanges, normalizeStepText, planStepSync } from "./noteStepSync";

const T1 = "64b7f0c2a1b2c3d4e5f60711";
const T2 = "64b7f0c2a1b2c3d4e5f60712";
const T3 = "64b7f0c2a1b2c3d4e5f60713";
const I1 = "64b7f0c2a1b2c3d4e5f60721";
const I2 = "64b7f0c2a1b2c3d4e5f60722";

const item = (_id: string | undefined, text: string, done: boolean, taskId?: string) => ({ _id, text, done, taskId });
const base = { beforeTaskIds: [T1, T2], afterTaskIds: [T1, T2], wasEnabled: true, enabled: true };

describe("texto da etapa", () => {
  it("ignora maiúsculas, acentos e espaços", () => {
    expect(normalizeStepText("  Tratamento   de ÁUDIO ")).toBe("tratamento de audio");
    expect(normalizeStepText("Legagem")).toBe(normalizeStepText("legagem"));
    expect(normalizeStepText(undefined)).toBe("");
  });
});

describe("planStepSync", () => {
  it("marcar um item vale para todas as demandas mencionadas", () => {
    const plan = planStepSync({
      ...base,
      before: [item(I1, "Legagem", false), item(I2, "Decupagem", false)],
      after: [item(I1, "Legagem", true), item(I2, "Decupagem", false)],
    });
    expect([...plan.keys()]).toEqual([T1, T2]);
    expect(plan.get(T1)).toEqual([{ text: "Legagem", done: true, force: true }]);
  });

  it("desmarcar também desmarca", () => {
    const plan = planStepSync({ ...base, before: [item(I1, "Cor", true)], after: [item(I1, "Cor", false)] });
    expect(plan.get(T2)).toEqual([{ text: "Cor", done: false, force: true }]);
  });

  it("sem mudança no checklist, nada a fazer", () => {
    const list = [item(I1, "Cor", true)];
    expect(planStepSync({ ...base, before: list, after: list }).size).toBe(0);
  });

  it("demanda recém-mencionada recebe o checklist inteiro (marcados forçam, os outros só criam)", () => {
    const list = [item(I1, "Legagem", true), item(I2, "Montagem", false)];
    const plan = planStepSync({ ...base, afterTaskIds: [T1, T2, T3], before: list, after: list });
    expect([...plan.keys()]).toEqual([T3]);
    expect(plan.get(T3)).toEqual([
      { text: "Legagem", done: true, force: true },
      { text: "Montagem", done: false, force: false },
    ]);
  });

  it("religar o interruptor aplica o checklist inteiro", () => {
    const list = [item(I1, "Legagem", true)];
    const plan = planStepSync({ ...base, wasEnabled: false, before: list, after: list });
    expect(plan.get(T1)).toEqual([{ text: "Legagem", done: true, force: true }]);
    expect(plan.get(T2)).toEqual([{ text: "Legagem", done: true, force: true }]);
  });

  it("interruptor desligado: nada", () => {
    expect(planStepSync({ ...base, enabled: false, before: [], after: [item(I1, "Cor", true)] }).size).toBe(0);
  });

  it("itens ligados a uma demanda específica ficam de fora; textos repetidos contam uma vez", () => {
    const plan = planStepSync({
      ...base,
      afterTaskIds: [T3],
      beforeTaskIds: [],
      before: [],
      after: [item(I1, "Cor", true, T1), item(I2, "Lettering", true), item(undefined, "lettering", false)],
    });
    expect(plan.get(T3)).toEqual([{ text: "Lettering", done: true, force: true }]);
  });

  it("item novo (sem _id) entra nas demandas já mencionadas", () => {
    const plan = planStepSync({ ...base, before: [item(I1, "Cor", false)], after: [item(I1, "Cor", false), item(undefined, "Legenda", false)] });
    expect(plan.get(T1)).toEqual([{ text: "Legenda", done: false, force: false }]);
  });
});

describe("diffSteps", () => {
  it("marca a etapa de mesmo texto e cria a que falta", () => {
    const diff = diffSteps(
      [
        { text: "legagem", done: false },
        { text: "Cor", done: true },
      ],
      [
        { text: "Legagem", done: true, force: true },
        { text: "Decupagem", done: true, force: true },
        { text: "Cor", done: false, force: false },
      ],
    );
    expect(diff.updates).toEqual([{ index: 0, done: true }]);
    expect(diff.creates).toEqual([{ text: "Decupagem", done: true }]);
  });

  it("demanda sem etapas: o checklist vira as etapas", () => {
    const diff = diffSteps([], [
      { text: "Legagem", done: true, force: true },
      { text: "Montagem", done: false, force: false },
    ]);
    expect(diff.creates).toEqual([
      { text: "Legagem", done: true },
      { text: "Montagem", done: false },
    ]);
  });

  it("estado já igual: sem mudança", () => {
    const diff = diffSteps([{ text: "Cor", done: true }], [{ text: "cor", done: true, force: true }]);
    expect(hasStepChanges(diff)).toBe(false);
  });

  it("respeita o limite de etapas", () => {
    const diff = diffSteps([{ text: "A", done: false }], [
      { text: "B", done: true, force: true },
      { text: "C", done: true, force: true },
    ], 2);
    expect(diff.creates).toEqual([{ text: "B", done: true }]);
  });
});

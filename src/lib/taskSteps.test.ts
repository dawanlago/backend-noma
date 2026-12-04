import { describe, expect, it } from "vitest";
import { MAX_STEPS, applyDemandFields, applyStepChange, pickDemandFields, sanitizeSteps, stepText, stepsProgress } from "./taskFields";

const ID = "64b7f0c2a1b2c3d4e5f60718";
const now = new Date("2026-12-04T10:00:00Z");

describe("etapas da demanda", () => {
  it("texto obrigatório e limitado", () => {
    expect(stepText("  Roteiro  ")).toBe("Roteiro");
    expect(stepText(42)).toBe("");
    expect(stepText("x".repeat(400))).toHaveLength(300);
  });

  it("lista enviada inteira: aceita textos, ignora vazios e limita a quantidade", () => {
    const steps = sanitizeSteps(["Roteiro", { text: " Gravação ", done: true }, { text: "  " }, null], [], now);
    expect(steps).toEqual([
      { text: "Roteiro", done: false },
      { text: "Gravação", done: true, doneAt: now },
    ]);
    expect(sanitizeSteps(Array.from({ length: MAX_STEPS + 5 }, (_, i) => `e${i}`))).toHaveLength(MAX_STEPS);
    expect(sanitizeSteps("x")).toEqual([]);
  });

  it("mantém id e quem concluiu das etapas existentes", () => {
    const before = new Date("2026-11-01T00:00:00Z");
    const steps = sanitizeSteps([{ _id: ID, text: "Edição", done: true }], [{ _id: ID, done: true, doneAt: before, doneBy: "u1", doneByName: "Ana" }], now);
    expect(steps[0]).toEqual({ _id: ID, text: "Edição", done: true, doneAt: before, doneBy: "u1", doneByName: "Ana" });
    expect(sanitizeSteps([{ _id: "invalido", text: "a" }])[0]._id).toBeUndefined();
  });

  it("pickDemandFields só inclui etapas quando enviadas como lista", () => {
    expect(pickDemandFields({ title: "x" }).steps).toBeUndefined();
    expect(pickDemandFields({ steps: ["a"] }).steps).toEqual([{ text: "a", done: false }]);
    let set: Record<string, unknown> = {};
    applyDemandFields({ set: (values) => (set = values), steps: [{ _id: ID, done: true, doneBy: "u1", doneByName: "Ana", doneAt: now }] }, { steps: [{ _id: ID, text: "a", done: true }] });
    expect(set.steps).toEqual([{ _id: ID, text: "a", done: true, doneAt: now, doneBy: "u1", doneByName: "Ana" }]);
  });

  it("marcar grava quando e quem; desmarcar limpa", () => {
    const step: { text: string; done: boolean; doneAt?: Date; doneBy?: unknown; doneByName?: string } = { text: "Roteiro", done: false };
    expect(applyStepChange(step, { done: true }, { _id: "u1", name: "Ana" }, now)).toBe("");
    expect(step).toEqual({ text: "Roteiro", done: true, doneAt: now, doneBy: "u1", doneByName: "Ana" });
    // Marcar de novo não troca quem concluiu.
    applyStepChange(step, { done: true }, { _id: "u2", name: "Bia" }, new Date());
    expect(step.doneBy).toBe("u1");
    applyStepChange(step, { done: false }, { _id: "u2" }, now);
    expect(step).toEqual({ text: "Roteiro", done: false, doneAt: undefined, doneBy: undefined, doneByName: "" });
  });

  it("renomear valida o texto e o tipo de done", () => {
    const step = { text: "a", done: false };
    expect(applyStepChange(step, { text: "  " }, { _id: "u1" })).toBe("Escreva a etapa.");
    expect(applyStepChange(step, { done: "sim" }, { _id: "u1" })).toBe("Valor inválido para concluída.");
    expect(applyStepChange(step, { text: " Nova " }, { _id: "u1" })).toBe("");
    expect(step.text).toBe("Nova");
  });

  it("progresso N de M", () => {
    expect(stepsProgress(undefined)).toEqual({ done: 0, total: 0 });
    expect(stepsProgress([{ done: true }, { done: false }, {}])).toEqual({ done: 1, total: 3 });
  });
});

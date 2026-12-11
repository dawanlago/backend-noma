import { describe, expect, it } from "vitest";
import { MAX_STEPS, applyDemandFields, applyStepChange, pickDemandFields, reorderSteps, sanitizeSteps, stepDueDate, stepText, stepsProgress } from "./taskFields";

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

describe("etapas: ordem, responsável e prazo", () => {
  const A = "64b7f0c2a1b2c3d4e5f60711";
  const B = "64b7f0c2a1b2c3d4e5f60712";
  const C = "64b7f0c2a1b2c3d4e5f60713";
  const steps = [{ _id: A, text: "a" }, { _id: B, text: "b" }, { _id: C, text: "c" }];

  it("reordena pelos ids; desconhecidos ignorados e faltantes no fim", () => {
    expect(reorderSteps(steps, [C, A, B]).map((step) => step.text)).toEqual(["c", "a", "b"]);
    expect(reorderSteps(steps, [B, "x", B]).map((step) => step.text)).toEqual(["b", "a", "c"]);
    expect(reorderSteps(steps, "x")).toBeNull();
  });

  it("prazo da etapa: data válida, vazio limpa, inválido recusa", () => {
    expect(stepDueDate("2026-12-20")).toBe("2026-12-20");
    expect(stepDueDate("2026-12-20T10:00")).toBe("2026-12-20");
    expect(stepDueDate("")).toBe("");
    expect(stepDueDate(null)).toBe("");
    expect(stepDueDate("20/12/2026")).toBeUndefined();
    expect(stepDueDate(5)).toBeUndefined();
    const step = { text: "x", done: false, dueDate: "" };
    expect(applyStepChange(step, { dueDate: "2026-12-20" }, { _id: "u1" })).toBe("");
    expect(step.dueDate).toBe("2026-12-20");
    expect(applyStepChange(step, { dueDate: "amanhã" }, { _id: "u1" })).toBe("Prazo da etapa inválido.");
  });

  it("lista inteira mantém responsável e prazo das etapas", () => {
    const out = sanitizeSteps([{ _id: A, text: "a", assigneeId: B, dueDate: "2026-12-20" }, { _id: C, text: "c" }], [{ _id: C, assigneeId: A, dueDate: "2026-12-01" }], now);
    expect(out[0]).toMatchObject({ assigneeId: B, dueDate: "2026-12-20" });
    expect(out[1]).toMatchObject({ assigneeId: A, dueDate: "2026-12-01" });
  });
});

describe("links fixos da demanda", () => {
  it("campos extras antigos viram links fixos (sem sobrescrever) e saem da lista", async () => {
    const { liftLegacyLinks, withDemandLinks } = await import("./taskFields");
    const lifted = liftLegacyLinks({ finalUrl: "https://ja-tinha" }, [
      { label: "Link do briefing", value: "https://brief" },
      { label: "Link dos vídeos", value: "https://videos" },
      { label: "Link da entrega final", value: "https://outro" },
      { label: "Trilha", value: "Lo-fi" },
    ]);
    expect(lifted.links).toEqual({ videosUrl: "https://videos", scriptUrl: "", briefingUrl: "https://brief", finalUrl: "https://ja-tinha" });
    expect(lifted.customFields).toEqual([
      { label: "Link da entrega final", value: "https://outro" },
      { label: "Trilha", value: "Lo-fi" },
    ]);
    expect(withDemandLinks({ customFields: [{ label: "Trilha", value: "x" }] })).toEqual({ customFields: [{ label: "Trilha", value: "x" }] });
  });

  it("novos campos: data da ilha de edição, dificuldade 0–5 e links", () => {
    expect(pickDemandFields({ editStartDate: "2026-12-01", difficulty: 9, videosUrl: "javascript:alert(1)", scriptUrl: "https://roteiro" })).toEqual({
      editStartDate: "2026-12-01",
      difficulty: 5,
      videosUrl: "",
      scriptUrl: "https://roteiro",
    });
    expect(pickDemandFields({ editStartDate: "ontem", difficulty: -2 })).toEqual({ editStartDate: "", difficulty: 0 });
  });

  it("salvar os campos extras leva os links antigos para os fixos", () => {
    const values: Record<string, unknown> = {};
    applyDemandFields({ set: (next) => Object.assign(values, next), customFields: [] }, { customFields: [{ label: "Link do briefing", value: "https://b" }, { label: "Trilha", value: "x" }] });
    expect(values).toMatchObject({ briefingUrl: "https://b", customFields: [{ label: "Trilha", value: "x" }] });
  });
});

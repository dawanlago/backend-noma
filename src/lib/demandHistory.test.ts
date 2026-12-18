import { describe, expect, it } from "vitest";
import { phaseAfterDoneChange } from "./demandFlow";
import { applyDemandTransitions } from "./demandHistory";

const phases = [
  { _id: "p1", name: "Caixa de entrada" },
  { _id: "p2", name: "Edição" },
  { _id: "p3", name: "Aprovação interna" },
  { _id: "p4", name: "Finalizado" },
];
const actor = { _id: "u1", name: "Ana" };

describe("phaseAfterDoneChange", () => {
  it("concluir fora de etapa final vai para a etapa final (quando só há uma)", () => {
    expect(phaseAfterDoneChange(phases, "p2", true)?._id).toBe("p4");
    expect(phaseAfterDoneChange(phases, undefined, true)?._id).toBe("p4");
  });
  it("concluir já numa etapa final não move", () => {
    expect(phaseAfterDoneChange(phases, "p4", true)).toBeUndefined();
  });
  it("reabrir numa etapa final volta para a anterior não final", () => {
    expect(phaseAfterDoneChange(phases, "p4", false)?._id).toBe("p3");
  });
  it("reabrir fora de etapa final não move", () => {
    expect(phaseAfterDoneChange(phases, "p2", false)).toBeUndefined();
  });
  it("com duas etapas finais e sem destino escolhido, o cartão não vai para nenhuma", () => {
    const two = [...phases, { _id: "p5", name: "Publicado" }];
    expect(phaseAfterDoneChange(two, "p2", true)).toBeUndefined();
    expect(phaseAfterDoneChange(two, "p2", true, "p5")?._id).toBe("p5");
  });
  it("vale o destino escolhido no quadro, mesmo que não seja etapa final", () => {
    expect(phaseAfterDoneChange(phases, "p2", true, "p3")?._id).toBe("p3");
    expect(phaseAfterDoneChange(phases, "p2", true, "stay")).toBeUndefined();
    // Etapa apagada: volta à regra padrão.
    expect(phaseAfterDoneChange(phases, "p2", true, "sumiu")?._id).toBe("p4");
  });
  it("projeto sem etapa final não move", () => {
    const open = [
      { _id: "a", name: "Gravação" },
      { _id: "b", name: "Entrega" },
    ];
    expect(phaseAfterDoneChange(open, "a", true)).toBeUndefined();
    expect(phaseAfterDoneChange([], "a", true)).toBeUndefined();
  });
});

describe("applyDemandTransitions com syncPhase (Atividades)", () => {
  it("concluir pelas Atividades move o cartão para Finalizado e registra", () => {
    const task = { done: true, phaseId: "p2" as unknown, history: [] as unknown[] };
    const entries = applyDemandTransitions(task, phases, { done: false, phaseId: "p2" }, actor, new Date(), { syncPhase: true });
    expect(task.phaseId).toBe("p4");
    expect(entries.map((entry) => entry.text)).toEqual(["movida para Finalizado", "concluída"]);
    expect(task.history).toHaveLength(2);
  });

  it("reabrir pelas Atividades tira o cartão da etapa final", () => {
    const task = { done: false, phaseId: "p4" as unknown, history: [] as unknown[] };
    const entries = applyDemandTransitions(task, phases, { done: true, phaseId: "p4" }, actor, new Date(), { syncPhase: true });
    expect(task.phaseId).toBe("p3");
    expect(entries.map((entry) => entry.kind)).toEqual(["phase", "reopened"]);
  });

  it("mudar a etapa para a final continua concluindo (sem mover de novo)", () => {
    const task = { done: false, phaseId: "p4" as unknown };
    applyDemandTransitions(task, phases, { done: false, phaseId: "p2" }, actor, new Date(), { syncPhase: true });
    expect(task.done).toBe(true);
    expect(task.phaseId).toBe("p4");
  });

  it("concluir escolhendo uma etapa comum mantém concluída", () => {
    const task = { done: true, phaseId: "p3" as unknown };
    applyDemandTransitions(task, phases, { done: false, phaseId: "p2" }, actor, new Date(), { syncPhase: true, explicitDone: true });
    expect(task).toMatchObject({ done: true, phaseId: "p3" });
  });

  it("sem syncPhase (quadro do projeto) a etapa não muda ao concluir", () => {
    const task = { done: true, phaseId: "p2" as unknown };
    applyDemandTransitions(task, phases, { done: false, phaseId: "p2" }, actor);
    expect(task.phaseId).toBe("p2");
  });
});

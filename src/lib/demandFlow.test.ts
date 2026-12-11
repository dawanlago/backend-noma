import { describe, expect, it } from "vitest";
import {
  canRequestChange,
  changeRequestExcludedPhaseIds,
  defaultChangeTarget,
  doneAfterPhaseChange,
  isFinalPhaseName,
  isInboxPhaseName,
  planChangeRequest,
} from "./demandFlow";
import { applyDemandTransitions } from "./demandHistory";

const phases = [
  { _id: "p1", name: "Caixa de entrada" },
  { _id: "p2", name: "Edição" },
  { _id: "p3", name: "Aprovação interna" },
  { _id: "p4", name: "Finalizado" },
];

describe("etapas finais e caixa de entrada", () => {
  it("reconhece nomes de etapa final sem acento/caixa", () => {
    for (const name of ["Finalizado", "finalizados", "Concluído", "Entregue", "Publicado", "3. Finalizado"]) expect(isFinalPhaseName(name)).toBe(true);
    for (const name of ["Entrega", "Aprovação interna", "Edição", "Pré-finalização"]) expect(isFinalPhaseName(name)).toBe(false);
    expect(isInboxPhaseName("Caixa de Entrada")).toBe(true);
    expect(isInboxPhaseName("Edição")).toBe(false);
  });

  it("mover para etapa final conclui; sair dela reabre; outras mudanças não mexem", () => {
    expect(doneAfterPhaseChange(phases, "p3", "p4", false)).toBe(true);
    expect(doneAfterPhaseChange(phases, "p4", "p2", true)).toBe(false);
    expect(doneAfterPhaseChange(phases, "p2", "p3", true)).toBeUndefined();
    expect(doneAfterPhaseChange(phases, "p4", "p4", true)).toBeUndefined();
    expect(doneAfterPhaseChange(phases, "p2", "p4", true)).toBeUndefined();
  });

  it("registra concluída/reaberta/movida e fecha o pedido de alteração ao concluir", () => {
    const task = { done: false, phaseId: "p4", changeRequestOpen: true, history: [] as unknown[] };
    const entries = applyDemandTransitions(task, phases, { done: false, phaseId: "p3" }, { _id: "u1", name: "Ana" }, new Date("2026-12-10T10:00:00Z"));
    expect(task.done).toBe(true);
    expect(task.changeRequestOpen).toBe(false);
    expect(entries.map((entry) => [entry.kind, entry.text])).toEqual([
      ["phase", "movida para Finalizado"],
      ["done", "concluída"],
    ]);
    expect(task.history).toHaveLength(2);

    const reopened = { done: false, phaseId: "p4", history: [] as unknown[] };
    expect(applyDemandTransitions(reopened, phases, { done: true, phaseId: "p4" }, { name: "Ana" }).map((entry) => entry.kind)).toEqual(["reopened"]);
  });
});

describe("pedido de alteração", () => {
  it("não aparece na caixa de entrada nem até a edição", () => {
    expect(changeRequestExcludedPhaseIds(phases)).toEqual(["p1", "p2"]);
    expect(canRequestChange(phases, "p1")).toBe(false);
    expect(canRequestChange(phases, "p2")).toBe(false);
    expect(canRequestChange(phases, "p3")).toBe(true);
    expect(canRequestChange(phases, "p4")).toBe(true);
    expect(canRequestChange(phases, undefined)).toBe(false);
    // Sem etapa de edição: só a caixa de entrada fica de fora.
    expect(changeRequestExcludedPhaseIds([{ _id: "a", name: "Caixa de entrada" }, { _id: "b", name: "Gravação" }])).toEqual(["a"]);
  });

  it("volta para a Edição por padrão, soma etiqueta e rodada, reabre e guarda o comentário", () => {
    expect(defaultChangeTarget(phases)?._id).toBe("p2");
    const plan = planChangeRequest({ phaseId: "p4", labelIds: ["l1"], adjustmentRounds: 1, done: true }, phases, { text: "Trocar a trilha", changeLabelId: "alt" });
    expect(plan).toEqual({
      phaseId: "p2",
      phaseName: "Edição",
      labelIds: ["l1", "alt"],
      adjustmentRounds: 2,
      reopen: true,
      comment: "Pedido de alteração (rodada 2): Trocar a trilha",
    });
  });

  it("respeita a etapa escolhida e não repete a etiqueta", () => {
    const plan = planChangeRequest({ phaseId: "p3", labelIds: ["alt"], adjustmentRounds: 0, done: false }, phases, { text: "Cor", targetPhaseId: "p3", changeLabelId: "alt" });
    expect(plan).toMatchObject({ phaseId: "p3", labelIds: ["alt"], adjustmentRounds: 1, reopen: false });
  });

  it("valida texto e etapa", () => {
    expect(planChangeRequest({ phaseId: "p3" }, phases, { text: "", changeLabelId: "alt" })).toEqual({ error: expect.stringMatching(/Escreva/) });
    expect(planChangeRequest({ phaseId: "p1" }, phases, { text: "x", changeLabelId: "alt" })).toEqual({ error: expect.stringMatching(/não pode/) });
  });
});

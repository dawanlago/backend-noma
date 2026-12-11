import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BOARD_STAGES,
  buildTemplateTasks,
  deliveryMonth,
  moveUpdate,
  orderedIds,
  overviewColumn,
  projectToTemplatePhases,
  recurrenceToProject,
  resolveStageId,
  sanitizeStages,
  sanitizeTemplatePhases,
  statusAfterMove,
  sanitizeComplexity,
  templateSummary,
  weekWindow,
  type BoardStage,
} from "./projectBoard";

const stages: BoardStage[] = DEFAULT_BOARD_STAGES.map((stage) => ({ ...stage, _id: new Types.ObjectId() }));
const [briefing, edicao, , , entregue] = stages;

describe("quadro de projetos: etapas", () => {
  it("padrão: Briefing → Entregue, só a última é de entrega", () => {
    expect(DEFAULT_BOARD_STAGES.map((stage) => stage.name)).toEqual(["Briefing", "Edição", "Aprovação interna", "Ajustes", "Entregue"]);
    expect(DEFAULT_BOARD_STAGES.filter((stage) => stage.done)).toHaveLength(1);
  });

  it("projeto sem etapa: primeira etapa; concluído: etapa de entrega", () => {
    expect(resolveStageId({ status: "planejamento" }, stages)).toBe(String(briefing._id));
    expect(resolveStageId({ status: "concluido" }, stages)).toBe(String(entregue._id));
  });

  it("etapa removida do quadro cai na posição padrão", () => {
    expect(resolveStageId({ status: "em_andamento", boardStageId: new Types.ObjectId() }, stages)).toBe(String(briefing._id));
    expect(resolveStageId({ status: "em_andamento", boardStageId: edicao._id }, stages)).toBe(String(edicao._id));
  });

  it("mover para a entrega conclui; sair dela reabre", () => {
    expect(statusAfterMove("em_andamento", entregue, stages)).toBe("concluido");
    expect(statusAfterMove("concluido", edicao, stages)).toBe("em_andamento");
  });

  it("planejamento que sai da primeira etapa entra em andamento; pausado continua pausado", () => {
    expect(statusAfterMove("planejamento", edicao, stages)).toBe("em_andamento");
    expect(statusAfterMove("planejamento", briefing, stages)).toBe("planejamento");
    expect(statusAfterMove("pausado", edicao, stages)).toBe("pausado");
  });

  it("sanitizeStages mantém ids conhecidos, descarta vazios e exige ao menos uma", () => {
    const result = sanitizeStages([{ _id: String(edicao._id), name: " Edição " }, { name: "" }, { _id: "x", name: "Nova", done: true }], stages)!;
    expect(result).toHaveLength(2);
    expect(String(result[0]._id)).toBe(String(edicao._id));
    expect(result[0].name).toBe("Edição");
    expect(result[1].done).toBe(true);
    expect(sanitizeStages([{ name: " " }], stages)).toBeNull();
    expect(sanitizeStages("nada")).toBeNull();
  });
});

describe("modelos de cartão: instanciação", () => {
  it("recorrência vira tipo e duração do projeto", () => {
    expect(recurrenceToProject("none")).toEqual({ kind: "unico", durationValue: 0, durationUnit: "dias" });
    expect(recurrenceToProject("mensal")).toEqual({ kind: "recorrente", durationValue: 1, durationUnit: "meses" });
    expect(recurrenceToProject("trimestral").durationValue).toBe(3);
    expect(recurrenceToProject("semestral").durationValue).toBe(6);
    expect(recurrenceToProject("anual").durationValue).toBe(12);
  });

  it("demandas do modelo viram atividades na etapa certa, com prazo = início + offset", () => {
    const phases = sanitizeTemplatePhases([
      { name: "Pré-produção", weight: 20, demands: [{ title: "Roteiro", offsetDays: 2 }] },
      { name: "Edição", weight: 80, demands: [{ title: "Reels 1", type: "Reels" }, { title: "Reels 2", offsetDays: 30 }, { title: " " }] },
    ]);
    const projectPhases = [{ _id: new Types.ObjectId() }, { _id: new Types.ObjectId() }];
    const tasks = buildTemplateTasks(phases, projectPhases, "2026-01-30");
    expect(tasks).toEqual([
      { title: "Roteiro", type: "", phaseId: String(projectPhases[0]._id), dueDate: "2026-02-01", notes: "", steps: [] },
      { title: "Reels 1", type: "Reels", phaseId: String(projectPhases[1]._id), dueDate: "", notes: "", steps: [] },
      { title: "Reels 2", type: "", phaseId: String(projectPhases[1]._id), dueDate: "2026-03-01", notes: "", steps: [] },
    ]);
  });

  it("sem início: demandas sem prazo", () => {
    const phases = sanitizeTemplatePhases([{ name: "A", weight: 1, demands: [{ title: "x", offsetDays: 3 }] }]);
    expect(buildTemplateTasks(phases, [{ _id: "p" }], "")[0].dueDate).toBe("");
  });

  it("sanitiza etapas: nomes vazios, pesos e offsets fora da faixa", () => {
    const phases = sanitizeTemplatePhases([{ name: "", weight: 1 }, { name: "B", weight: 5000, demands: [{ title: "t", offsetDays: -4 }] }, "lixo"]);
    expect(phases).toEqual([{ name: "B", weight: 1000, demands: [{ title: "t", type: "", offsetDays: 0, notes: "", steps: [] }] }]);
  });

  it("demanda do modelo leva descrição e etapas (sem 'feito') para a demanda criada", () => {
    const phases = sanitizeTemplatePhases([
      { name: "A", weight: 1, demands: [{ title: "Reels", notes: " Gancho ", steps: ["Roteiro", { text: "Gravação", done: true }, "", 3] }] },
    ]);
    expect(phases[0].demands[0]).toEqual({ title: "Reels", type: "", offsetDays: null, notes: "Gancho", steps: ["Roteiro", "Gravação"] });
    expect(buildTemplateTasks(phases, [{ _id: "p" }], "")[0].steps).toEqual([
      { text: "Roteiro", done: false },
      { text: "Gravação", done: false },
    ]);
  });

  it("cartão existente vira modelo: etapas, demandas, prazo relativo ao início e demandas sem etapa no fim", () => {
    const p1 = new Types.ObjectId();
    const p2 = new Types.ObjectId();
    const phases = projectToTemplatePhases(
      [
        { _id: p1, name: "Edição", weight: 50 },
        { _id: p2, name: "Aprovação", weight: 1 },
      ],
      [
        { title: "Reels 1", type: "Reels", notes: "Gancho", dueDate: "2026-12-10", phaseId: p1, steps: [{ text: "Roteiro" }, { text: "Gravação" }] },
        { title: "Antes do início", dueDate: "2026-11-01", phaseId: p2 },
        { title: "Solta", phaseId: new Types.ObjectId() },
      ],
      "2026-12-01",
    );
    expect(phases).toEqual([
      { name: "Edição", weight: 50, demands: [{ title: "Reels 1", type: "Reels", offsetDays: 9, notes: "Gancho", steps: ["Roteiro", "Gravação"] }] },
      { name: "Aprovação", weight: 1, demands: [{ title: "Antes do início", type: "", offsetDays: null, notes: "", steps: [] }] },
      { name: "Demandas", weight: 1, demands: [{ title: "Solta", type: "", offsetDays: null, notes: "", steps: [] }] },
    ]);
    expect(projectToTemplatePhases([{ _id: p1, name: "Só", weight: 1 }], [], "")).toEqual([{ name: "Só", weight: 1, demands: [] }]);
  });

  it("resumo automático", () => {
    expect(templateSummary([], "none")).toBe("Sem etapas nem demandas · sem recorrência");
    expect(templateSummary(sanitizeTemplatePhases([{ name: "A", weight: 1, demands: [{ title: "x" }, { title: "y" }] }]), "mensal")).toBe(
      "1 etapa · 2 demandas · mensal",
    );
  });
});

describe("quadro de projetos: cartões", () => {
  it("complexidade de 0 a 5 estrelas", () => {
    expect(sanitizeComplexity(3)).toBe(3);
    expect(sanitizeComplexity("4.6")).toBe(5);
    expect(sanitizeComplexity(9)).toBe(5);
    expect(sanitizeComplexity(-2)).toBe(0);
    expect(sanitizeComplexity("x")).toBe(0);
  });

  it("mover para a entrega: concluído com data de entrega (atômico, sem save)", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const update = moveUpdate({ status: "em_andamento", boardStageId: edicao._id }, entregue, stages, now);
    expect(update.$set).toMatchObject({ boardStageId: entregue._id, status: "concluido", deliveredAt: now, completedAt: now });
    expect("$unset" in update).toBe(false);
  });

  it("já entregue: mantém a data de entrega original", () => {
    const old = new Date("2026-11-02T12:00:00Z");
    const update = moveUpdate({ status: "concluido", boardStageId: entregue._id, deliveredAt: old, completedAt: old }, entregue, stages);
    expect(update.$set.deliveredAt).toBe(old);
  });

  it("sair da entrega: volta para em andamento e limpa entrega e arquivamento", () => {
    const update = moveUpdate({ status: "concluido", boardStageId: entregue._id, deliveredAt: new Date() }, edicao, stages);
    expect(update.$set.status).toBe("em_andamento");
    expect((update as { $unset: Record<string, 1> }).$unset).toEqual({ deliveredAt: 1, archivedAt: 1, completedAt: 1 });
  });

  it("ordem manual: ids válidos sem repetição", () => {
    const a = String(new Types.ObjectId());
    const b = String(new Types.ObjectId());
    expect(orderedIds([a, "x", b, a, 3])).toEqual([a, b]);
    expect(orderedIds("nope")).toEqual([]);
  });

  it("mês de entrega no fuso de São Paulo", () => {
    expect(deliveryMonth("2026-12-01T02:00:00Z")).toBe("2026-11");
    expect(deliveryMonth("2026-12-15T12:00:00Z")).toBe("2026-12");
    expect(deliveryMonth(undefined)).toBe("");
  });

  it("visão geral: coluna de cada demanda", () => {
    expect(overviewColumn({ done: true, inChange: true }, "2026-12-13")).toBe("entregues");
    expect(overviewColumn({ inChange: true, dueDate: "2026-12-01" }, "2026-12-13")).toBe("alteracao");
    expect(overviewColumn({ dueDate: "2026-12-01" }, "2026-12-13")).toBe("prazo");
    expect(overviewColumn({ dueDate: "2026-12-13" }, "2026-12-13")).toBe("prazo");
    expect(overviewColumn({ dueDate: "2026-12-20" }, "2026-12-13")).toBe("andamento");
    expect(overviewColumn({}, "2026-12-13")).toBe("andamento");
  });

  it("semana termina no domingo", () => {
    expect(weekWindow(new Date("2026-12-10T15:00:00Z"))).toEqual({ today: "2026-12-10", weekEnd: "2026-12-13" });
    expect(weekWindow(new Date("2026-12-13T15:00:00Z"))).toEqual({ today: "2026-12-13", weekEnd: "2026-12-13" });
  });
});

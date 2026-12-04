import { describe, expect, it } from "vitest";
import { clampPercent, countTasks, progressFromCounts, projectProgress } from "./projectProgress";

const phase = (id: string, weight = 1, manualProgress = 0) => ({ _id: id, weight, manualProgress });
const tasks = (phaseId: string | undefined, done: number, pending: number) => [
  ...Array.from({ length: done }, () => ({ phaseId, done: true })),
  ...Array.from({ length: pending }, () => ({ phaseId, done: false })),
];

describe("projetos: progresso micro (etapa)", () => {
  it("tarefas concluídas ÷ tarefas da etapa", () => {
    const result = projectProgress([phase("a")], tasks("a", 1, 3));
    expect(result.phases[0]).toEqual({ phaseId: "a", total: 4, done: 1, percent: 25, manual: false });
  });

  it("etapa sem tarefas usa o % manual", () => {
    const result = projectProgress([phase("a", 1, 40)], []);
    expect(result.phases[0]).toMatchObject({ total: 0, percent: 40, manual: true });
  });

  it("ignora o % manual quando a etapa tem tarefas", () => {
    const result = projectProgress([phase("a", 1, 90)], tasks("a", 0, 2));
    expect(result.phases[0]).toMatchObject({ percent: 0, manual: false });
  });

  it("% manual fora da faixa fica entre 0 e 100", () => {
    expect(projectProgress([phase("a", 1, 150)], []).phases[0].percent).toBe(100);
    expect(projectProgress([phase("a", 1, -10)], []).phases[0].percent).toBe(0);
    expect(clampPercent("abc")).toBe(0);
  });

  it("arredonda para inteiro", () => {
    expect(projectProgress([phase("a")], tasks("a", 1, 2)).phases[0].percent).toBe(33);
    expect(projectProgress([phase("a")], tasks("a", 2, 1)).phases[0].percent).toBe(67);
  });
});

describe("projetos: progresso macro (projeto)", () => {
  it("média ponderada pelos pesos das etapas", () => {
    // Pré 100% (peso 20), Gravação 50% (peso 30), Edição 0% (peso 50) → (2000 + 1500) / 100 = 35.
    const phases = [phase("pre", 20), phase("grav", 30), phase("edit", 50)];
    const all = [...tasks("pre", 2, 0), ...tasks("grav", 1, 1), ...tasks("edit", 0, 3)];
    const result = projectProgress(phases, all);
    expect(result.percent).toBe(35);
    expect(result.tasksTotal).toBe(7);
    expect(result.tasksDone).toBe(3);
  });

  it("mistura etapas com tarefas e etapas manuais", () => {
    // 50% (peso 1) + manual 100% (peso 1) → 75%.
    const result = projectProgress([phase("a", 1), phase("b", 1, 100)], tasks("a", 1, 1));
    expect(result.percent).toBe(75);
  });

  it("peso 0 tira a etapa da conta", () => {
    const result = projectProgress([phase("a", 1), phase("b", 0, 0)], tasks("a", 1, 0));
    expect(result.percent).toBe(100);
  });

  it("todas com peso 0: etapas valem igual", () => {
    const result = projectProgress([phase("a", 0), phase("b", 0)], tasks("a", 1, 0));
    expect(result.percent).toBe(50);
  });

  it("com etapas, tarefas sem etapa não entram na conta", () => {
    const result = projectProgress([phase("a", 1)], [...tasks("a", 1, 1), ...tasks(undefined, 0, 5), ...tasks("removida", 0, 2)]);
    expect(result.percent).toBe(50);
    expect(result.tasksTotal).toBe(2);
  });

  it("sem etapas usa todas as tarefas", () => {
    expect(projectProgress([], tasks(undefined, 3, 1)).percent).toBe(75);
    expect(projectProgress([], []).percent).toBe(0);
  });

  it("projeto concluído vale 100%", () => {
    expect(projectProgress([phase("a")], tasks("a", 0, 4), { completed: true }).percent).toBe(100);
  });

  it("mesmo resultado a partir das contagens agregadas", () => {
    const phases = [phase("a", 2), phase("b", 1, 30)];
    const all = [...tasks("a", 1, 3)];
    expect(progressFromCounts(phases, countTasks(all))).toEqual(projectProgress(phases, all));
  });
});

describe("etapas das demandas no progresso", () => {
  it("demanda em aberto conta a fração das etapas marcadas", () => {
    const steps = [{ done: true }, { done: true }, { done: false }, { done: false }];
    const result = projectProgress([{ _id: "a", weight: 1 }], [{ phaseId: "a", done: false, steps }, { phaseId: "a", done: true }]);
    expect(result.phases[0].percent).toBe(75);
    expect(result.phases[0].done).toBe(1);
  });
  it("demanda sem etapas e em aberto vale 0", () => {
    expect(projectProgress([], [{ done: false, steps: [] }]).percent).toBe(0);
  });
});

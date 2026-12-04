/**
 * Progresso dos projetos.
 *
 * - Micro (etapa): soma do andamento das tarefas ÷ tarefas da etapa. Tarefa concluída vale 1;
 *   em aberto vale a fração das suas etapas (checklist) marcadas. Etapa sem tarefas usa o % manual
 *   informado na própria etapa (0 a 100).
 * - Macro (projeto): média das etapas ponderada pelo peso de cada uma. Peso 0 (ou negativo)
 *   tira a etapa da conta; se todas estiverem com peso 0, as etapas valem igual.
 *   Projeto sem etapas usa a proporção de todas as tarefas concluídas.
 * - Projeto concluído vale 100%.
 */

export interface ProgressPhase {
  _id: unknown;
  weight?: number;
  manualProgress?: number;
}

export interface ProgressTask {
  phaseId?: unknown;
  done: boolean;
  steps?: { done?: boolean }[];
}

export interface PhaseProgress {
  phaseId: string;
  total: number;
  done: number;
  /** 0 a 100, inteiro. */
  percent: number;
  /** true quando a etapa não tem tarefas e o % vem do valor manual. */
  manual: boolean;
}

export interface ProjectProgress {
  /** 0 a 100, inteiro. */
  percent: number;
  phases: PhaseProgress[];
  tasksTotal: number;
  tasksDone: number;
}

/** Contagem de tarefas por etapa (chave "" = sem etapa). */
export type TaskCounts = Map<string, { total: number; done: number; progress?: number }>;

/** Andamento de uma tarefa: 1 se concluída; senão a fração das etapas marcadas. */
export function taskFraction(task: ProgressTask): number {
  if (task.done) return 1;
  const steps = task.steps || [];
  return steps.length ? steps.filter((step) => step.done).length / steps.length : 0;
}

export function clampPercent(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

export function countTasks(tasks: ProgressTask[]): TaskCounts {
  const counts: TaskCounts = new Map();
  for (const task of tasks) {
    const key = task.phaseId ? String(task.phaseId) : "";
    const entry = counts.get(key) || { total: 0, done: 0, progress: 0 };
    entry.total += 1;
    if (task.done) entry.done += 1;
    entry.progress = (entry.progress || 0) + taskFraction(task);
    counts.set(key, entry);
  }
  return counts;
}

/** Percentual exato (sem arredondar) de uma etapa. */
function exactPhasePercent(phase: ProgressPhase, counts: TaskCounts) {
  const entry = counts.get(String(phase._id));
  if (!entry || !entry.total) return { total: 0, done: 0, exact: clampPercent(phase.manualProgress), manual: true };
  return { total: entry.total, done: entry.done, exact: ((entry.progress ?? entry.done) / entry.total) * 100, manual: false };
}

/** Progresso a partir das contagens já agregadas (a listagem usa um aggregate no banco). */
export function progressFromCounts(phases: ProgressPhase[], counts: TaskCounts, options: { completed?: boolean } = {}): ProjectProgress {
  const phaseIds = new Set(phases.map((phase) => String(phase._id)));
  let tasksTotal = 0;
  let tasksDone = 0;
  let tasksProgress = 0;
  for (const [key, entry] of counts) {
    // Com etapas, tarefas sem etapa (ou de etapa removida) não entram na conta.
    if (phases.length && !phaseIds.has(key)) continue;
    tasksTotal += entry.total;
    tasksDone += entry.done;
    tasksProgress += entry.progress ?? entry.done;
  }

  const details = phases.map((phase) => ({ phase, ...exactPhasePercent(phase, counts) }));
  let exact: number;
  if (phases.length) {
    const weighted = details.filter((item) => (Number(item.phase.weight) || 0) > 0);
    if (weighted.length) {
      const totalWeight = weighted.reduce((sum, item) => sum + Number(item.phase.weight), 0);
      exact = weighted.reduce((sum, item) => sum + item.exact * Number(item.phase.weight), 0) / totalWeight;
    } else {
      exact = details.reduce((sum, item) => sum + item.exact, 0) / details.length;
    }
  } else {
    exact = tasksTotal ? (tasksProgress / tasksTotal) * 100 : 0;
  }

  return {
    percent: options.completed ? 100 : Math.round(exact),
    phases: details.map((item) => ({
      phaseId: String(item.phase._id),
      total: item.total,
      done: item.done,
      percent: Math.round(item.exact),
      manual: item.manual,
    })),
    tasksTotal,
    tasksDone,
  };
}

export function projectProgress(phases: ProgressPhase[], tasks: ProgressTask[], options: { completed?: boolean } = {}): ProjectProgress {
  return progressFromCounts(phases, countTasks(tasks), options);
}

import { doneAfterPhaseChange, phaseAfterDoneChange, phaseById } from "./demandFlow";

/*
 * Registro de atividades da demanda e eventos de alerta.
 * Concluir grava "concluída" (e a data de finalização em `doneAt`), reabrir grava "reaberta",
 * mover de etapa grava "movida para X" — mover para uma etapa final também conclui.
 */

interface Phase {
  _id: unknown;
  name: string;
}

export interface HistoryEntry {
  kind: "done" | "reopened" | "change_request" | "phase";
  text: string;
  userId?: unknown;
  userName: string;
  at: Date;
}

export const MAX_HISTORY = 200;

interface TransitionTask {
  done: boolean;
  phaseId?: unknown;
  changeRequestOpen?: boolean;
  /** Lista de registros (array do Mongoose ou array comum). */
  history?: unknown;
}

export function historyEntry(kind: HistoryEntry["kind"], text: string, actor: { _id?: unknown; name?: string } | undefined, at = new Date()): HistoryEntry {
  return { kind, text, userId: actor?._id, userName: actor?.name || "", at };
}

/**
 * Aplica as regras de etapa/conclusão depois que o corpo da requisição foi aplicado e devolve os
 * registros novos (já empilhados em `task.history`). Puro em relação ao banco.
 */
export function applyDemandTransitions(
  task: TransitionTask,
  phases: Phase[],
  previous: { done: boolean; phaseId?: unknown },
  actor: { _id?: unknown; name?: string } | undefined,
  now = new Date(),
  options: {
    syncPhase?: boolean;
    /** Destino ao finalizar: o salvo no quadro ou o escolhido agora ("stay" = fica na etapa). */
    finish?: unknown;
    /** `done` veio na requisição: a escolha da pessoa vale mais que o efeito da etapa. */
    explicitDone?: boolean;
  } = {},
): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const phaseChanged = String(previous.phaseId || "") !== String(task.phaseId || "");
  // Concluir/reabrir fora do quadro do projeto (Atividades): o cartão acompanha na etapa final.
  if (!phaseChanged && options.syncPhase && task.done !== previous.done) {
    const target = phaseAfterDoneChange(phases, task.phaseId, task.done, options.finish);
    if (target) {
      task.phaseId = target._id;
      entries.push(historyEntry("phase", `movida para ${target.name}`, actor, now));
    }
  }
  if (phaseChanged) {
    const effect = doneAfterPhaseChange(phases, previous.phaseId, task.phaseId, task.done);
    if (effect !== undefined && !options.explicitDone) task.done = effect;
    const phase = phaseById(phases, task.phaseId);
    if (phase) entries.push(historyEntry("phase", `movida para ${phase.name}`, actor, now));
  }
  if (task.done !== previous.done) {
    entries.push(historyEntry(task.done ? "done" : "reopened", task.done ? "concluída" : "reaberta", actor, now));
    // Concluir encerra o pedido de alteração aberto.
    if (task.done && task.changeRequestOpen) task.changeRequestOpen = false;
  }
  const history = task.history as { push: (entry: HistoryEntry) => unknown; length: number; splice: (start: number, count: number) => unknown } | undefined;
  if (history && entries.length) {
    for (const entry of entries) history.push(entry);
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
  }
  return entries;
}

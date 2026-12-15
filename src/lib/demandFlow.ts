/*
 * Regras do fluxo das demandas nas etapas do projeto:
 * - etapa final ("Finalizado", "Concluído", "Entregue", "Publicado"): mover para ela conclui a demanda
 *   (e grava a data de finalização); tirar a demanda de uma etapa final reabre;
 * - "Pedir alteração": só fora da Caixa de entrada e das etapas que ainda não passaram pela edição
 *   (Caixa de entrada, a própria etapa de edição e as anteriores). A demanda volta para a etapa
 *   escolhida (padrão: Edição), ganha a etiqueta "Alteração", soma uma rodada de ajuste e o pedido
 *   vira comentário.
 */

export const CHANGE_LABEL_NAME = "Alteração";
export const CHANGE_LABEL_COLOR = "coral";
export const MAX_CHANGE_TEXT = 2000;

interface Phase {
  _id: unknown;
  name: string;
}

/** Minúsculas sem acento (comparar nomes de etapa). */
export function foldName(value: string) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Etapa final: "Finalizado(s)", "Concluído", "Entregue", "Publicado", "Feito"/"Done". */
export function isFinalPhaseName(name: string) {
  const key = foldName(name);
  return /^(\d+\.\s*)?(finalizad[oa]s?|conclu[ií]d[oa]s?|entregues?|publicad[oa]s?|feit[oa]s?|done)\b/.test(key);
}

/** "Caixa de entrada" (ou "Inbox", "Entrada"). */
export function isInboxPhaseName(name: string) {
  const key = foldName(name);
  return key === "inbox" || key === "entrada" || key.startsWith("caixa de entrada");
}

/** Etapa de edição ("Edição", "Edição e cor", "Ilha de edição"). */
export function isEditPhaseName(name: string) {
  return /\bedicao\b/.test(foldName(name));
}

export function phaseById(phases: Phase[], phaseId: unknown) {
  if (!phaseId) return undefined;
  return phases.find((phase) => String(phase._id) === String(phaseId));
}

export function isFinalPhase(phases: Phase[], phaseId: unknown) {
  const phase = phaseById(phases, phaseId);
  return Boolean(phase && isFinalPhaseName(phase.name));
}

/** Etapa padrão para onde a demanda volta num pedido de alteração: a de edição (ou a primeira fora da caixa de entrada). */
export function defaultChangeTarget(phases: Phase[]) {
  return phases.find((phase) => isEditPhaseName(phase.name)) || phases.find((phase) => !isInboxPhaseName(phase.name) && !isFinalPhaseName(phase.name)) || phases[0];
}

/**
 * Etapas em que "Pedir alteração" NÃO aparece: Caixa de entrada e todas até a etapa de edição
 * (a demanda ainda não foi entregue para revisão). Sem etapa de edição, só a caixa de entrada.
 */
export function changeRequestExcludedPhaseIds(phases: Phase[]) {
  const editIndex = phases.findIndex((phase) => isEditPhaseName(phase.name));
  return phases.filter((phase, index) => isInboxPhaseName(phase.name) || (editIndex >= 0 && index <= editIndex)).map((phase) => String(phase._id));
}

/** A demanda pode receber um pedido de alteração? (precisa estar numa etapa do projeto, fora das excluídas) */
export function canRequestChange(phases: Phase[], phaseId: unknown) {
  const phase = phaseById(phases, phaseId);
  if (!phase) return false;
  return !changeRequestExcludedPhaseIds(phases).includes(String(phase._id));
}

/** Texto do pedido: obrigatório, até 2000 caracteres. */
export function changeRequestText(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, MAX_CHANGE_TEXT) : "";
}

export interface ChangeRequestPlan {
  phaseId: string;
  phaseName: string;
  labelIds: string[];
  adjustmentRounds: number;
  /** Reabre a demanda (estava concluída). */
  reopen: boolean;
  comment: string;
}

/**
 * Plano de um pedido de alteração (puro): etapa de destino (a escolhida, se for do projeto, ou a padrão),
 * etiqueta "Alteração" somada sem repetir, +1 rodada (até 99) e o comentário guardado.
 */
export function planChangeRequest(
  task: { phaseId?: unknown; labelIds?: unknown[]; adjustmentRounds?: number; done?: boolean },
  phases: Phase[],
  options: { text: string; targetPhaseId?: unknown; changeLabelId: string },
): ChangeRequestPlan | { error: string } {
  if (!options.text) return { error: "Escreva o que precisa mudar." };
  if (!canRequestChange(phases, task.phaseId)) return { error: "Esta demanda ainda não pode receber pedido de alteração nesta etapa." };
  const target = phaseById(phases, options.targetPhaseId) || defaultChangeTarget(phases);
  if (!target) return { error: "O projeto não tem etapas." };
  const labels = (task.labelIds || []).map(String);
  const labelIds = labels.includes(options.changeLabelId) ? labels : [...labels, options.changeLabelId];
  const rounds = Math.min(99, Math.max(0, Math.round(Number(task.adjustmentRounds) || 0)) + 1);
  return {
    phaseId: String(target._id),
    phaseName: target.name,
    labelIds,
    adjustmentRounds: rounds,
    reopen: Boolean(task.done),
    comment: `Pedido de alteração (rodada ${rounds}): ${options.text}`,
  };
}

/**
 * Efeito de mudar a etapa na conclusão: entrar numa etapa final conclui; sair de uma etapa final
 * para outra reabre. `undefined` = não muda.
 */
export function doneAfterPhaseChange(phases: Phase[], previousPhaseId: unknown, nextPhaseId: unknown, done: boolean): boolean | undefined {
  if (String(previousPhaseId || "") === String(nextPhaseId || "")) return undefined;
  const nextFinal = isFinalPhase(phases, nextPhaseId);
  if (nextFinal && !done) return true;
  if (!nextFinal && done && isFinalPhase(phases, previousPhaseId)) return false;
  return undefined;
}

/**
 * Efeito inverso: concluir/reabrir a demanda fora do quadro do projeto (ex.: Atividades) leva o cartão
 * para a etapa certa. Concluir fora de uma etapa final vai para a primeira etapa final; reabrir numa
 * etapa final volta para a etapa anterior a ela que não seja final. `undefined` = não move
 * (projeto sem etapa final, ou a demanda já está numa etapa coerente).
 */
export function phaseAfterDoneChange(phases: Phase[], phaseId: unknown, done: boolean): Phase | undefined {
  if (!phases.length) return undefined;
  const inFinal = isFinalPhase(phases, phaseId);
  if (done) return inFinal ? undefined : phases.find((phase) => isFinalPhaseName(phase.name));
  if (!inFinal) return undefined;
  const index = phases.findIndex((phase) => String(phase._id) === String(phaseId));
  for (let i = index - 1; i >= 0; i -= 1) if (!isFinalPhaseName(phases[i].name)) return phases[i];
  return [...phases].reverse().find((phase) => !isFinalPhaseName(phase.name));
}

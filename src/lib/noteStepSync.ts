/*
 * Checklist do parecer → etapas das demandas mencionadas.
 * Com o interruptor "Marcar etapas nas demandas" ligado (padrão), marcar/desmarcar um item do checklist
 * marca/desmarca a etapa de mesmo texto (sem diferença de maiúsculas, acentos e espaços) em cada
 * demanda mencionada; se a demanda não tem a etapa, ela é criada (as etapas espelham o checklist).
 * Ao mencionar uma demanda (ou religar o interruptor), o checklist inteiro é aplicado nela:
 * os itens marcados marcam a etapa; os não marcados só criam a etapa que faltar (nunca desmarcam).
 * Itens ligados a uma demanda específica (taskId) seguem o vínculo próprio e ficam de fora.
 */

export interface SyncChecklistItem {
  _id?: unknown;
  text: string;
  done: boolean;
  taskId?: unknown;
}

/** O que fazer com uma etapa: `force` = deixar no estado `done`; sem `force` = só criar se faltar. */
export interface StepOp {
  text: string;
  done: boolean;
  force: boolean;
}

export interface SyncStepLike {
  text: string;
  done: boolean;
}

export interface StepDiff {
  /** Etapas existentes (índice) que mudam de estado. */
  updates: { index: number; done: boolean }[];
  /** Etapas novas (no fim da lista). */
  creates: { text: string; done: boolean }[];
}

/** "  Tratamento de ÁUDIO " e "tratamento de audio" são a mesma etapa. */
export function normalizeStepText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Itens que valem para a sincronização: com texto e sem vínculo próprio, sem repetir o texto. */
function syncable<T extends SyncChecklistItem>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = normalizeStepText(item.text);
    if (!key || item.taskId || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Checklist inteiro aplicado a uma demanda recém-mencionada. */
function fullOps(items: SyncChecklistItem[]): StepOp[] {
  return items.map((item) => ({ text: item.text.trim(), done: item.done, force: item.done }));
}

/** Só o que mudou entre a versão salva e a nova (para as demandas que já estavam mencionadas). */
function changedOps(before: SyncChecklistItem[], after: SyncChecklistItem[]): StepOp[] {
  const byId = new Map(before.filter((item) => item._id).map((item) => [String(item._id), item]));
  const byText = new Map(before.map((item) => [normalizeStepText(item.text), item]));
  const ops: StepOp[] = [];
  for (const item of after) {
    const previous: SyncChecklistItem | undefined = (item._id ? byId.get(String(item._id)) : undefined) || byText.get(normalizeStepText(item.text));
    const renamed = previous && normalizeStepText(previous.text) !== normalizeStepText(item.text);
    // Item novo (ex.: modelo aplicado) ou renomeado: cria a etapa e, marcado, marca.
    if (!previous || renamed) ops.push({ text: item.text.trim(), done: item.done, force: item.done });
    else if (previous.done !== item.done) ops.push({ text: item.text.trim(), done: item.done, force: true });
  }
  return ops;
}

export interface StepSyncInput {
  before: SyncChecklistItem[];
  after: SyncChecklistItem[];
  beforeTaskIds: string[];
  afterTaskIds: string[];
  /** Interruptor antes e depois da alteração. */
  wasEnabled: boolean;
  enabled: boolean;
}

/** Operações por demanda mencionada (só as demandas com algo a fazer). */
export function planStepSync(input: StepSyncInput): Map<string, StepOp[]> {
  const plan = new Map<string, StepOp[]>();
  if (!input.enabled) return plan;
  const after = syncable(input.after);
  if (!after.length) return plan;
  const before = syncable(input.before);
  const known = new Set(input.beforeTaskIds.map(String));
  const full = fullOps(after);
  const changed = input.wasEnabled ? changedOps(before, after) : full;
  for (const id of [...new Set(input.afterTaskIds.map(String))]) {
    const ops = known.has(id) ? changed : full;
    if (ops.length) plan.set(id, ops);
  }
  return plan;
}

/**
 * O que muda nas etapas de uma demanda: marca/desmarca as de mesmo texto e cria as que faltam
 * (respeitando o limite de etapas da demanda).
 */
export function diffSteps(steps: SyncStepLike[], ops: StepOp[], maxSteps = Infinity): StepDiff {
  const updates = new Map<number, boolean>();
  const creates: { text: string; done: boolean }[] = [];
  const keys = steps.map((step) => normalizeStepText(step.text));
  for (const op of ops) {
    const key = normalizeStepText(op.text);
    if (!key) continue;
    const matches = keys.map((value, index) => (value === key ? index : -1)).filter((index) => index >= 0);
    if (matches.length) {
      if (!op.force) continue;
      for (const index of matches) {
        const current = updates.has(index) ? updates.get(index) : steps[index].done;
        if (current !== op.done) updates.set(index, op.done);
      }
      continue;
    }
    const pending = creates.find((item) => normalizeStepText(item.text) === key);
    if (pending) {
      if (op.force) pending.done = op.done;
      continue;
    }
    if (steps.length + creates.length >= maxSteps) continue;
    creates.push({ text: op.text.trim(), done: op.done });
  }
  // Uma etapa que volta ao estado original não é mudança.
  const changes = [...updates.entries()].filter(([index, done]) => steps[index].done !== done).map(([index, done]) => ({ index, done }));
  return { updates: changes, creates };
}

export const hasStepChanges = (diff: StepDiff) => diff.updates.length > 0 || diff.creates.length > 0;

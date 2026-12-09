/**
 * Campos do cartão de demanda (Informações da demanda): tipo de entrega, formato, links,
 * rodadas de ajuste, campos adicionados e anexos. Validação compartilhada pelas rotas
 * /tasks e /projects/:id/tasks.
 */

export const MAX_TEXT = 300;
export const MAX_URL = 2000;
export const MAX_CUSTOM_FIELDS = 30;
export const MAX_ATTACHMENTS = 50;
export const MAX_ADJUSTMENT_ROUNDS = 99;

export interface DemandCustomField {
  label: string;
  value: string;
}

export interface DemandAttachment {
  name: string;
  url: string;
}

export const MAX_STEPS = 100;
export const MAX_STEP_TEXT = 300;

/** Etapa da demanda (checklist dentro do cartão). */
export interface DemandStep {
  _id?: string;
  text: string;
  done: boolean;
  doneAt?: Date;
  doneBy?: unknown;
  doneByName?: string;
  /** Responsável pela etapa (id do usuário) e prazo da etapa (YYYY-MM-DD). */
  assigneeId?: unknown;
  dueDate?: string;
}

export interface DemandFields {
  deliveryType: string;
  format: string;
  materialsUrl: string;
  referenceUrl: string;
  adjustmentRounds: number;
  customFields: DemandCustomField[];
  attachments: DemandAttachment[];
  useStandardCard: boolean;
  steps: DemandStep[];
}

function text(value: unknown, max = MAX_TEXT) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Links: aceita http(s) ou texto livre (ex.: "pasta do Drive"); bloqueia esquemas perigosos. */
export function safeLink(value: unknown): string {
  const link = text(value, MAX_URL);
  if (!link) return "";
  if (/^\s*(javascript|data|vbscript|file):/i.test(link)) return "";
  return link;
}

export function sanitizeAdjustmentRounds(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_ADJUSTMENT_ROUNDS, Math.max(0, n));
}

export function sanitizeCustomFields(value: unknown): DemandCustomField[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({ label: text(item.label, 80), value: text(item.value, 2000) }))
    .filter((item) => item.label)
    .slice(0, MAX_CUSTOM_FIELDS);
}

export function sanitizeAttachments(value: unknown): DemandAttachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => {
      const url = safeLink(item.url);
      return { name: text(item.name, 200) || url, url };
    })
    .filter((item) => item.name)
    .slice(0, MAX_ATTACHMENTS);
}

/** Texto de uma etapa (obrigatório, até 300 caracteres). */
export function stepText(value: unknown): string {
  return text(value, MAX_STEP_TEXT);
}

interface StoredStep {
  _id?: unknown;
  done?: boolean;
  doneAt?: Date;
  doneBy?: unknown;
  doneByName?: string;
  assigneeId?: unknown;
  dueDate?: string;
}

/** Prazo da etapa: YYYY-MM-DD válido ou vazio. `undefined` quando o valor é inválido. */
export function stepDueDate(value: unknown): string | undefined {
  if (value === null || value === "") return "";
  if (typeof value !== "string") return undefined;
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return undefined;
  return date;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Nova ordem das etapas a partir da lista de ids (PATCH /tasks/:id/steps/order).
 * Ids desconhecidos são ignorados; as etapas que faltarem na lista ficam no fim, na ordem de antes.
 */
export function reorderSteps<T extends { _id?: unknown }>(steps: T[], ids: unknown): T[] | null {
  if (!Array.isArray(ids)) return null;
  const byId = new Map(steps.map((step) => [String(step._id), step]));
  const ordered: T[] = [];
  const used = new Set<string>();
  for (const id of ids) {
    const key = String(id);
    const step = byId.get(key);
    if (!step || used.has(key)) continue;
    used.add(key);
    ordered.push(step);
  }
  for (const step of steps) if (!used.has(String(step._id))) ordered.push(step);
  return ordered;
}

/**
 * Lista de etapas enviada inteira (ex.: ao criar a demanda). Mantém o _id das etapas
 * existentes e, para as que continuam concluídas, quem e quando concluiu.
 */
export function sanitizeSteps(value: unknown, previous: StoredStep[] = [], now = new Date()): DemandStep[] {
  if (!Array.isArray(value)) return [];
  const before = new Map(previous.filter((step) => step._id).map((step) => [String(step._id), step]));
  return value
    .map((item) => (typeof item === "string" ? { text: item } : item))
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => {
      const id = typeof item._id === "string" && /^[a-f0-9]{24}$/i.test(item._id) ? item._id : undefined;
      const done = item.done === true;
      const step: DemandStep = { text: stepText(item.text), done };
      if (id) step._id = id;
      const old = id ? before.get(id) : undefined;
      if (typeof item.assigneeId === "string" && OBJECT_ID.test(item.assigneeId)) step.assigneeId = item.assigneeId;
      else if (item.assigneeId === undefined && old?.assigneeId) step.assigneeId = old.assigneeId;
      const due = item.dueDate === undefined ? old?.dueDate : stepDueDate(item.dueDate);
      if (due) step.dueDate = due;
      if (done) {
        step.doneAt = old?.done && old.doneAt ? old.doneAt : now;
        if (old?.done && old.doneBy) {
          step.doneBy = old.doneBy;
          step.doneByName = old.doneByName || "";
        }
      }
      return step;
    })
    .filter((step) => step.text)
    .slice(0, MAX_STEPS);
}

/**
 * Altera uma etapa (PATCH): marcar grava quando e quem; desmarcar limpa. Devolve um erro
 * de validação ou "" quando deu certo.
 */
export function applyStepChange(
  step: StoredStep & { text: string; done: boolean },
  body: Record<string, unknown>,
  actor: { _id: unknown; name?: string },
  now = new Date(),
): string {
  if (body.text !== undefined) {
    const value = stepText(body.text);
    if (!value) return "Escreva a etapa.";
    step.text = value;
  }
  if (body.dueDate !== undefined) {
    const due = stepDueDate(body.dueDate);
    if (due === undefined) return "Prazo da etapa inválido.";
    step.dueDate = due;
  }
  if (body.done !== undefined) {
    if (typeof body.done !== "boolean") return "Valor inválido para concluída.";
    if (body.done !== step.done) {
      step.done = body.done;
      step.doneAt = body.done ? now : undefined;
      step.doneBy = body.done ? actor._id : undefined;
      step.doneByName = body.done ? actor.name || "" : "";
    }
  }
  return "";
}

/** "N de M" etapas concluídas. */
export function stepsProgress(steps: { done?: boolean }[] | undefined) {
  const list = steps || [];
  return { done: list.filter((step) => step.done).length, total: list.length };
}

/** Só os campos de demanda presentes no corpo, já validados. */
export function pickDemandFields(body: Record<string, unknown>): Partial<DemandFields> {
  const out: Partial<DemandFields> = {};
  if (body.deliveryType !== undefined) out.deliveryType = text(body.deliveryType);
  if (body.format !== undefined) out.format = text(body.format);
  if (body.materialsUrl !== undefined) out.materialsUrl = safeLink(body.materialsUrl);
  if (body.referenceUrl !== undefined) out.referenceUrl = safeLink(body.referenceUrl);
  if (body.adjustmentRounds !== undefined) out.adjustmentRounds = sanitizeAdjustmentRounds(body.adjustmentRounds);
  if (body.customFields !== undefined) out.customFields = sanitizeCustomFields(body.customFields);
  if (body.attachments !== undefined) out.attachments = sanitizeAttachments(body.attachments);
  if (typeof body.useStandardCard === "boolean") out.useStandardCard = body.useStandardCard;
  if (Array.isArray(body.steps)) out.steps = sanitizeSteps(body.steps);
  return out;
}

/** Aplica os campos de demanda validados na atividade. */
export function applyDemandFields(
  task: { set: (values: Record<string, unknown>) => unknown; steps?: StoredStep[] },
  body: Record<string, unknown>,
) {
  const fields = pickDemandFields(body);
  if (fields.steps) fields.steps = sanitizeSteps(body.steps, task.steps || []);
  if (Object.keys(fields).length) task.set(fields);
}

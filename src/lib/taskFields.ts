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

export interface DemandFields {
  deliveryType: string;
  format: string;
  materialsUrl: string;
  referenceUrl: string;
  adjustmentRounds: number;
  customFields: DemandCustomField[];
  attachments: DemandAttachment[];
  useStandardCard: boolean;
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
  return out;
}

/** Aplica os campos de demanda validados na atividade. */
export function applyDemandFields(task: { set: (values: Record<string, unknown>) => unknown }, body: Record<string, unknown>) {
  const fields = pickDemandFields(body);
  if (Object.keys(fields).length) task.set(fields);
}

/**
 * Etiquetas das demandas (projetos): nome curto e uma cor da paleta fixa (as cores são
 * desenhadas no frontend com tons que funcionam nos temas claro e escuro).
 */

export const TASK_LABEL_COLORS = ["tan", "sage", "burgundy", "gold", "sky", "plum", "slate", "coral"] as const;
export type TaskLabelColor = (typeof TASK_LABEL_COLORS)[number];

export const MAX_TASK_LABELS = 100;
export const MAX_LABELS_PER_TASK = 10;

export function isTaskLabelColor(value: unknown): value is TaskLabelColor {
  return typeof value === "string" && (TASK_LABEL_COLORS as readonly string[]).includes(value);
}

/** Nome da etiqueta: espaços colapsados, até 40 caracteres ("" = inválido). */
export function labelName(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 40) : "";
}

/** Chave para comparar nomes (sem acento/caixa): evita "Urgente" e "urgente" duplicadas. */
export function labelKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Ids de etiqueta enviados para uma demanda: só os conhecidos, sem repetir, até 10. */
export function sanitizeLabelIds(value: unknown, known: Iterable<string>): string[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set([...known].map(String));
  const out: string[] = [];
  for (const item of value) {
    const id = typeof item === "string" ? item : "";
    if (allowed.has(id) && !out.includes(id)) out.push(id);
    if (out.length >= MAX_LABELS_PER_TASK) break;
  }
  return out;
}

import type { IFormField } from "../models/Form";
import { answerText, visibleFormFields, type Answers } from "./forms";

type AnswerValue = string | string[] | boolean;

export interface FormAnswerView {
  key: string;
  label: string;
  type: IFormField["type"] | "";
  value: AnswerValue;
  /** Texto pronto (listas juntas por vírgula, sim/não). */
  text: string;
}

function hasValue(value: unknown) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "boolean") return true;
  return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null && value !== "";
}

/** Perguntas visíveis na ordem do formulário; respostas de perguntas que saíram do formulário vão no fim. */
export function answersView(fields: IFormField[], answers: Answers): FormAnswerView[] {
  const known = new Set(fields.map((field) => field.key));
  const list: FormAnswerView[] = visibleFormFields(fields, answers).map((field) => {
    const value = (answers[field.key] ?? "") as AnswerValue;
    return { key: field.key, label: field.label, type: field.type, value, text: answerText(value as never) };
  });
  for (const [key, raw] of Object.entries(answers || {})) {
    if (known.has(key) || !hasValue(raw)) continue;
    const value = (Array.isArray(raw) || typeof raw === "boolean" ? raw : String(raw)) as AnswerValue;
    list.push({ key, label: "Pergunta removida do formulário", type: "", value, text: answerText(value as never) });
  }
  return list;
}

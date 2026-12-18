import type { SheetCell, SheetColumn } from "./xlsxWriter";

/*
 * Exportar demandas: as mesmas colunas (e na mesma ordem) da planilha modelo da importação, para o
 * arquivo poder ser editado e importado em outro quadro. Situação, etiquetas e conclusão vêm no fim.
 */
export const DEMAND_EXPORT_COLUMNS: SheetColumn[] = [
  { title: "Título", width: 36 },
  { title: "Descrição", width: 44 },
  { title: "Prazo", width: 13 },
  { title: "Responsável", width: 26 },
  { title: "Etapa", width: 22 },
  { title: "Etapas da demanda", width: 36 },
  { title: "Link do briefing", width: 32 },
  { title: "Link dos vídeos", width: 32 },
  { title: "Link da entrega final", width: 32 },
  { title: "Modelo", width: 16 },
  { title: "Situação", width: 14 },
  { title: "Etiquetas", width: 22 },
  { title: "Concluída em", width: 14 },
];

export interface ExportTask {
  title: string;
  notes?: string;
  dueDate?: string;
  ownerName?: string;
  assignees?: ({ name: string } | undefined)[];
  phaseId?: unknown;
  steps?: { text: string }[];
  briefingUrl?: string;
  videosUrl?: string;
  finalUrl?: string;
  done?: boolean;
  doneAt?: Date | string;
  changeRequestOpen?: boolean;
  labelIds?: unknown[];
}

function day(value: Date | string | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

export function demandExportRow(task: ExportTask, phaseNames: Map<string, string>, labelNames: Map<string, string>): SheetCell[] {
  const people = [task.ownerName, ...(task.assignees || []).map((person) => person?.name)].filter((name): name is string => Boolean(name));
  const doneDay = task.done ? day(task.doneAt) : "";
  return [
    task.title,
    task.notes || "",
    task.dueDate ? { date: task.dueDate } : "",
    people.join(", "),
    phaseNames.get(String(task.phaseId || "")) || "",
    // ";" separa as etapas na importação: dentro do texto vira ",".
    (task.steps || []).map((step) => step.text.replace(/\s*;\s*/g, ", ")).join("; "),
    task.briefingUrl || "",
    task.videosUrl || "",
    task.finalUrl || "",
    "",
    task.done ? "Concluída" : task.changeRequestOpen ? "Em alteração" : "Em aberto",
    (task.labelIds || []).map((id) => labelNames.get(String(id)) || "").filter(Boolean).join(", "),
    doneDay ? { date: doneDay } : "",
  ];
}

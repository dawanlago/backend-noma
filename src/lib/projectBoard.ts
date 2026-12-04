import { Types } from "mongoose";
import type { DurationUnit, ProjectKind } from "./projectDuration";

/**
 * Quadro de projetos (espaço Produção) e modelos de cartão.
 *
 * - Etapas do quadro: colunas configuráveis por empresa (padrão: Briefing → Entregue).
 *   A etapa marcada como `done` é a de entrega: mover para ela conclui o projeto.
 * - Recorrência do cartão: "Sem recorrência" vira projeto único; as demais, recorrente
 *   com a duração de um ciclo (mensal = 1 mês, trimestral = 3...), editável depois.
 * - Modelo de cartão: etapas (com peso) e as demandas de cada uma, que viram atividades
 *   (Task) do projeto, com prazo = início + `offsetDays`.
 */

export interface BoardStage {
  _id: Types.ObjectId | string;
  name: string;
  /** Etapa de entrega (projeto concluído). */
  done: boolean;
}

export const DEFAULT_BOARD_STAGES: { name: string; done: boolean }[] = [
  { name: "Briefing", done: false },
  { name: "Edição", done: false },
  { name: "Aprovação interna", done: false },
  { name: "Ajustes", done: false },
  { name: "Entregue", done: true },
];

/** Normaliza as etapas recebidas (mantém ids conhecidos; no máximo 12; ao menos uma). */
export function sanitizeStages(value: unknown, current: BoardStage[] = []) {
  if (!Array.isArray(value)) return null;
  const known = new Set(current.map((stage) => String(stage._id)));
  const stages = value
    .filter((item) => item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" && (item as { name: string }).name.trim())
    .slice(0, 12)
    .map((item) => {
      const stage = item as Record<string, unknown>;
      const id = typeof stage._id === "string" && known.has(stage._id) ? stage._id : undefined;
      return {
        _id: new Types.ObjectId(id),
        name: String(stage.name).trim().slice(0, 60),
        done: stage.done === true,
      };
    });
  return stages.length ? stages : null;
}

type StatusLike = "planejamento" | "em_andamento" | "pausado" | "concluido" | "cancelado";

/** Etapa do quadro em que o projeto aparece (projetos antigos não têm: entregue se concluído, senão a primeira). */
export function resolveStageId(project: { boardStageId?: unknown; status: StatusLike }, stages: BoardStage[]) {
  if (!stages.length) return "";
  const current = project.boardStageId ? String(project.boardStageId) : "";
  if (current && stages.some((stage) => String(stage._id) === current)) return current;
  if (project.status === "concluido") {
    const done = stages.find((stage) => stage.done);
    if (done) return String(done._id);
  }
  return String(stages[0]._id);
}

/**
 * Status do projeto ao mudar de etapa no quadro:
 * - etapa de entrega → concluído;
 * - saindo da entrega (concluído) → em andamento;
 * - planejamento que sai da primeira etapa → em andamento;
 * - nos demais casos o status não muda (pausado continua pausado).
 */
export function statusAfterMove(status: StatusLike, target: BoardStage, stages: BoardStage[]): StatusLike {
  if (target.done) return "concluido";
  if (status === "concluido") return "em_andamento";
  const index = stages.findIndex((stage) => String(stage._id) === String(target._id));
  if (status === "planejamento" && index > 0) return "em_andamento";
  return status;
}

export const RECURRENCES = ["none", "mensal", "trimestral", "semestral", "anual"] as const;
export type Recurrence = (typeof RECURRENCES)[number];

const RECURRENCE_MONTHS: Record<Exclude<Recurrence, "none">, number> = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 };

export function isRecurrence(value: unknown): value is Recurrence {
  return typeof value === "string" && (RECURRENCES as readonly string[]).includes(value);
}

/** Tipo e duração do projeto a partir da recorrência escolhida no cartão. */
export function recurrenceToProject(recurrence: Recurrence): { kind: ProjectKind; durationValue: number; durationUnit: DurationUnit } {
  if (recurrence === "none") return { kind: "unico", durationValue: 0, durationUnit: "dias" };
  return { kind: "recorrente", durationValue: RECURRENCE_MONTHS[recurrence], durationUnit: "meses" };
}

export interface TemplateDemand {
  title: string;
  type?: string;
  /** Dias após o início do projeto para o prazo da demanda (vazio = sem prazo). */
  offsetDays?: number | null;
  /** Descrição (observações) e etapas (checklist) copiadas para a demanda criada. */
  notes?: string;
  steps?: string[];
}

export interface TemplatePhase {
  name: string;
  weight: number;
  demands: TemplateDemand[];
}

/** Normaliza etapas/demandas de um modelo de cartão (até 30 etapas e 50 demandas por etapa). */
export function sanitizeTemplatePhases(value: unknown): TemplatePhase[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" && (item as { name: string }).name.trim())
    .slice(0, 30)
    .map((item) => {
      const phase = item as Record<string, unknown>;
      const demands = Array.isArray(phase.demands) ? phase.demands : [];
      return {
        name: String(phase.name).trim().slice(0, 80),
        weight: Math.min(1000, Math.max(0, Number(phase.weight) || 0)),
        demands: demands
          .filter((demand) => demand && typeof demand === "object" && typeof (demand as { title?: unknown }).title === "string" && (demand as { title: string }).title.trim())
          .slice(0, 50)
          .map((demand) => {
            const raw = demand as Record<string, unknown>;
            const offset = raw.offsetDays === null || raw.offsetDays === undefined || raw.offsetDays === "" ? null : Math.round(Number(raw.offsetDays));
            const steps = Array.isArray(raw.steps)
              ? raw.steps
                  .map((step) => (typeof step === "string" ? step : step && typeof step === "object" ? (step as { text?: unknown }).text : ""))
                  .filter((step): step is string => typeof step === "string" && Boolean(step.trim()))
                  .map((step) => step.trim().slice(0, 300))
                  .slice(0, 100)
              : [];
            return {
              title: String(raw.title).trim().slice(0, 200),
              type: typeof raw.type === "string" ? raw.type.trim().slice(0, 60) : "",
              offsetDays: offset === null || !Number.isFinite(offset) ? null : Math.min(3650, Math.max(0, offset)),
              notes: typeof raw.notes === "string" ? raw.notes.trim().slice(0, 5000) : "",
              steps,
            };
          }),
      };
    });
}

function addDays(startDate: string, days: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate || "");
  if (!match) return "";
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days)).toISOString().slice(0, 10);
}

/**
 * Demandas (atividades) a criar para o projeto a partir das etapas do modelo.
 * `projectPhases` são as etapas já gravadas no projeto, na mesma ordem das do modelo.
 */
export function buildTemplateTasks(
  templatePhases: TemplatePhase[],
  projectPhases: { _id: Types.ObjectId | string }[],
  startDate: string,
) {
  return templatePhases.flatMap((phase, index) => {
    const phaseId = projectPhases[index]?._id;
    return phase.demands.map((demand) => ({
      title: demand.title,
      type: demand.type || "",
      phaseId: phaseId ? String(phaseId) : undefined,
      dueDate: demand.offsetDays === null || demand.offsetDays === undefined ? "" : addDays(startDate, demand.offsetDays),
      notes: demand.notes || "",
      steps: (demand.steps || []).map((text) => ({ text, done: false })),
    }));
  });
}

function daysBetween(from: string, to: string) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from || "");
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(to || "");
  if (!a || !b) return null;
  const diff = (Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])) - Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]))) / 86400000;
  return diff >= 0 ? Math.min(3650, Math.round(diff)) : null;
}

/**
 * Um cartão (projeto) existente vira modelo: as etapas com peso e as demandas de cada etapa
 * (título, tipo, descrição e etapas da demanda, sem o "feito"). O prazo vira "dias após o início".
 * Demandas sem etapa entram numa etapa "Demandas" no fim (só se houver alguma).
 */
export function projectToTemplatePhases(
  phases: { _id: Types.ObjectId | string; name: string; weight: number }[],
  tasks: { title: string; type?: string; notes?: string; dueDate?: string; phaseId?: unknown; steps?: { text: string }[]; createdAt?: Date | string }[],
  startDate: string,
): TemplatePhase[] {
  const toDemand = (task: (typeof tasks)[number]): TemplateDemand => ({
    title: task.title,
    type: task.type || "",
    offsetDays: task.dueDate ? daysBetween(startDate, task.dueDate) : null,
    notes: task.notes || "",
    steps: (task.steps || []).map((step) => step.text).filter(Boolean),
  });
  const known = new Set(phases.map((phase) => String(phase._id)));
  const result: TemplatePhase[] = phases.map((phase) => ({
    name: phase.name,
    weight: phase.weight,
    demands: tasks.filter((task) => task.phaseId && String(task.phaseId) === String(phase._id)).map(toDemand),
  }));
  const orphans = tasks.filter((task) => !task.phaseId || !known.has(String(task.phaseId)));
  if (orphans.length) result.push({ name: "Demandas", weight: 1, demands: orphans.map(toDemand) });
  return sanitizeTemplatePhases(result);
}

/** Resumo do modelo ("4 Reels + gestão de tráfego · mensal") quando o usuário não escreve um. */
export function templateSummary(phases: TemplatePhase[], recurrence: Recurrence) {
  const demands = phases.reduce((sum, phase) => sum + phase.demands.length, 0);
  const recurrenceLabel = recurrence === "none" ? "sem recorrência" : recurrence;
  if (!phases.length) return `Sem etapas nem demandas · ${recurrenceLabel}`;
  return `${phases.length} etapa${phases.length === 1 ? "" : "s"} · ${demands} demanda${demands === 1 ? "" : "s"} · ${recurrenceLabel}`;
}

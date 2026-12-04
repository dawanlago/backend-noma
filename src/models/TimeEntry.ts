import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

export type TimeEntrySource = "timer" | "manual";

/**
 * Registro de tempo: um trecho de trabalho de uma pessoa, ligado (opcionalmente) a um projeto,
 * a uma atividade/demanda ou a uma negociação. `endedAt` vazio = timer rodando.
 */
export interface ITimeEntry extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  userName: string;
  projectId?: Types.ObjectId;
  /** Primeira demanda mencionada (compatibilidade: = taskIds[0]). */
  taskId?: Types.ObjectId;
  /** Demandas em que se trabalhou neste registro (o tempo conta para cada uma). */
  taskIds: Types.ObjectId[];
  leadId?: Types.ObjectId;
  /** Texto livre (ex.: "Comercial") para tempo sem projeto. */
  label: string;
  description: string;
  startedAt: Date;
  endedAt: Date | null;
  /** Segundos (gravado ao parar ou ao lançar manualmente; 0 enquanto roda). */
  durationSec: number;
  source: TimeEntrySource;
  /** true enquanto o timer roda: o índice único parcial garante um só por pessoa (por empresa). */
  running: boolean;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const TimeEntrySchema = new Schema<ITimeEntry>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    userName: { type: String, trim: true, default: "" },
    projectId: { type: Schema.Types.ObjectId, ref: "Project" },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    taskIds: { type: [{ type: Schema.Types.ObjectId, ref: "Task" }], default: [] },
    leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
    label: { type: String, trim: true, default: "", maxlength: 80 },
    description: { type: String, trim: true, default: "", maxlength: 500 },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    durationSec: { type: Number, default: 0, min: 0 },
    source: { type: String, enum: ["timer", "manual"], default: "timer" },
    running: { type: Boolean, default: false },
  },
  { timestamps: true },
);

TimeEntrySchema.plugin(tenantPlugin);

TimeEntrySchema.index({ orgId: 1, userId: 1 }, { unique: true, partialFilterExpression: { running: true }, name: "one_running_per_user" });
TimeEntrySchema.index({ orgId: 1, startedAt: -1 });
TimeEntrySchema.index({ orgId: 1, userId: 1, startedAt: -1 });
TimeEntrySchema.index({ orgId: 1, projectId: 1, startedAt: -1 });
TimeEntrySchema.index({ orgId: 1, taskId: 1, startedAt: -1 });
TimeEntrySchema.index({ orgId: 1, taskIds: 1, startedAt: -1 });

const TimeEntry: Model<ITimeEntry> = models.TimeEntry || model<ITimeEntry>("TimeEntry", TimeEntrySchema);

export default TimeEntry;

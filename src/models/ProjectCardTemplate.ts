import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { RECURRENCES, type Recurrence, type TemplatePhase } from "../lib/projectBoard";

/** Modelo salvo de cartão (projeto): etapas com peso e as demandas de cada etapa. */
export interface IProjectCardTemplate extends Document {
  _id: Types.ObjectId;
  name: string;
  /** Resumo exibido no cartão do modelo ("4 Reels + gestão de tráfego · mensal"). */
  summary: string;
  recurrence: Recurrence;
  phases: TemplatePhase[];
  deliveryType: string;
  format: string;
  /** Oculto: não aparece entre os modelos ao criar um cartão (fica em "Modelos ocultos"). */
  hidden: boolean;
  createdBy?: Types.ObjectId;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const DemandSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    type: { type: String, trim: true, default: "" },
    offsetDays: { type: Number, min: 0, max: 3650, default: null },
    notes: { type: String, default: "" },
    steps: { type: [String], default: [] },
  },
  { _id: false },
);

const PhaseSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    weight: { type: Number, min: 0, max: 1000, default: 1 },
    demands: { type: [DemandSchema], default: [] },
  },
  { _id: false },
);

const ProjectCardTemplateSchema = new Schema<IProjectCardTemplate>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    summary: { type: String, trim: true, default: "", maxlength: 200 },
    recurrence: { type: String, enum: RECURRENCES, default: "none" },
    phases: { type: [PhaseSchema], default: [] },
    deliveryType: { type: String, trim: true, default: "" },
    format: { type: String, trim: true, default: "" },
    hidden: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

ProjectCardTemplateSchema.plugin(tenantPlugin);

const ProjectCardTemplate: Model<IProjectCardTemplate> =
  models.ProjectCardTemplate || model<IProjectCardTemplate>("ProjectCardTemplate", ProjectCardTemplateSchema);

export default ProjectCardTemplate;

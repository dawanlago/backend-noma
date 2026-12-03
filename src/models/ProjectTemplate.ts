import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

export interface IProjectTemplatePhase {
  name: string;
  weight: number;
}

/** Etapas padrão dos projetos novos (uma por empresa, editável na tela de projetos). */
export interface IProjectTemplate extends Document {
  _id: Types.ObjectId;
  phases: IProjectTemplatePhase[];
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export const DEFAULT_PROJECT_PHASES: IProjectTemplatePhase[] = [
  { name: "Pré-produção", weight: 20 },
  { name: "Gravação", weight: 30 },
  { name: "Edição", weight: 35 },
  { name: "Entrega", weight: 15 },
];

const ProjectTemplateSchema = new Schema<IProjectTemplate>(
  {
    phases: {
      type: [
        new Schema<IProjectTemplatePhase>(
          {
            name: { type: String, required: true, trim: true },
            weight: { type: Number, min: 0, max: 1000, default: 1 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

ProjectTemplateSchema.plugin(tenantPlugin);

const ProjectTemplate: Model<IProjectTemplate> =
  models.ProjectTemplate || model<IProjectTemplate>("ProjectTemplate", ProjectTemplateSchema);

export default ProjectTemplate;

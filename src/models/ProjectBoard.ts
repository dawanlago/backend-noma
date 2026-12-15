import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

export interface IBoardStage {
  _id: Types.ObjectId;
  name: string;
  /** Etapa de entrega: mover para ela conclui o projeto. */
  done: boolean;
}

/** Etapas (colunas) do quadro de projetos da empresa. Um documento por empresa. */
export interface IProjectBoard extends Document {
  _id: Types.ObjectId;
  stages: Types.DocumentArray<IBoardStage & Types.Subdocument>;
  /** Colunas da visão geral de demandas (vazio = colunas padrão). */
  overviewColumns: Types.DocumentArray<IOverviewColumn & Types.Subdocument>;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

/** Coluna da visão geral: regra (kind + value) ou manual (taskIds na ordem). */
export interface IOverviewColumn {
  _id: Types.ObjectId;
  name: string;
  kind: string;
  value: string;
  taskIds: Types.ObjectId[];
}

const OverviewColumnSchema = new Schema<IOverviewColumn>({
  name: { type: String, required: true, trim: true, maxlength: 40 },
  kind: { type: String, required: true },
  value: { type: String, default: "" },
  taskIds: { type: [Schema.Types.ObjectId], default: [] },
});

const StageSchema = new Schema<IBoardStage>({
  name: { type: String, required: true, trim: true },
  done: { type: Boolean, default: false },
});

const ProjectBoardSchema = new Schema<IProjectBoard>(
  { stages: { type: [StageSchema], default: [] }, overviewColumns: { type: [OverviewColumnSchema], default: [] } },
  { timestamps: true },
);

ProjectBoardSchema.plugin(tenantPlugin);

const ProjectBoard: Model<IProjectBoard> = models.ProjectBoard || model<IProjectBoard>("ProjectBoard", ProjectBoardSchema);

export default ProjectBoard;

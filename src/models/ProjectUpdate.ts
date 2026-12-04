import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

/** Atualização do dia de um projeto (ou de uma demanda dele): o que foi feito, travas e próximos passos. */
export interface IProjectUpdate extends Document {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  taskId?: Types.ObjectId;
  userId: Types.ObjectId;
  /** Nome copiado do autor no momento da publicação. */
  userName: string;
  text: string;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ProjectUpdateSchema = new Schema<IProjectUpdate>(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    userName: { type: String, trim: true, default: "" },
    text: { type: String, required: true, trim: true, maxlength: 5000 },
  },
  { timestamps: true },
);

ProjectUpdateSchema.index({ projectId: 1, taskId: 1, createdAt: -1 });

ProjectUpdateSchema.plugin(tenantPlugin);

const ProjectUpdate: Model<IProjectUpdate> = models.ProjectUpdate || model<IProjectUpdate>("ProjectUpdate", ProjectUpdateSchema);

export default ProjectUpdate;

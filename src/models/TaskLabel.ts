import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { TASK_LABEL_COLORS, type TaskLabelColor } from "../lib/taskLabels";

/** Etiqueta personalizável das demandas dos projetos (da empresa; cor de uma paleta fixa). */
export interface ITaskLabel extends Document {
  _id: Types.ObjectId;
  name: string;
  color: TaskLabelColor;
  createdBy?: Types.ObjectId;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const TaskLabelSchema = new Schema<ITaskLabel>(
  {
    name: { type: String, required: true, trim: true, maxlength: 40 },
    color: { type: String, enum: TASK_LABEL_COLORS, default: "tan" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

TaskLabelSchema.plugin(tenantPlugin);
TaskLabelSchema.index({ orgId: 1, name: 1 });

const TaskLabel: Model<ITaskLabel> = models.TaskLabel || model<ITaskLabel>("TaskLabel", TaskLabelSchema);

export default TaskLabel;

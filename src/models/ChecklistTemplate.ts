import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

/**
 * Modelo de checklist dos pareceres ("Usar modelo" / "Salvar como modelo").
 * Cada empresa ganha dois modelos padrão no primeiro acesso (`defaultKey`); excluir um padrão
 * só o esconde (`deletedAt`), para não voltar na próxima criação preguiçosa.
 */
export interface IChecklistTemplate extends Document {
  _id: Types.ObjectId;
  name: string;
  items: string[];
  /** Espaço sugerido (opcional): o modelo aparece primeiro para quem escreve nesse espaço. */
  spaceId?: Types.ObjectId;
  createdBy?: Types.ObjectId;
  defaultKey?: string;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ChecklistTemplateSchema = new Schema<IChecklistTemplate>(
  {
    name: { type: String, required: true, trim: true },
    items: { type: [String], default: [] },
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    defaultKey: { type: String },
    deletedAt: { type: Date },
  },
  { timestamps: true },
);

// Um modelo padrão de cada tipo por empresa (evita duplicar na criação preguiçosa).
ChecklistTemplateSchema.index({ orgId: 1, defaultKey: 1 }, { unique: true, partialFilterExpression: { defaultKey: { $exists: true } } });

ChecklistTemplateSchema.plugin(tenantPlugin);

const ChecklistTemplate: Model<IChecklistTemplate> = models.ChecklistTemplate || model<IChecklistTemplate>("ChecklistTemplate", ChecklistTemplateSchema);

export default ChecklistTemplate;

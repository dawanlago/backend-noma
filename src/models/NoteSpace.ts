import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

export type NoteSpaceMode = "producao" | "comercial";

/**
 * Espaço de notas (grupo de pessoas). Uma nota com `shared` fica visível a todos os membros
 * do espaço dela. Cada empresa ganha dois espaços padrão (Produção e Comercial) no primeiro acesso.
 */
export interface INoteSpace extends Document {
  _id: Types.ObjectId;
  name: string;
  memberIds: Types.ObjectId[];
  /**
   * Espaços padrão: todos que já foram considerados para entrar. Quem chega na empresa depois
   * entra sozinho; quem um admin tirou do espaço continua aqui e não volta.
   */
  knownIds: Types.ObjectId[];
  /** Espaços padrão: a qual área pertencem (os personalizados não têm). */
  mode?: NoteSpaceMode;
  /** Quem criou (os padrão não têm): pode gerenciar os membros, além dos admins. */
  createdBy?: Types.ObjectId;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const NoteSpaceSchema = new Schema<INoteSpace>(
  {
    name: { type: String, required: true, trim: true },
    memberIds: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    knownIds: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [], select: false },
    mode: { type: String, enum: ["producao", "comercial"] },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    order: { type: Number, default: 0 },
  },
  { timestamps: true },
);

NoteSpaceSchema.index({ memberIds: 1 });
// Um espaço padrão de cada área por empresa (evita duplicar na criação preguiçosa).
NoteSpaceSchema.index({ orgId: 1, mode: 1 }, { unique: true, partialFilterExpression: { mode: { $exists: true } } });

NoteSpaceSchema.plugin(tenantPlugin);

const NoteSpace: Model<INoteSpace> = models.NoteSpace || model<INoteSpace>("NoteSpace", NoteSpaceSchema);

export default NoteSpace;

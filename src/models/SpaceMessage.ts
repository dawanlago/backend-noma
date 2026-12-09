import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import type { RefType } from "../lib/noteRefs";

/**
 * Mensagem curta na "Conversa" de um espaço de notas (sem título, formato chat).
 * Fica fora da coleção de notas para não aparecer na lista de notas/pareceres nem no histórico.
 * `system` = aviso automático (ex.: demanda concluída), com o registro de origem em `meta`.
 */
export interface ISpaceMessage extends Document {
  _id: Types.ObjectId;
  spaceId: Types.ObjectId;
  /** Vazio nas mensagens automáticas. */
  authorId?: Types.ObjectId;
  kind: "message" | "system";
  /** Markdown simples; menções "@" viram links (ver lib/noteRefs). */
  text: string;
  refs: { type: RefType; id: Types.ObjectId }[];
  meta?: { taskId?: Types.ObjectId; projectId?: Types.ObjectId; link?: string };
  createdAt: Date;
  updatedAt: Date;
}

const SpaceMessageSchema = new Schema<ISpaceMessage>(
  {
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace", required: true },
    authorId: { type: Schema.Types.ObjectId, ref: "User" },
    kind: { type: String, enum: ["message", "system"], default: "message" },
    text: { type: String, required: true, trim: true, maxlength: 4000 },
    refs: {
      type: [new Schema({ type: { type: String, required: true }, id: { type: Schema.Types.ObjectId, required: true } }, { _id: false })],
      default: [],
    },
    meta: {
      taskId: { type: Schema.Types.ObjectId, ref: "Task" },
      projectId: { type: Schema.Types.ObjectId, ref: "Project" },
      link: { type: String, trim: true },
    },
  },
  { timestamps: true },
);

SpaceMessageSchema.index({ spaceId: 1, createdAt: -1 });
SpaceMessageSchema.index({ "refs.id": 1 });

SpaceMessageSchema.plugin(tenantPlugin);

const SpaceMessage: Model<ISpaceMessage> = models.SpaceMessage || model<ISpaceMessage>("SpaceMessage", SpaceMessageSchema);

export default SpaceMessage;

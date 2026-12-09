import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

/** Link público (somente leitura) de um roteiro salvo (um por documento): /r/<token>. */
export interface IScriptLink extends Document {
  _id: Types.ObjectId;
  token: string;
  documentId: Types.ObjectId;
  ownerId: Types.ObjectId;
  isActive: boolean;
  /** Esconde as observações (das cenas e gerais) de quem abre o link. */
  hideNotes: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ScriptLinkSchema = new Schema<IScriptLink>(
  {
    token: { type: String, required: true, unique: true },
    documentId: { type: Schema.Types.ObjectId, ref: "ToolDocument", required: true, unique: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    isActive: { type: Boolean, default: true },
    hideNotes: { type: Boolean, default: false },
  },
  { timestamps: true },
);

ScriptLinkSchema.plugin(tenantPlugin);

const ScriptLink: Model<IScriptLink> = models.ScriptLink || model<IScriptLink>("ScriptLink", ScriptLinkSchema);

export default ScriptLink;

import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import type { ToolKey } from "../types";

/** Documentos salvos das ferramentas (propostas, contratos, orçamentos, briefings e roteiros). */
export interface IToolDocument extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  tool: ToolKey;
  title: string;
  data: Record<string, unknown>;
  /** Pessoas da empresa com acesso a este documento (roteiros): ver ou editar. */
  sharedWith: { userId: Types.ObjectId; level: "view" | "edit" }[];
  /** Modelo de proposta: fica na aba Modelos, visível para a equipe, e não conta como proposta. */
  isTemplate?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ToolDocumentSchema = new Schema<IToolDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    tool: { type: String, enum: ["proposal", "contract", "budget", "briefing", "script"], required: true },
    title: { type: String, trim: true, default: "Sem título" },
    data: { type: Schema.Types.Mixed, default: {} },
    isTemplate: { type: Boolean, default: false },
    sharedWith: {
      type: [
        new Schema(
          {
            userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
            level: { type: String, enum: ["view", "edit"], default: "view" },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true, minimize: false },
);

ToolDocumentSchema.index({ ownerId: 1, tool: 1, updatedAt: -1 });
ToolDocumentSchema.index({ "sharedWith.userId": 1, tool: 1 });

ToolDocumentSchema.plugin(tenantPlugin);

const ToolDocument: Model<IToolDocument> =
  models.ToolDocument || model<IToolDocument>("ToolDocument", ToolDocumentSchema);

export default ToolDocument;

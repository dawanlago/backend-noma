import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

export type NotePermission = "view" | "edit";

export interface INoteShare {
  userId: Types.ObjectId;
  /** "view" = só leitura; "edit" = pode editar título e texto. */
  permission: NotePermission;
}

/** Demanda que o Claude encontrou na ata (cache da última extração). */
export interface INoteDemand {
  _id: Types.ObjectId;
  title: string;
  /** Trecho da anotação que originou a demanda. */
  context: string;
  /** Nome citado na ata (pode não ser um usuário do sistema). */
  responsible: string;
  /** YYYY-MM-DD ou vazio. */
  dueDate: string;
  priority: "baixa" | "media" | "alta";
  confidence: "baixa" | "media" | "alta";
  /** Usuário da empresa que bate com o responsável citado (sugestão para cadastrar). */
  ownerId?: Types.ObjectId;
  /** Atividade criada a partir da demanda (vazio = ainda não cadastrada). */
  taskId?: Types.ObjectId;
  registeredAt?: Date;
}

/** Anotação livre. Sem grupo, aparece em "Anotações sem grupo". */
export interface INote extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  groupId?: Types.ObjectId;
  title: string;
  /** Markdown (as anotações antigas em texto puro abrem como Markdown). */
  content: string;
  /** Revisão do título/texto: cada edição soma 1 (trava otimista contra edição simultânea). */
  rev: number;
  order: number;
  /** Usuários com acesso à anotação e a permissão de cada um. */
  shares: INoteShare[];
  /** Demandas extraídas da anotação (as já cadastradas ficam marcadas com a atividade). */
  demands: INoteDemand[];
  demandsExtractedAt?: Date;
  /** Revisão do texto quando as demandas foram extraídas (para avisar que o texto mudou). */
  demandsRev?: number;
  demandsMode?: "local" | "ai";
  createdAt: Date;
  updatedAt: Date;
}

const NoteSchema = new Schema<INote>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    groupId: { type: Schema.Types.ObjectId, ref: "NoteGroup" },
    title: { type: String, trim: true, default: "Sem título" },
    content: { type: String, default: "" },
    rev: { type: Number, default: 0 },
    order: { type: Number, default: 0 },
    shares: {
      type: [
        new Schema<INoteShare>(
          {
            userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
            permission: { type: String, enum: ["view", "edit"], default: "view" },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    demands: {
      type: [
        new Schema<INoteDemand>({
          title: { type: String, trim: true, required: true },
          context: { type: String, default: "" },
          responsible: { type: String, trim: true, default: "" },
          dueDate: { type: String, trim: true, default: "" },
          priority: { type: String, enum: ["baixa", "media", "alta"], default: "media" },
          confidence: { type: String, enum: ["baixa", "media", "alta"], default: "media" },
          ownerId: { type: Schema.Types.ObjectId, ref: "User" },
          taskId: { type: Schema.Types.ObjectId, ref: "Task" },
          registeredAt: { type: Date },
        }),
      ],
      default: [],
    },
    demandsExtractedAt: { type: Date },
    demandsRev: { type: Number },
    /** Como a última lista foi lida: "local" (regras, sem custo) ou "ai" (Claude). */
    demandsMode: { type: String, enum: ["local", "ai"] },
  },
  { timestamps: true },
);

NoteSchema.index({ ownerId: 1, groupId: 1, order: 1 });
NoteSchema.index({ "shares.userId": 1 });

NoteSchema.plugin(tenantPlugin);

const Note: Model<INote> = models.Note || model<INote>("Note", NoteSchema);

export default Note;

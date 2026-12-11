import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import type { RefType } from "../lib/noteRefs";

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

/** "documento" = página de documento (texto longo e/ou arquivo anexado). */
export type NoteKind = "nota" | "parecer" | "documento";

/** Item do checklist de um parecer. */
export interface INoteChecklistItem {
  _id: Types.ObjectId;
  text: string;
  done: boolean;
  /** Item ligado a uma demanda (e opcionalmente a uma etapa dela): marcar aqui marca lá. */
  taskId?: Types.ObjectId;
  stepId?: Types.ObjectId;
}

/** Registros a que a nota se refere (opcional). */
export interface INoteLinks {
  projectId?: Types.ObjectId;
  contactId?: Types.ObjectId;
  taskId?: Types.ObjectId;
  leadId?: Types.ObjectId;
  /** Demandas em aberto mencionadas no parecer (o `taskId` acima continua por compatibilidade). */
  taskIds?: Types.ObjectId[];
  /** Negociações (CRM) mencionadas na nota/parecer do espaço Comercial. */
  leadIds?: Types.ObjectId[];
}

export interface INoteAttachment {
  name: string;
  url: string;
}

/** Detalhes extras do parecer ("Mais detalhes"). */
export interface INoteReview {
  result: string;
  steps: string;
  nextStep: string;
}

/** Anotação livre ("nota") ou avaliação formal ("parecer"), opcionalmente num espaço. */
export interface INote extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  groupId?: Types.ObjectId;
  kind: NoteKind;
  /** Espaço (grupo de pessoas) da nota. */
  spaceId?: Types.ObjectId;
  /** Compartilhada com os membros do espaço. */
  shared: boolean;
  checklist: INoteChecklistItem[];
  /** Marcar um item do checklist marca a etapa de mesmo texto nas demandas mencionadas (padrão: ligado). */
  syncSteps: boolean;
  review: INoteReview;
  links: INoteLinks;
  attachments: INoteAttachment[];
  /** Registros mencionados com "@" no texto (lidos do Markdown ao salvar; ver lib/noteRefs). */
  refs: { type: RefType; id: Types.ObjectId }[];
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
    kind: { type: String, enum: ["nota", "parecer", "documento"], default: "nota" },
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace" },
    shared: { type: Boolean, default: false },
    checklist: {
      type: [
        new Schema<INoteChecklistItem>({
          text: { type: String, trim: true, required: true },
          done: { type: Boolean, default: false },
          taskId: { type: Schema.Types.ObjectId, ref: "Task" },
          stepId: { type: Schema.Types.ObjectId },
        }),
      ],
      default: [],
    },
    syncSteps: { type: Boolean, default: true },
    review: {
      result: { type: String, default: "" },
      steps: { type: String, default: "" },
      nextStep: { type: String, default: "" },
    },
    links: {
      projectId: { type: Schema.Types.ObjectId, ref: "Project" },
      contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
      taskId: { type: Schema.Types.ObjectId, ref: "Task" },
      leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
      taskIds: { type: [{ type: Schema.Types.ObjectId, ref: "Task" }], default: undefined },
      leadIds: { type: [{ type: Schema.Types.ObjectId, ref: "Lead" }], default: undefined },
    },
    attachments: {
      type: [new Schema<INoteAttachment>({ name: { type: String, trim: true, default: "" }, url: { type: String, trim: true, default: "" } }, { _id: false })],
      default: [],
    },
    refs: {
      type: [new Schema({ type: { type: String, required: true }, id: { type: Schema.Types.ObjectId, required: true } }, { _id: false })],
      default: [],
    },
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
NoteSchema.index({ spaceId: 1, shared: 1, createdAt: -1 });
NoteSchema.index({ kind: 1, createdAt: -1 });
NoteSchema.index({ "links.taskIds": 1 });
NoteSchema.index({ "links.leadIds": 1 });
NoteSchema.index({ "refs.id": 1 });
NoteSchema.index({ "links.contactId": 1 });
NoteSchema.index({ "links.projectId": 1 });

NoteSchema.plugin(tenantPlugin);

const Note: Model<INote> = models.Note || model<INote>("Note", NoteSchema);

export default Note;

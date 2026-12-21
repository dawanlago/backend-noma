import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { FileEntrySchema, type IFileEntry } from "./fileEntry";
import { syncStatusFields } from "../lib/taskAtomic";

export type TaskStatus = "todo" | "doing" | "done";

/** Comentário de uma atividade/demanda (quem e quando ficam gravados). */
export interface ITaskComment {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  userName: string;
  text: string;
  at: Date;
}

/** Etapa (checklist) de uma demanda: marcar não conclui a demanda. */
export interface ITaskStep {
  _id: Types.ObjectId;
  text: string;
  done: boolean;
  doneAt?: Date;
  doneBy?: Types.ObjectId;
  doneByName?: string;
  /** Pessoa responsável pela etapa (mencionada) e prazo da etapa (YYYY-MM-DD). */
  assigneeId?: Types.ObjectId;
  dueDate?: string;
}

/** Registro de atividades da demanda (concluída, reaberta, pedido de alteração, mudança de etapa). */
export type TaskHistoryKind = "done" | "reopened" | "change_request" | "phase";
export interface ITaskHistory {
  kind: TaskHistoryKind;
  text: string;
  userId?: Types.ObjectId;
  userName: string;
  at: Date;
}

/**
 * Atividade/compromisso: aparece no checklist e, com data, na Agenda.
 * Pode estar ligado a uma negociação.
 */
export interface ITask extends Document {
  _id: Types.ObjectId;
  /** Responsável principal (acesso, Google Agenda e lembretes). */
  ownerId: Types.ObjectId;
  /** Membros mencionados na atividade: também a enxergam nas próprias listas. */
  assigneeIds: Types.ObjectId[];
  comments: Types.DocumentArray<ITaskComment & Types.Subdocument>;
  /** Etapas da demanda (checklist). */
  steps: Types.DocumentArray<ITaskStep & Types.Subdocument>;
  title: string;
  /** Tipo (lista de opções `taskType`: reunião, ligação, e-mail, follow-up ou personalizado). */
  type: string;
  /** YYYY-MM-DD (opcional). */
  dueDate: string;
  /** HH:MM (opcional; compromissos da agenda). */
  time: string;
  status: TaskStatus;
  done: boolean;
  doneAt?: Date;
  leadId?: Types.ObjectId;
  /** Demanda de um projeto (e a etapa dele). */
  projectId?: Types.ObjectId;
  phaseId?: Types.ObjectId;
  /** Ordem manual da demanda na coluna (etapa) da página do projeto. */
  boardPosition?: number;
  notes: string;
  /** Duração em minutos (compromissos com hora). */
  duration: number;
  /** Evento correspondente no Google Agenda do responsável. */
  googleEventId: string;
  /** Etag do evento na última vez que o Noma escreveu/leu (evita reaplicar a própria alteração). */
  googleEtag: string;
  /** Evento apagado no Google: o Noma não recria (sincronização desligada para esta atividade). */
  googleDetached: boolean;
  /** Empresa (preenchida pelo tenantPlugin). */
  orgId?: Types.ObjectId;
  /** Quando o lembrete já foi enviado (não repete). */
  remindedAt?: Date;
  /** Cartão de demanda (projetos): ver lib/taskFields. */
  deliveryType: string;
  format: string;
  materialsUrl: string;
  referenceUrl: string;
  adjustmentRounds: number;
  customFields: { label: string; value: string }[];
  attachments: { name: string; url: string }[];
  /** Arquivos enviados e links (Google Apresentações, Drive...) da demanda. */
  files: Types.DocumentArray<IFileEntry & Types.Subdocument>;
  useStandardCard: boolean;
  /** Roteiro ligado à demanda (ferramenta Roteiros). */
  scriptId?: Types.ObjectId;
  /** Demanda salva como modelo: aparece em "Usar modelo" ao criar demandas nos projetos. */
  isTemplate: boolean;
  /** Etiquetas personalizáveis (TaskLabel) da demanda. */
  labelIds: Types.ObjectId[];
  /** Demanda: entrou na ilha de edição (YYYY-MM-DD) e dificuldade estimada (0 = sem nota, 1 a 5 estrelas). */
  editStartDate: string;
  difficulty: number;
  /** Cliente da demanda em texto livre (vazio = cliente do projeto). */
  clientName: string;
  /** Quatro links fixos da demanda. */
  videosUrl: string;
  scriptUrl: string;
  briefingUrl: string;
  finalUrl: string;
  /** Atividade ligada a um projeto que NÃO aparece no quadro do projeto (colunas, progresso e visão geral). */
  hiddenFromProjectBoard: boolean;
  /** Espaço que recebe "✅ fulano concluiu..." desta atividade (vazio = o do projeto; `completionSpaceOff` = não publicar). */
  completionSpaceId?: Types.ObjectId;
  completionSpaceOff: boolean;
  /** Pedido de alteração aberto (sai quando a demanda é concluída). */
  changeRequestOpen: boolean;
  changeRequestAt?: Date;
  history: ITaskHistory[];
  createdAt: Date;
  updatedAt: Date;
}

const CommentSchema = new Schema<ITaskComment>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  userName: { type: String, trim: true, default: "" },
  text: { type: String, required: true, trim: true, maxlength: 5000 },
  at: { type: Date, default: () => new Date() },
});

const StepSchema = new Schema<ITaskStep>({
  text: { type: String, required: true, trim: true, maxlength: 300 },
  done: { type: Boolean, default: false },
  doneAt: { type: Date },
  doneBy: { type: Schema.Types.ObjectId, ref: "User" },
  doneByName: { type: String, trim: true, default: "" },
  assigneeId: { type: Schema.Types.ObjectId, ref: "User" },
  dueDate: { type: String, trim: true, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ },
});

const TaskSchema = new Schema<ITask>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    assigneeIds: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    comments: { type: [CommentSchema], default: [] },
    steps: { type: [StepSchema], default: [] },
    title: { type: String, required: true, trim: true },
    type: { type: String, trim: true, default: "" },
    dueDate: { type: String, trim: true, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ },
    time: { type: String, trim: true, default: "", match: /^(\d{2}:\d{2})?$/ },
    status: { type: String, enum: ["todo", "doing", "done"], default: "todo" },
    done: { type: Boolean, default: false },
    doneAt: { type: Date },
    leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
    projectId: { type: Schema.Types.ObjectId, ref: "Project" },
    phaseId: { type: Schema.Types.ObjectId },
    boardPosition: { type: Number },
    notes: { type: String, default: "" },
    duration: { type: Number, default: 60, min: 5, max: 1440 },
    googleEventId: { type: String, default: "" },
    googleEtag: { type: String, default: "" },
    googleDetached: { type: Boolean, default: false },
    remindedAt: { type: Date },
    deliveryType: { type: String, trim: true, default: "" },
    format: { type: String, trim: true, default: "" },
    materialsUrl: { type: String, trim: true, default: "" },
    referenceUrl: { type: String, trim: true, default: "" },
    adjustmentRounds: { type: Number, min: 0, max: 99, default: 0 },
    customFields: {
      type: [new Schema({ label: { type: String, trim: true, required: true }, value: { type: String, default: "" } }, { _id: false })],
      default: [],
    },
    attachments: {
      type: [new Schema({ name: { type: String, trim: true, required: true }, url: { type: String, trim: true, default: "" } }, { _id: false })],
      default: [],
    },
    files: { type: [FileEntrySchema], default: [] },
    useStandardCard: { type: Boolean, default: true },
    scriptId: { type: Schema.Types.ObjectId, ref: "ToolDocument" },
    isTemplate: { type: Boolean, default: false },
    labelIds: { type: [{ type: Schema.Types.ObjectId, ref: "TaskLabel" }], default: [] },
    editStartDate: { type: String, trim: true, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ },
    difficulty: { type: Number, min: 0, max: 5, default: 0 },
    clientName: { type: String, trim: true, default: "" },
    videosUrl: { type: String, trim: true, default: "" },
    scriptUrl: { type: String, trim: true, default: "" },
    briefingUrl: { type: String, trim: true, default: "" },
    finalUrl: { type: String, trim: true, default: "" },
    hiddenFromProjectBoard: { type: Boolean, default: false },
    completionSpaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace" },
    completionSpaceOff: { type: Boolean, default: false },
    changeRequestOpen: { type: Boolean, default: false },
    changeRequestAt: { type: Date },
    history: {
      type: [
        new Schema(
          {
            kind: { type: String, enum: ["done", "reopened", "change_request", "phase"], required: true },
            text: { type: String, trim: true, default: "", maxlength: 500 },
            userId: { type: Schema.Types.ObjectId, ref: "User" },
            userName: { type: String, trim: true, default: "" },
            at: { type: Date, default: () => new Date() },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

TaskSchema.pre("save", function syncStatus() {
  // `status` e `done` andam juntos: marcar como feito no checklist conclui o compromisso e vice-versa.
  syncStatusFields(this);
});

TaskSchema.index({ ownerId: 1, done: 1, dueDate: 1 });
TaskSchema.index({ leadId: 1 });
TaskSchema.index({ assigneeIds: 1, done: 1 });
TaskSchema.index({ projectId: 1, phaseId: 1 });
TaskSchema.index({ "steps.assigneeId": 1 });
TaskSchema.index({ ownerId: 1, googleEventId: 1 });

TaskSchema.plugin(tenantPlugin);

const Task: Model<ITask> = models.Task || model<ITask>("Task", TaskSchema);

export default Task;

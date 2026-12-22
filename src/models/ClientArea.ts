import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import {
  APPROVAL_KINDS,
  CHANGE_PARTS,
  STAGE_KINDS,
  type ApprovalKind,
  type ApprovalState,
  type StageKind,
  DECISION_STATUSES,
  DELIVERY_STATUSES,
  MEETING_TASK_KINDS,
  MEETING_TASK_OWNERS,
  RECORDING_STATUSES,
  SCRIPT_STATUSES,
  type ChangePart,
  type DecisionStatus,
  type DeliveryStatus,
  type MeetingTaskKind,
  type MeetingTaskOwner,
  type RecordingStatus,
  type ScriptStatus,
} from "../lib/clientArea";

/*
 * Área do cliente (/cliente/<token>): portal do cliente com vídeos, roteiros, gravações,
 * atas, entregas e combinados. Um registro por cliente (contato e/ou empresa da base).
 * Os vídeos são as demandas (Task) dos projetos do cliente; o resto mora nas coleções abaixo.
 */

const DATE = { type: String, trim: true, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ };
const TIME = { type: String, trim: true, default: "", match: /^(\d{2}:\d{2})?$/ };

export interface IClientMaterial {
  _id: Types.ObjectId;
  title: string;
  description: string;
  status: "pending" | "received";
  files: { _id: Types.ObjectId; name: string; url: string; at: Date }[];
  sentAt?: Date;
  receivedAt?: Date;
}

export interface IClientVideoStage {
  _id: Types.ObjectId;
  name: string;
  /** Etapa em que a vez é do cliente. */
  clientTurn: boolean;
  /** Etapa dos projetos ligada a esta (pelo nome); mover o cartão move a demanda. */
  phaseName: string;
  /** Sinal automático antigo (roteiro, gravação, edição, revisão, entregue). */
  kind: StageKind | "";
  /** Etapa extra: só nos vídeos que a escolherem. */
  optional: boolean;
}

/** Cartão do quadro da área: etapas próprias do vídeo e a colocação manual. */
export interface IClientVideoCard {
  taskId: Types.ObjectId;
  /** Etapas deste vídeo (vazio = as que valem para todos). */
  stageIds: Types.ObjectId[];
  stageId?: Types.ObjectId;
  autoStageId?: Types.ObjectId;
  movedAt?: Date;
}

export interface IClientArea extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  name: string;
  /** Sigla do cliente (ex.: "CE"), usada nos códigos dos vídeos. */
  sigla: string;
  contactId?: Types.ObjectId;
  companyId?: Types.ObjectId;
  /** Projetos do cliente (vazio = todos os projetos do contato/empresa). */
  projectIds: Types.ObjectId[];
  /** Demandas que não aparecem como vídeo na área. */
  hiddenTaskIds: Types.ObjectId[];
  /** Link mágico; desativar ou trocar invalida o anterior. */
  token: string;
  isActive: boolean;
  plan: { name: string; videosPerMonth: number; validity: string; deliveryDeadline: string; extraInfo: string };
  teamContacts: { _id: Types.ObjectId; role: string; name: string; phone: string; email: string }[];
  materials: Types.DocumentArray<IClientMaterial & Types.Subdocument>;
  /** Etapas dos vídeos/entregas (vazio = padrão, criado na primeira leitura). */
  videoStages: Types.DocumentArray<IClientVideoStage & Types.Subdocument>;
  videoCards: IClientVideoCard[];
  /** Capa do portal (imagem) e datas do trabalho: início e entrega (AAAA-MM-DD). */
  cover?: string;
  startDate?: string;
  deliveryDate?: string;
  /** Observações internas: nunca vão para o link do cliente. */
  internalNotes: string;
  lastVisitAt?: Date;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientAreaSchema = new Schema<IClientArea>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    sigla: { type: String, trim: true, default: "", maxlength: 12 },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
    companyId: { type: Schema.Types.ObjectId, ref: "Company" },
    projectIds: { type: [{ type: Schema.Types.ObjectId, ref: "Project" }], default: [] },
    hiddenTaskIds: { type: [{ type: Schema.Types.ObjectId, ref: "Task" }], default: [] },
    token: { type: String, required: true, unique: true },
    isActive: { type: Boolean, default: true },
    plan: {
      name: { type: String, trim: true, default: "", maxlength: 160 },
      videosPerMonth: { type: Number, min: 0, max: 999, default: 0 },
      validity: { type: String, trim: true, default: "", maxlength: 160 },
      deliveryDeadline: { type: String, trim: true, default: "", maxlength: 160 },
      extraInfo: { type: String, trim: true, default: "", maxlength: 4000 },
    },
    teamContacts: {
      type: [
        new Schema({
          role: { type: String, trim: true, default: "", maxlength: 80 },
          name: { type: String, trim: true, default: "", maxlength: 120 },
          phone: { type: String, trim: true, default: "", maxlength: 40 },
          email: { type: String, trim: true, default: "", maxlength: 160 },
        }),
      ],
      default: [],
    },
    materials: {
      type: [
        new Schema<IClientMaterial>({
          title: { type: String, required: true, trim: true, maxlength: 160 },
          description: { type: String, trim: true, default: "", maxlength: 1000 },
          status: { type: String, enum: ["pending", "received"], default: "pending" },
          files: {
            type: [
              new Schema({
                name: { type: String, trim: true, default: "", maxlength: 200 },
                url: { type: String, trim: true, required: true, maxlength: 2048 },
                at: { type: Date, default: () => new Date() },
              }),
            ],
            default: [],
          },
          sentAt: { type: Date },
          receivedAt: { type: Date },
        }),
      ],
      default: [],
    },
    videoStages: {
      type: [
        new Schema<IClientVideoStage>({
          name: { type: String, required: true, trim: true, maxlength: 60 },
          clientTurn: { type: Boolean, default: false },
          phaseName: { type: String, trim: true, default: "", maxlength: 120 },
          kind: { type: String, enum: [...STAGE_KINDS, ""], default: "" },
          optional: { type: Boolean, default: false },
        }),
      ],
      default: [],
    },
    videoCards: {
      type: [
        new Schema<IClientVideoCard>(
          {
            taskId: { type: Schema.Types.ObjectId, ref: "Task", required: true },
            stageIds: { type: [Schema.Types.ObjectId], default: [] },
            stageId: { type: Schema.Types.ObjectId },
            autoStageId: { type: Schema.Types.ObjectId },
            movedAt: { type: Date },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    cover: { type: String, trim: true, default: "", maxlength: 2048 },
    startDate: { type: String, default: "" },
    deliveryDate: { type: String, default: "" },
    internalNotes: { type: String, default: "", maxlength: 20000 },
    lastVisitAt: { type: Date },
  },
  { timestamps: true },
);
ClientAreaSchema.plugin(tenantPlugin);

export const ClientArea: Model<IClientArea> = models.ClientArea || model<IClientArea>("ClientArea", ClientAreaSchema);

/* ------------------------------ Roteiros ------------------------------ */

export interface IClientScript extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  /** Roteiro da ferramenta Roteiros (opcional). */
  scriptId?: Types.ObjectId;
  /** Demanda (vídeo) do roteiro. */
  taskId?: Types.ObjectId;
  code: string;
  title: string;
  /** Estrutura personalizada (quando não há roteiro da base, ou como complemento). */
  sections: { _id: Types.ObjectId; title: string; text: string }[];
  status: ScriptStatus;
  requests: { _id: Types.ObjectId; part: ChangePart; text: string; from: "client" | "team"; authorName: string; at: Date }[];
  approvedAt?: Date;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientScriptSchema = new Schema<IClientScript>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    scriptId: { type: Schema.Types.ObjectId, ref: "ToolDocument" },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    code: { type: String, trim: true, default: "", maxlength: 40 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    sections: {
      type: [new Schema({ title: { type: String, trim: true, default: "", maxlength: 120 }, text: { type: String, default: "", maxlength: 20000 } })],
      default: [],
    },
    status: { type: String, enum: SCRIPT_STATUSES, default: "elaboracao" },
    requests: {
      type: [
        new Schema({
          part: { type: String, enum: CHANGE_PARTS, default: "geral" },
          text: { type: String, required: true, trim: true, maxlength: 4000 },
          from: { type: String, enum: ["client", "team"], default: "client" },
          authorName: { type: String, trim: true, default: "" },
          at: { type: Date, default: () => new Date() },
        }),
      ],
      default: [],
    },
    approvedAt: { type: Date },
  },
  { timestamps: true },
);
ClientScriptSchema.plugin(tenantPlugin);

export const ClientScript: Model<IClientScript> = models.ClientScript || model<IClientScript>("ClientScript", ClientScriptSchema);

/* ------------------------------ Gravações ------------------------------ */

export interface IClientRecording extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  title: string;
  date: string;
  time: string;
  location: string;
  status: RecordingStatus;
  /** Vídeos (demandas) gravados nesse dia. */
  taskIds: Types.ObjectId[];
  /** Roteiros do dia (além dos ligados às demandas). */
  scriptIds: Types.ObjectId[];
  history: { _id: Types.ObjectId; status: RecordingStatus; note: string; at: Date; by: "client" | "team" }[];
  rescheduleRequest?: { date: string; time: string; reason: string; at: Date };
  teamReply: string;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientRecordingSchema = new Schema<IClientRecording>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    date: { ...DATE, required: true },
    time: TIME,
    location: { type: String, trim: true, default: "", maxlength: 300 },
    status: { type: String, enum: RECORDING_STATUSES, default: "agendada" },
    taskIds: { type: [{ type: Schema.Types.ObjectId, ref: "Task" }], default: [] },
    scriptIds: { type: [{ type: Schema.Types.ObjectId, ref: "ClientScript" }], default: [] },
    history: {
      type: [
        new Schema({
          status: { type: String, enum: RECORDING_STATUSES, required: true },
          note: { type: String, trim: true, default: "", maxlength: 1000 },
          at: { type: Date, default: () => new Date() },
          by: { type: String, enum: ["client", "team"], default: "team" },
        }),
      ],
      default: [],
    },
    rescheduleRequest: {
      type: new Schema(
        { date: DATE, time: TIME, reason: { type: String, trim: true, default: "", maxlength: 1000 }, at: { type: Date } },
        { _id: false },
      ),
      default: undefined,
    },
    teamReply: { type: String, trim: true, default: "", maxlength: 2000 },
  },
  { timestamps: true },
);
ClientRecordingSchema.plugin(tenantPlugin);

export const ClientRecording: Model<IClientRecording> =
  models.ClientRecording || model<IClientRecording>("ClientRecording", ClientRecordingSchema);

/* ------------------------------ Entregas ------------------------------ */

export interface IClientDelivery extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  taskId?: Types.ObjectId;
  title: string;
  version: number;
  /** Link do vídeo para assistir (YouTube, Vimeo, Drive ou arquivo). */
  videoUrl: string;
  /** Arquivo final (liberado só depois de aprovado). */
  downloadUrl: string;
  status: DeliveryStatus;
  comments: { _id: Types.ObjectId; seconds: number; text: string; at: Date }[];
  decidedAt?: Date;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientDeliverySchema = new Schema<IClientDelivery>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    version: { type: Number, min: 1, max: 99, default: 1 },
    videoUrl: { type: String, trim: true, default: "", maxlength: 2048 },
    downloadUrl: { type: String, trim: true, default: "", maxlength: 2048 },
    status: { type: String, enum: DELIVERY_STATUSES, default: "revisar" },
    comments: {
      type: [
        new Schema({
          seconds: { type: Number, min: 0, max: 86400, default: 0 },
          text: { type: String, required: true, trim: true, maxlength: 2000 },
          at: { type: Date, default: () => new Date() },
        }),
      ],
      default: [],
    },
    decidedAt: { type: Date },
  },
  { timestamps: true },
);
ClientDeliverySchema.plugin(tenantPlugin);

export const ClientDelivery: Model<IClientDelivery> =
  models.ClientDelivery || model<IClientDelivery>("ClientDelivery", ClientDeliverySchema);

/* ------------------------------ Reuniões (atas) ------------------------------ */

export interface IClientMeetingTask {
  _id: Types.ObjectId;
  text: string;
  owner: MeetingTaskOwner;
  kind: MeetingTaskKind;
  dueDate: string;
  done: boolean;
  doneAt?: Date;
}

export interface IClientMeeting extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  /** Anotação/ata interna de origem (opcional; o texto interno nunca vai ao cliente). */
  noteId?: Types.ObjectId;
  title: string;
  date: string;
  summary: string;
  decisions: { _id: Types.ObjectId; text: string; status: DecisionStatus }[];
  tasks: Types.DocumentArray<IClientMeetingTask & Types.Subdocument>;
  published: boolean;
  publishedAt?: Date;
  acknowledgedAt?: Date;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientMeetingSchema = new Schema<IClientMeeting>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    noteId: { type: Schema.Types.ObjectId, ref: "Note" },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    date: DATE,
    summary: { type: String, default: "", maxlength: 20000 },
    decisions: {
      type: [new Schema({ text: { type: String, required: true, trim: true, maxlength: 1000 }, status: { type: String, enum: DECISION_STATUSES, default: "alinhado" } })],
      default: [],
    },
    tasks: {
      type: [
        new Schema<IClientMeetingTask>({
          text: { type: String, required: true, trim: true, maxlength: 500 },
          owner: { type: String, enum: MEETING_TASK_OWNERS, default: "noma" },
          kind: { type: String, enum: MEETING_TASK_KINDS, default: "manual" },
          dueDate: DATE,
          done: { type: Boolean, default: false },
          doneAt: { type: Date },
        }),
      ],
      default: [],
    },
    published: { type: Boolean, default: false },
    publishedAt: { type: Date },
    acknowledgedAt: { type: Date },
  },
  { timestamps: true },
);
ClientMeetingSchema.plugin(tenantPlugin);

export const ClientMeeting: Model<IClientMeeting> = models.ClientMeeting || model<IClientMeeting>("ClientMeeting", ClientMeetingSchema);

/* ------------------------------ Mensagens e atividades ------------------------------ */

export interface IClientMessage extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  from: "client" | "team";
  text: string;
  authorName: string;
  /** Lida pela equipe (mensagens do cliente). */
  readAt?: Date;
  viaWhatsApp: boolean;
  orgId?: Types.ObjectId;
  createdAt: Date;
}

const ClientMessageSchema = new Schema<IClientMessage>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    from: { type: String, enum: ["client", "team"], required: true },
    text: { type: String, required: true, trim: true, maxlength: 4000 },
    authorName: { type: String, trim: true, default: "", maxlength: 120 },
    readAt: { type: Date },
    viaWhatsApp: { type: Boolean, default: false },
  },
  { timestamps: true },
);
ClientMessageSchema.plugin(tenantPlugin);

export const ClientMessage: Model<IClientMessage> = models.ClientMessage || model<IClientMessage>("ClientMessage", ClientMessageSchema);

/** Registro "Últimas atividades" (texto pensado para o cliente ler). */
export interface IClientActivity extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  text: string;
  kind: string;
  createdAt: Date;
}

const ClientActivitySchema = new Schema<IClientActivity>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    text: { type: String, required: true, trim: true, maxlength: 500 },
    kind: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);
ClientActivitySchema.plugin(tenantPlugin);

export const ClientActivity: Model<IClientActivity> =
  models.ClientActivity || model<IClientActivity>("ClientActivity", ClientActivitySchema);

/* ------------------------------ Materiais e imagens para aprovar ------------------------------ */

/** Material/arquivo ou imagem enviado pela equipe para o cliente aprovar (a partir do cartão do vídeo). */
export interface IClientApproval extends Document {
  _id: Types.ObjectId;
  areaId: Types.ObjectId;
  taskId?: Types.ObjectId;
  kind: ApprovalKind;
  title: string;
  note: string;
  url: string;
  status: ApprovalState;
  clientComment: string;
  sentByName: string;
  decidedAt?: Date;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ClientApprovalSchema = new Schema<IClientApproval>(
  {
    areaId: { type: Schema.Types.ObjectId, ref: "ClientArea", required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    kind: { type: String, enum: APPROVAL_KINDS, required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    note: { type: String, trim: true, default: "", maxlength: 2000 },
    url: { type: String, trim: true, required: true, maxlength: 2048 },
    status: { type: String, enum: ["aguardando", "aprovado", "ajustes"], default: "aguardando" },
    clientComment: { type: String, trim: true, default: "", maxlength: 4000 },
    sentByName: { type: String, trim: true, default: "", maxlength: 120 },
    decidedAt: { type: Date },
  },
  { timestamps: true },
);
ClientApprovalSchema.plugin(tenantPlugin);

export const ClientApproval: Model<IClientApproval> =
  models.ClientApproval || model<IClientApproval>("ClientApproval", ClientApprovalSchema);

import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { DURATION_UNITS, PROJECT_KINDS, computeEndDate, type DurationUnit, type ProjectKind } from "../lib/projectDuration";
import { RECURRENCES, type Recurrence } from "../lib/projectBoard";
import type { FinishNotice } from "../lib/finishNotice";
import { FileEntrySchema, type IFileEntry } from "./fileEntry";
import { STORED_SECTIONS, type ProjectSection } from "../lib/projectMemberAccess";

export const PROJECT_STATUSES = ["planejamento", "em_andamento", "pausado", "concluido", "cancelado"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Etapa do projeto (ordem = posição na lista). */
export interface IProjectPhase {
  _id: Types.ObjectId;
  name: string;
  /** Peso no progresso do projeto. */
  weight: number;
  /** % usado quando a etapa não tem tarefas (0 a 100). */
  manualProgress: number;
}

/**
 * Projeto (produção) de um cliente: liga a negociação ganha, a proposta e o briefing,
 * tem etapas com peso e as demandas são atividades (Task) com `projectId` e `phaseId`.
 */
export interface IProject extends Document {
  _id: Types.ObjectId;
  /** Responsável pelo projeto (também define o acesso "Só os meus"). */
  ownerId: Types.ObjectId;
  createdBy?: Types.ObjectId;
  /** Supervisão: acompanha o projeto e também o enxerga no acesso "Só os meus". */
  supervisorId?: Types.ObjectId;
  /** Equipe do projeto: também enxerga o projeto no acesso "Só os meus". */
  memberIds: Types.ObjectId[];
  name: string;
  contactId?: Types.ObjectId;
  companyId?: Types.ObjectId;
  /** Nome do cliente copiado para os cards e agrupamentos. */
  clientName: string;
  leadId?: Types.ObjectId;
  /** Proposta e briefing são documentos das ferramentas (ToolDocument). */
  proposalId?: Types.ObjectId;
  briefingId?: Types.ObjectId;
  /** Roteiro (ferramenta Roteiros, ToolDocument tool "script"). */
  scriptId?: Types.ObjectId;
  value: number;
  status: ProjectStatus;
  /** YYYY-MM-DD (opcional). */
  startDate: string;
  dueDate: string;
  /** Único (avulso) ou recorrente (contrato com duração). */
  kind: ProjectKind;
  /** Duração do projeto/contrato a partir do início (0 = não informada). */
  durationValue: number;
  durationUnit: DurationUnit;
  /** Fim calculado (início + duração, inclusivo). Vazio sem início ou duração. */
  endDate: string;
  phases: Types.DocumentArray<IProjectPhase & Types.Subdocument>;
  notes: string;
  /** Etapa (coluna) do quadro de projetos (ProjectBoard.stages). */
  boardStageId?: Types.ObjectId;
  /** Recorrência do cartão (none = sem recorrência) e renovação automática do contrato. */
  recurrence: Recurrence;
  autoRenew: boolean;
  /** Tipo de entrega (ex.: Reels) e formato (ex.: 9:16 · 30s), vindos do modelo do cartão. */
  deliveryType: string;
  format: string;
  /** Cartão oculto do quadro (ex.: cartão usado só como modelo). Continua na lista e no link. */
  hiddenFromBoard: boolean;
  /** Complexidade do projeto (1 a 5 estrelas; 0 = não informada). */
  complexity: number;
  /** Ordem manual do cartão dentro da coluna do quadro (menor = mais acima). */
  position?: number;
  /** Arquivado do quadro (cartões de etapa final; aparecem só com "Mostrar arquivados"). */
  archivedAt?: Date;
  /** Quando entrou na etapa de entrega (agrupa os cartões entregues por mês). */
  deliveredAt?: Date;
  completedAt?: Date;
  /** Espaço de notas que recebe "✅ fulano concluiu..." (vazio = Espaço Produção; `completionSpaceOff` = não avisar). */
  completionSpaceId?: Types.ObjectId;
  completionSpaceOff?: boolean;
  /** Arquivos enviados e links (Google Apresentações, Drive...) do projeto. */
  files: Types.DocumentArray<IFileEntry & Types.Subdocument>;
  /**
   * O que cada pessoa da equipe enxerga no projeto (lib/projectMemberAccess).
   * Sem entrada = tudo (comportamento padrão). Responsável, supervisão e admins sempre veem tudo.
   */
  memberAccess: { userId: Types.ObjectId; sections: ProjectSection[] }[];
  /** Capa do quadro (galeria e cartão), link https. */
  cover: string;
  /** Destino do cartão ao finalizar: "" = perguntar, "stay" = fica na etapa, ou o id de uma etapa. */
  finishPhaseId: string;
  /** Quem avisar ao concluir uma demanda e por onde (lib/finishNotice); sem valor = aviso padrão. */
  finishNotice?: FinishNotice;
  orgId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const PhaseSchema = new Schema<IProjectPhase>({
  name: { type: String, required: true, trim: true },
  weight: { type: Number, min: 0, max: 1000, default: 1 },
  manualProgress: { type: Number, min: 0, max: 100, default: 0 },
});

const DATE = { type: String, trim: true, default: "", match: /^(\d{4}-\d{2}-\d{2})?$/ };

const ProjectSchema = new Schema<IProject>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    supervisorId: { type: Schema.Types.ObjectId, ref: "User" },
    memberIds: { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    name: { type: String, required: true, trim: true },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
    companyId: { type: Schema.Types.ObjectId, ref: "Company" },
    clientName: { type: String, trim: true, default: "" },
    leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
    proposalId: { type: Schema.Types.ObjectId, ref: "ToolDocument" },
    briefingId: { type: Schema.Types.ObjectId, ref: "ToolDocument" },
    scriptId: { type: Schema.Types.ObjectId, ref: "ToolDocument" },
    value: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: PROJECT_STATUSES, default: "planejamento" },
    startDate: DATE,
    dueDate: DATE,
    kind: { type: String, enum: PROJECT_KINDS, default: "unico" },
    durationValue: { type: Number, min: 0, max: 3650, default: 0 },
    durationUnit: { type: String, enum: DURATION_UNITS, default: "meses" },
    endDate: DATE,
    phases: { type: [PhaseSchema], default: [] },
    notes: { type: String, default: "" },
    boardStageId: { type: Schema.Types.ObjectId },
    recurrence: { type: String, enum: RECURRENCES, default: "none" },
    autoRenew: { type: Boolean, default: false },
    deliveryType: { type: String, trim: true, default: "" },
    format: { type: String, trim: true, default: "" },
    hiddenFromBoard: { type: Boolean, default: false },
    complexity: { type: Number, min: 0, max: 5, default: 0 },
    position: { type: Number },
    archivedAt: { type: Date },
    deliveredAt: { type: Date },
    completedAt: { type: Date },
    completionSpaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace" },
    completionSpaceOff: { type: Boolean, default: false },
    files: { type: [FileEntrySchema], default: [] },
    memberAccess: {
      type: [
        new Schema(
          {
            userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
            sections: { type: [{ type: String, enum: STORED_SECTIONS }], default: [] },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    cover: { type: String, trim: true, default: "", maxlength: 2000 },
    finishNotice: { type: Schema.Types.Mixed },
    finishPhaseId: { type: String, trim: true, default: "", maxlength: 24 },
  },
  { timestamps: true },
);

ProjectSchema.pre("save", function syncDerived() {
  if (this.isNew && !this.createdBy) this.createdBy = this.ownerId;
  this.endDate = computeEndDate(this.startDate, this.durationValue, this.durationUnit);
  if (this.isModified("status")) this.completedAt = this.status === "concluido" ? this.completedAt || new Date() : undefined;
});

ProjectSchema.index({ ownerId: 1, status: 1 });
ProjectSchema.index({ supervisorId: 1 });
ProjectSchema.index({ memberIds: 1 });
ProjectSchema.index({ leadId: 1 });

ProjectSchema.plugin(tenantPlugin);

const Project: Model<IProject> = models.Project || model<IProject>("Project", ProjectSchema);

export default Project;

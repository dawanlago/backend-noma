import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { ALERT_AREAS, ALERT_CHANNELS, COMMERCIAL_EVENTS, OPERATIONAL_EVENTS, RULE_SCOPES, type AlertArea, type AlertChannel, type AlertEventType, type RuleScope } from "../lib/alerts/types";

/**
 * Aviso personalizado de uma pessoa num espaço: "quando <evento> <onde> [<etapa>], avisar <canais>".
 * Ex.: quando uma demanda do projeto X entrar em Aprovação interna, avisar no sistema e na conversa do espaço.
 */
export interface IAlertRule extends Document {
  _id: Types.ObjectId;
  orgId?: Types.ObjectId;
  userId: Types.ObjectId;
  spaceId: Types.ObjectId;
  area: AlertArea;
  event: AlertEventType;
  scope: RuleScope;
  projectId?: Types.ObjectId;
  taskId?: Types.ObjectId;
  funnelId?: Types.ObjectId;
  /** "Entrou em uma etapa": id da etapa (quando o projeto/funil foi escolhido) e o nome (para "todos"). */
  stageId?: string;
  stageName?: string;
  /** "Parada há dias": a partir de quantos dias. */
  days?: number;
  channels: AlertChannel[];
  enabled: boolean;
  /** A frase da regra, como foi mostrada na criação. */
  sentence: string;
  createdAt: Date;
  updatedAt: Date;
}

const AlertRuleSchema = new Schema<IAlertRule>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace", required: true },
    area: { type: String, enum: ALERT_AREAS, required: true },
    event: { type: String, enum: [...OPERATIONAL_EVENTS, ...COMMERCIAL_EVENTS], required: true },
    scope: { type: String, enum: RULE_SCOPES, default: "all" },
    projectId: { type: Schema.Types.ObjectId, ref: "Project" },
    taskId: { type: Schema.Types.ObjectId, ref: "Task" },
    funnelId: { type: Schema.Types.ObjectId, ref: "Funnel" },
    stageId: { type: String, trim: true, default: "" },
    stageName: { type: String, trim: true, default: "" },
    days: { type: Number, min: 1, max: 365 },
    channels: { type: [{ type: String, enum: ALERT_CHANNELS }], default: ["system"] },
    enabled: { type: Boolean, default: true },
    sentence: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

AlertRuleSchema.plugin(tenantPlugin);
AlertRuleSchema.index({ orgId: 1, enabled: 1, event: 1 });
AlertRuleSchema.index({ userId: 1, spaceId: 1 });

const AlertRule: Model<IAlertRule> = models.AlertRule || model<IAlertRule>("AlertRule", AlertRuleSchema);

export default AlertRule;

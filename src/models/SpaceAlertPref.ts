import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { ALERT_CHANNELS, ALERT_FREQUENCIES, ALERT_LEVELS, type AlertChannel, type AlertFrequency, type AlertLevel, type SpaceEventKind } from "../lib/alerts/types";

/**
 * O que uma pessoa quer receber de um espaço (aba "Avisos"). Sem documento valem os padrões
 * (ligado, no sistema, na hora, tudo) — ver lib/alerts/prefs.
 */
export interface ISpaceAlertPref extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  spaceId: Types.ObjectId;
  enabled: boolean;
  channels: AlertChannel[];
  frequency: AlertFrequency;
  events: Record<SpaceEventKind, AlertLevel>;
  /** WhatsApp da pessoa (DDD + número); o mesmo vale para todos os espaços dela. */
  phone: string;
  createdAt: Date;
  updatedAt: Date;
}

const level = { type: String, enum: ALERT_LEVELS };

const SpaceAlertPrefSchema = new Schema<ISpaceAlertPref>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace", required: true },
    enabled: { type: Boolean, default: true },
    channels: { type: [{ type: String, enum: ALERT_CHANNELS }], default: ["system"] },
    frequency: { type: String, enum: ALERT_FREQUENCIES, default: "instant" },
    events: {
      pagesNew: { ...level, default: "all" },
      pagesEdited: { ...level, default: "mentions" },
      mural: { ...level, default: "all" },
      chat: { ...level, default: "all" },
      members: { ...level, default: "all" },
    },
    phone: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

SpaceAlertPrefSchema.plugin(tenantPlugin);
SpaceAlertPrefSchema.index({ orgId: 1, spaceId: 1, userId: 1 }, { unique: true });
SpaceAlertPrefSchema.index({ userId: 1 });

const SpaceAlertPref: Model<ISpaceAlertPref> = models.SpaceAlertPref || model<ISpaceAlertPref>("SpaceAlertPref", SpaceAlertPrefSchema);

export default SpaceAlertPref;

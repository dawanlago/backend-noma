import { Schema, models, model, type Document, type Model, type Types } from "mongoose";

/**
 * Estado da sincronização de volta (Google → Noma) de cada pessoa. É da pessoa, não da empresa
 * (a agenda do Google é uma só para todas as empresas em que ela trabalha), então não usa o tenantPlugin.
 */
export interface IGoogleCalendarSync extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  /** nextSyncToken do events.list (busca só o que mudou desde a última leitura). */
  syncToken: string;
  /** Canal de notificações (events.watch) aberto no Google. */
  channelId: string;
  channelResourceId: string;
  /** Segredo enviado pelo Google no header X-Goog-Channel-Token (confere que o aviso é nosso). */
  channelToken: string;
  channelExpiresAt?: Date;
  lastPulledAt?: Date;
  lastError: string;
  createdAt: Date;
  updatedAt: Date;
}

const GoogleCalendarSyncSchema = new Schema<IGoogleCalendarSync>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    syncToken: { type: String, default: "" },
    channelId: { type: String, default: "", index: true },
    channelResourceId: { type: String, default: "" },
    channelToken: { type: String, default: "", select: false },
    channelExpiresAt: { type: Date },
    lastPulledAt: { type: Date },
    lastError: { type: String, default: "" },
  },
  { timestamps: true },
);

const GoogleCalendarSync: Model<IGoogleCalendarSync> =
  models.GoogleCalendarSync || model<IGoogleCalendarSync>("GoogleCalendarSync", GoogleCalendarSyncSchema);

export default GoogleCalendarSync;

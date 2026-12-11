import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

/**
 * Aviso guardado para o resumo (diário às 08:00 ou semanal) de quem não quer receber na hora.
 * Sai no próximo resumo e é apagado; o que sobrar some sozinho em 30 dias.
 */
export interface IAlertQueue extends Document {
  _id: Types.ObjectId;
  orgId?: Types.ObjectId;
  userId: Types.ObjectId;
  spaceId?: Types.ObjectId;
  spaceName: string;
  frequency: "daily" | "weekly";
  /** Canais escolhidos (sistema, e-mail, WhatsApp) para o resumo. */
  channels: string[];
  title: string;
  body: string;
  link: string;
  createdAt: Date;
  updatedAt: Date;
}

const AlertQueueSchema = new Schema<IAlertQueue>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    spaceId: { type: Schema.Types.ObjectId, ref: "NoteSpace" },
    spaceName: { type: String, trim: true, default: "" },
    frequency: { type: String, enum: ["daily", "weekly"], required: true },
    channels: { type: [String], default: ["system"] },
    title: { type: String, trim: true, required: true },
    body: { type: String, trim: true, default: "" },
    link: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

AlertQueueSchema.plugin(tenantPlugin);
AlertQueueSchema.index({ frequency: 1, createdAt: 1 });
AlertQueueSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86_400 });

const AlertQueue: Model<IAlertQueue> = models.AlertQueue || model<IAlertQueue>("AlertQueue", AlertQueueSchema);

export default AlertQueue;

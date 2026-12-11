import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";

/** Marca de "já avisado" (regra + acontecimento) para não repetir o aviso. Some em 90 dias. */
export interface IAlertFired extends Document {
  _id: Types.ObjectId;
  key: string;
  createdAt: Date;
}

const AlertFiredSchema = new Schema<IAlertFired>({ key: { type: String, required: true } }, { timestamps: { createdAt: true, updatedAt: false } });

AlertFiredSchema.plugin(tenantPlugin);
AlertFiredSchema.index({ orgId: 1, key: 1 }, { unique: true });
AlertFiredSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

const AlertFired: Model<IAlertFired> = models.AlertFired || model<IAlertFired>("AlertFired", AlertFiredSchema);

export default AlertFired;

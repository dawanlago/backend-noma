import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { EQUIPMENT_STATUSES, type EquipmentInput } from "../lib/equipment";
import { tenantPlugin } from "../lib/tenant";

/** Inventário: equipamento da produtora (câmera, lente, luz...), com valor, situação e com quem está. */
export interface IEquipment extends Document, EquipmentInput {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const text = { type: String, trim: true, default: "" };

const EquipmentSchema = new Schema<IEquipment>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true },
    brand: text,
    line: text,
    /** Lista de opções `equipmentCategory`. */
    category: text,
    tags: { type: [String], default: [] },
    photo: text,
    quantity: { type: Number, min: 1, default: 1 },
    unitValue: { type: Number, min: 0, default: 0 },
    dailyRate: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: EQUIPMENT_STATUSES, default: "available" },
    holder: text,
    returnDate: text,
    serial: text,
    purchaseDate: text,
    links: { type: [new Schema({ label: text, url: { type: String, trim: true, required: true } }, { _id: false })], default: [] },
    notes: text,
  },
  { timestamps: true },
);

EquipmentSchema.index({ orgId: 1, category: 1, name: 1 });
EquipmentSchema.plugin(tenantPlugin);

const Equipment: Model<IEquipment> = models.Equipment || model<IEquipment>("Equipment", EquipmentSchema);

export default Equipment;

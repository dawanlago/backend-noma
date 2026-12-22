import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { WORK_TOOL_STATUSES, type LinkItem, type WorkToolStatus } from "../lib/baseLibrary";

/** "Ferramentas de uso": assinatura/conta que a equipe usa (nunca a senha). */
export interface IWorkTool extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  name: string;
  purpose: string;
  /** Lista de opções `toolCategory`. */
  category: string;
  url: string;
  /** Login ou dono da conta (texto). */
  account: string;
  plan: string;
  monthlyCost: number;
  /** AAAA-MM-DD ou "". */
  renewalDate: string;
  userIds: Types.ObjectId[];
  status: WorkToolStatus;
  notes: string;
  links: LinkItem[];
  createdAt: Date;
  updatedAt: Date;
}

const LinkSchema = new Schema<LinkItem>(
  { label: { type: String, trim: true, default: "" }, url: { type: String, trim: true, required: true } },
  { _id: false },
);

const WorkToolSchema = new Schema<IWorkTool>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true },
    purpose: { type: String, trim: true, default: "" },
    category: { type: String, trim: true, default: "" },
    url: { type: String, trim: true, default: "" },
    account: { type: String, trim: true, default: "" },
    plan: { type: String, trim: true, default: "" },
    monthlyCost: { type: Number, min: 0, default: 0 },
    renewalDate: { type: String, default: "" },
    userIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    status: { type: String, enum: WORK_TOOL_STATUSES, default: "active" },
    notes: { type: String, trim: true, default: "" },
    links: { type: [LinkSchema], default: [] },
  },
  { timestamps: true },
);

WorkToolSchema.index({ orgId: 1, name: 1 });

WorkToolSchema.plugin(tenantPlugin);

const WorkTool: Model<IWorkTool> = models.WorkTool || model<IWorkTool>("WorkTool", WorkToolSchema);

export default WorkTool;

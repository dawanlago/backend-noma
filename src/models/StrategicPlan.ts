import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import type { PlanInputs } from "../lib/planning/calc";

/**
 * Planejamento Estratégico de um ano (um por empresa e ano). Guarda só o que se digita
 * (premissas, cenários, itens de custo, colaboradores, realizado mensal, OKRs, comentários);
 * tudo o que é calculado é refeito a cada leitura por lib/planning/calc.ts.
 * Um documento só (e não várias coleções) para o salvamento automático gravar tudo de uma vez.
 */
export interface IStrategicPlan extends Document {
  _id: Types.ObjectId;
  year: number;
  inputs: PlanInputs;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const StrategicPlanSchema = new Schema<IStrategicPlan>(
  {
    year: { type: Number, required: true, min: 2000, max: 2100 },
    inputs: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true, minimize: false },
);

StrategicPlanSchema.plugin(tenantPlugin);
StrategicPlanSchema.index({ orgId: 1, year: 1 }, { unique: true });

const StrategicPlan: Model<IStrategicPlan> =
  models.StrategicPlan || model<IStrategicPlan>("StrategicPlan", StrategicPlanSchema);

export default StrategicPlan;

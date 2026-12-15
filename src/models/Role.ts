import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import type { AccessLevel, UserRole } from "../types";
import { AUTH_CACHE_WRITE_HOOKS, invalidateAuthCache } from "../lib/authCache";

/**
 * Função personalizada da empresa (ex.: Comercial, Financeiro). As três funções do sistema
 * (Administrador, Gestor, Vendedor) não ficam aqui: são fixas (ver BUILTIN_ROLES em lib/access).
 */
export interface IRole extends Document {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  name: string;
  description: string;
  /** Papel do sistema em que a função se baseia: decide se é administrador. */
  base: UserRole;
  /** Acesso padrão por módulo de quem tem a função ("none" | "own" | "all"). */
  access: Record<string, AccessLevel>;
  createdAt: Date;
  updatedAt: Date;
}

const RoleSchema = new Schema<IRole>(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, default: "", trim: true, maxlength: 240 },
    base: { type: String, enum: ["admin", "manager", "seller"], default: "seller" },
    access: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);

RoleSchema.plugin(tenantPlugin);
RoleSchema.index({ orgId: 1, name: 1 }, { unique: true, collation: { locale: "pt", strength: 2 } });

// Escritas limpam o cache de autenticação (usuário/empresas/funções) desta instância.
RoleSchema.post(AUTH_CACHE_WRITE_HOOKS as unknown as "save", () => invalidateAuthCache());

const Role: Model<IRole> = models.Role || model<IRole>("Role", RoleSchema);

export default Role;

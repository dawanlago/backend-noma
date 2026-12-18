import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { AUTH_CACHE_WRITE_HOOKS, invalidateAuthCache } from "../lib/authCache";

/** Empresa do grupo (Noma, Brava...). Cada uma tem seus próprios dados, funis e financeiro. */
export interface IOrganization extends Document {
  _id: Types.ObjectId;
  name: string;
  logo: string;
  color: string;
  isActive: boolean;
  /** A primeira empresa (dona dos dados de antes da separação). Só uma pode ter. */
  isPrimary: boolean;
  order: number;
  /** "empresa" (estrutura completa) ou "pessoal" (pessoa física, com os módulos escolhidos). */
  kind: "empresa" | "pessoal";
  /** Módulos ativos de uma conta pessoal (empresa ignora: tem todos). */
  modules: string[];
  /** Conta de cliente criada no backoffice: isolada das empresas da casa (nem o administrador geral entra). */
  external: boolean;
  /** Fim do acesso (cortesia com validade). null = sem limite. */
  accessUntil?: Date | null;
  /** Bloqueada no backoffice (ninguém entra; os dados ficam). */
  blockedAt?: Date | null;
  /** Responsável pela conta, para o backoffice falar e cobrar. */
  contact?: { name: string; email: string; phone: string };
  createdAt: Date;
  updatedAt: Date;
}

const OrganizationSchema = new Schema<IOrganization>(
  {
    name: { type: String, required: true, trim: true },
    logo: { type: String, trim: true, default: "" },
    color: { type: String, trim: true, default: "", match: /^(#[0-9a-fA-F]{6})?$/ },
    isActive: { type: Boolean, default: true },
    isPrimary: { type: Boolean, default: false },
    order: { type: Number, default: 0 },
    kind: { type: String, enum: ["empresa", "pessoal"], default: "empresa" },
    modules: { type: [String], default: [] },
    external: { type: Boolean, default: false },
    accessUntil: { type: Date, default: null },
    blockedAt: { type: Date, default: null },
    contact: {
      name: { type: String, default: "" },
      email: { type: String, default: "" },
      phone: { type: String, default: "" },
    },
  },
  { timestamps: true },
);

// Garante uma só "primeira empresa" mesmo com dois servidores subindo ao mesmo tempo.
OrganizationSchema.index({ isPrimary: 1 }, { unique: true, partialFilterExpression: { isPrimary: true } });

// Escritas limpam o cache de autenticação (usuário/empresas/funções) desta instância.
OrganizationSchema.post(AUTH_CACHE_WRITE_HOOKS as unknown as "save", () => invalidateAuthCache());

const Organization: Model<IOrganization> = models.Organization || model<IOrganization>("Organization", OrganizationSchema);

export default Organization;

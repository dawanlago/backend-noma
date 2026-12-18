import bcrypt from "bcryptjs";
import { Schema, models, model, type Model, type Types } from "mongoose";

/*
 * Coleções do backoffice (/backoffice): são da Noma como fornecedora do sistema,
 * não de uma empresa — por isso nenhuma usa o tenantPlugin.
 */

/** Quem entra no backoffice. Sem `password`, vale a senha do próprio usuário do sistema (mesmo e-mail). */
export interface IBackofficeAccount {
  _id: Types.ObjectId;
  email: string;
  name: string;
  password?: string;
  /** Senha temporária: só deixa criar a nova senha. */
  mustChangePassword: boolean;
  tempPasswordExpiresAt?: Date | null;
  failedAttempts: number;
  lockedUntil?: Date | null;
  /** Sobe a cada troca de senha: derruba as sessões abertas. */
  sessionVersion: number;
  lastLoginAt?: Date | null;
  resetTokenHash?: string;
  resetTokenExpiresAt?: Date | null;
}

const AccountSchema = new Schema<IBackofficeAccount>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, default: "" },
    password: { type: String, select: false },
    mustChangePassword: { type: Boolean, default: false },
    tempPasswordExpiresAt: { type: Date, default: null },
    failedAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    sessionVersion: { type: Number, default: 0 },
    lastLoginAt: { type: Date, default: null },
    resetTokenHash: { type: String, select: false },
    resetTokenExpiresAt: { type: Date, select: false },
  },
  { timestamps: true },
);

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);

export type ChargeStatus = "open" | "paid" | "canceled";
export const CHARGE_METHODS = ["pix", "boleto", "cartao", "transferencia", "dinheiro", "outro"] as const;

export interface ICharge {
  _id: Types.ObjectId;
  number: number;
  /** Conta (empresa) cobrada. Não se chama `orgId` de propósito: excluir a empresa não apaga o histórico. */
  accountId?: Types.ObjectId | null;
  customerName: string;
  customerEmail: string;
  description: string;
  /** Centavos (inteiro), para as somas não terem erro de arredondamento. */
  amountCents: number;
  /** YYYY-MM-DD */
  dueDate: string;
  status: ChargeStatus;
  /** YYYY-MM-DD em que foi paga. */
  paidDate: string;
  method: string;
  notes: string;
  /** Link público /cobranca/<token>. */
  token: string;
  /** Mensalidades geradas juntas. */
  groupId: string;
  installment: number;
  installments: number;
  sentAt?: Date | null;
  createdBy: string;
  createdAt: Date;
}

const ChargeSchema = new Schema<ICharge>(
  {
    number: { type: Number, required: true, unique: true },
    accountId: { type: Schema.Types.ObjectId, ref: "Organization", default: null },
    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, default: "", lowercase: true, trim: true },
    description: { type: String, required: true, trim: true },
    amountCents: { type: Number, required: true, min: 1 },
    dueDate: { type: String, required: true },
    status: { type: String, enum: ["open", "paid", "canceled"], default: "open" },
    paidDate: { type: String, default: "" },
    method: { type: String, default: "" },
    notes: { type: String, default: "" },
    token: { type: String, required: true, unique: true },
    groupId: { type: String, default: "" },
    installment: { type: Number, default: 1 },
    installments: { type: Number, default: 1 },
    sentAt: { type: Date, default: null },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);
ChargeSchema.index({ status: 1, dueDate: 1 });

export interface ICourtesy {
  _id: Types.ObjectId;
  accountId: Types.ObjectId;
  accountName: string;
  contactName: string;
  contactEmail: string;
  reason: string;
  /** YYYY-MM-DD */
  startsAt: string;
  /** YYYY-MM-DD (vale até o fim do dia) ou vazio = sem validade. */
  endsAt: string;
  /** Ao terminar (ou ser encerrada), a conta perde o acesso. */
  blockOnEnd: boolean;
  revokedAt?: Date | null;
  /** A conta foi criada junto com a cortesia. */
  newAccount: boolean;
  createdBy: string;
  createdAt: Date;
}

const CourtesySchema = new Schema<ICourtesy>(
  {
    accountId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    accountName: { type: String, default: "" },
    contactName: { type: String, default: "" },
    contactEmail: { type: String, default: "" },
    reason: { type: String, default: "" },
    startsAt: { type: String, required: true },
    endsAt: { type: String, default: "" },
    blockOnEnd: { type: Boolean, default: true },
    revokedAt: { type: Date, default: null },
    newAccount: { type: Boolean, default: false },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);

/** Dados de recebimento (um documento só) e o contador do número das cobranças. */
export interface IBackofficeSettings {
  key: string;
  pixKey: string;
  pixName: string;
  pixCity: string;
  instructions: string;
  lastChargeNumber: number;
}

const SettingsSchema = new Schema<IBackofficeSettings>(
  {
    key: { type: String, default: "main", unique: true },
    pixKey: { type: String, default: "" },
    pixName: { type: String, default: "" },
    pixCity: { type: String, default: "" },
    instructions: { type: String, default: "" },
    lastChargeNumber: { type: Number, default: 0 },
  },
  { timestamps: true },
);

/** Quem fez o quê no backoffice. */
export interface IBackofficeLog {
  _id: Types.ObjectId;
  email: string;
  text: string;
  createdAt: Date;
}

const LogSchema = new Schema<IBackofficeLog>(
  { email: { type: String, required: true }, text: { type: String, required: true } },
  { timestamps: { createdAt: true, updatedAt: false } },
);
LogSchema.index({ createdAt: -1 });

export const BackofficeAccount: Model<IBackofficeAccount> = models.BackofficeAccount || model("BackofficeAccount", AccountSchema);
export const Charge: Model<ICharge> = models.BackofficeCharge || model("BackofficeCharge", ChargeSchema);
export const Courtesy: Model<ICourtesy> = models.BackofficeCourtesy || model("BackofficeCourtesy", CourtesySchema);
export const BackofficeSettings: Model<IBackofficeSettings> = models.BackofficeSettings || model("BackofficeSettings", SettingsSchema);
export const BackofficeLog: Model<IBackofficeLog> = models.BackofficeLog || model("BackofficeLog", LogSchema);

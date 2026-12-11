import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { netAmount } from "../lib/cardFee";
import { tenantPlugin } from "../lib/tenant";
import type { FinanceStatus, TransactionType } from "../types";

export interface IFinanceEntry extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  type: TransactionType;
  description: string;
  client: string;
  category: string;
  value: number;
  date: string; // YYYY-MM-DD, sem fuso horário
  status: FinanceStatus;
  payment: string;
  /** Caixa (ex.: Noma, Brava): separa financeiros diferentes. */
  cashbox: string;
  /** Banco/conta de onde saiu ou para onde entrou. */
  bank: string;
  notes: string;
  /** Data em que foi de fato recebida/paga (YYYY-MM-DD); `date` é o vencimento. */
  paidAt?: string;
  /** Juros/multa de uma entrada recebida depois do vencimento (somam no recebido). */
  lateCharge?: { days: number; fee: number; interest: number; total: number };
  /** Atraso perdoado: recebida depois do vencimento sem cobrar juros/multa. */
  lateChargeWaived: boolean;
  /** Parcela de uma venda dividida (ex.: 2 de 3). */
  installment?: { number: number; total: number };
  /** Liga as parcelas de uma mesma compra/venda parcelada. */
  installmentGroupId?: Types.ObjectId;
  /** Juros do parcelamento/financiamento (R$) desta movimentação: somam no total. */
  interest: number;
  /** Taxa do cartão (MDR/antecipação) desta movimentação, em R$: é descontada do total. */
  cardFee: number;
  /** Taxa do cartão em % do valor bruto (referência). */
  cardFeeRate: number;
  /** Líquido = valor + juros − taxa do cartão (sem juros/multa por atraso). Calculado ao salvar. */
  netAmount: number;
  /** Venda no cartão: recebida mês a mês ou antecipada, e em quantas vezes o cliente pagou. */
  cardPlan?: { receive: "installments" | "anticipation"; installments: number };
  /** Boleto da parcela: linha digitável e arquivo (PDF). */
  boletoCode: string;
  boletoUrl: string;
  recurringId?: Types.ObjectId;
  /** Vínculos opcionais com a negociação e o cliente da base. */
  leadId?: Types.ObjectId;
  contactId?: Types.ObjectId;
  companyId?: Types.ObjectId;
  /** Lote da importação de planilha que criou o lançamento (permite desfazer a importação). */
  importBatchId?: Types.ObjectId;
  /** Origem externa (integração): ex.: "contaazul". Junto com `externalId` evita duplicar na sincronização. */
  externalSource?: string;
  /** Id do registro no sistema externo (na Conta Azul, o id da parcela). */
  externalId?: string;
  /** Última alteração conhecida no sistema externo (para só atualizar o que mudou). */
  externalUpdatedAt?: string;
  createdAt: Date;
  updatedAt: Date;
}

const FinanceEntrySchema = new Schema<IFinanceEntry>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: ["income", "expense"], required: true },
    description: { type: String, required: true, trim: true },
    client: { type: String, trim: true, default: "" },
    category: { type: String, trim: true, default: "Outro" },
    value: { type: Number, required: true, min: 0 },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: ["received", "pending", "paid", "planned"], required: true },
    payment: { type: String, trim: true, default: "Pix" },
    cashbox: { type: String, trim: true, default: "" },
    bank: { type: String, trim: true, default: "" },
    notes: { type: String, default: "" },
    paidAt: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    lateCharge: {
      type: new Schema(
        { days: { type: Number, min: 0 }, fee: { type: Number, min: 0 }, interest: { type: Number, min: 0 }, total: { type: Number, min: 0 } },
        { _id: false },
      ),
      default: undefined,
    },
    lateChargeWaived: { type: Boolean, default: false },
    installment: {
      type: new Schema({ number: { type: Number, min: 1 }, total: { type: Number, min: 1 } }, { _id: false }),
      default: undefined,
    },
    installmentGroupId: { type: Schema.Types.ObjectId },
    interest: { type: Number, min: 0, default: 0 },
    cardFee: { type: Number, min: 0, default: 0 },
    cardFeeRate: { type: Number, min: 0, max: 100, default: 0 },
    netAmount: { type: Number },
    cardPlan: {
      type: new Schema(
        { receive: { type: String, enum: ["installments", "anticipation"] }, installments: { type: Number, min: 1, max: 60 } },
        { _id: false },
      ),
      default: undefined,
    },
    boletoCode: { type: String, trim: true, default: "" },
    boletoUrl: { type: String, trim: true, default: "" },
    recurringId: { type: Schema.Types.ObjectId, ref: "RecurringExpense" },
    leadId: { type: Schema.Types.ObjectId, ref: "Lead" },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact" },
    companyId: { type: Schema.Types.ObjectId, ref: "Company" },
    importBatchId: { type: Schema.Types.ObjectId },
    externalSource: { type: String, trim: true },
    externalId: { type: String, trim: true },
    externalUpdatedAt: { type: String },
  },
  { timestamps: true },
);

// Líquido sempre coerente com valor, juros e taxa do cartão (inclusive em insertMany).
FinanceEntrySchema.pre("validate", function setNetAmount() {
  this.netAmount = netAmount(this);
});

FinanceEntrySchema.index({ ownerId: 1, date: 1 });
FinanceEntrySchema.index({ recurringId: 1, date: 1 });
FinanceEntrySchema.index({ leadId: 1, date: 1 });
FinanceEntrySchema.index({ installmentGroupId: 1, date: 1 });
FinanceEntrySchema.index({ importBatchId: 1 }, { sparse: true });
FinanceEntrySchema.index({ externalSource: 1, externalId: 1 }, { partialFilterExpression: { externalId: { $exists: true } } });

FinanceEntrySchema.plugin(tenantPlugin);

const FinanceEntry: Model<IFinanceEntry> =
  models.FinanceEntry || model<IFinanceEntry>("FinanceEntry", FinanceEntrySchema);

export default FinanceEntry;

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Company from "../models/Company";
import BucketMovement from "../models/BucketMovement";
import Contact from "../models/Contact";
import FinanceEntry, { type IFinanceEntry } from "../models/FinanceEntry";
import MonthlyGoal from "../models/MonthlyGoal";
import RecurringExpense from "../models/RecurringExpense";
import { ownerScope, recordScope, stripOwner, withOwnerNames } from "../lib/ownership";
import { computeLateCharge, entryTotal, normalizeRules, todayBR, type LateChargeRules } from "../lib/lateCharge";
import { getSettings } from "../lib/seedDefaults";
import { scheduleInstallments, splitInstallments, type InstallmentPart } from "../lib/installments";
import { isCardPayment, normalizeCardSale, rememberCardFee, splitProportional, type CardFeeMemory, type CardSale } from "../lib/cardFee";
import OptionItem from "../models/OptionItem";
import {
  IMPORT_FIELDS,
  IMPORT_MAX_ENTRIES,
  IMPORT_MAX_ROWS,
  NO_CATEGORY,
  duplicateKey,
  fold,
  matchOption,
  normalizeImportRow,
  type ImportRowError,
  type NormalizedImportRow,
  type RawImportRow,
} from "../lib/financeImport";

const MONTH_RE = /^\d{4}-\d{2}$/;

function monthParam(value: unknown) {
  if (typeof value === "string" && MONTH_RE.test(value)) return value;
  return new Date().toISOString().slice(0, 7);
}

/** Filtro opcional por caixa (?cashbox=Noma). */
function cashboxFilter(req: Request): Record<string, unknown> {
  return typeof req.query.cashbox === "string" && req.query.cashbox ? { cashbox: req.query.cashbox } : {};
}

function lastDayOfMonth(month: string) {
  const [year, m] = month.split("-").map(Number);
  return new Date(year, m, 0).getDate();
}

/** Cria as despesas recorrentes previstas do mês que ainda não existem. */
async function materializeRecurring(scope: Record<string, unknown>, month: string) {
  const recurring = await RecurringExpense.find({
    ...scope,
    active: true,
    startMonth: { $lte: month },
    skippedMonths: { $ne: month },
  });
  for (const item of recurring) {
    const exists = await FinanceEntry.exists({
      recurringId: item._id,
      date: { $regex: `^${month}-` },
    });
    if (exists) continue;
    const day = Math.min(item.day, lastDayOfMonth(month));
    await FinanceEntry.create({
      ownerId: item.ownerId,
      type: "expense",
      description: item.description,
      category: item.category,
      value: item.value,
      date: `${month}-${String(day).padStart(2, "0")}`,
      status: "planned",
      payment: item.payment,
      cashbox: item.cashbox || "",
      bank: item.bank || "",
      recurringId: item._id,
    });
  }
}

type EntryBody = Partial<IFinanceEntry> & { recurring?: boolean; installments?: number; schedule?: unknown };

/** Juros informados (R$, nunca negativos). */
function cleanInterest(body: Record<string, unknown>) {
  if (body.interest === undefined) return;
  body.interest = MONEY(Math.max(0, Number(body.interest) || 0));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Tira do corpo os campos da taxa do cartão (tratados à parte); `netAmount` é sempre calculado. */
function stripCardFields(body: Record<string, unknown>) {
  delete body.cardFee;
  delete body.cardFeeRate;
  delete body.cardPlan;
  delete body.netAmount;
}

/** Taxa do cartão só vale em entradas e nunca passa do valor bruto (valor + juros). */
function cardSaleFor(body: Partial<IFinanceEntry>, sale: CardSale): CardSale {
  if (body.type !== "income") return { ...sale, cardFee: 0, cardFeeRate: 0, cardPlan: undefined };
  const gross = (Number(body.value) || 0) + (Number(body.interest) || 0);
  return { ...sale, cardFee: MONEY(Math.min(sale.cardFee, Math.max(0, gross))) };
}

/** Guarda a última taxa usada para esta forma de pagamento/parcelas (pré-preenche a próxima venda). */
async function rememberSaleFee(payment: string, sale: CardSale) {
  if (!(sale.cardFee > 0) || !(sale.cardFeeRate > 0) || !isCardPayment(payment)) return;
  try {
    const settings = await getSettings();
    const list: CardFeeMemory[] = (settings.cardFees || []).map((item) => ({
      key: item.key,
      payment: item.payment,
      receive: item.receive,
      installments: item.installments,
      rate: item.rate,
      updatedAt: item.updatedAt,
    }));
    settings.set(
      "cardFees",
      rememberCardFee(list, {
        payment,
        receive: sale.cardPlan?.receive || "installments",
        installments: sale.cardPlan?.installments || sale.count,
        rate: sale.cardFeeRate,
      }),
    );
    await settings.save();
  } catch {
    // Lembrar a taxa é conveniência: não impede o lançamento.
  }
}

/** GET /finance/card-fees — últimas taxas de cartão usadas, para pré-preencher. */
export async function listCardFees(_req: Request, res: Response, next: NextFunction) {
  try {
    const settings = await getSettings();
    res.json({ data: (settings.cardFees || []).map((item) => ({ payment: item.payment, receive: item.receive, installments: item.installments, rate: item.rate, key: item.key })) });
  } catch (error) {
    next(error);
  }
}

async function lateRules(): Promise<LateChargeRules> {
  return normalizeRules((await getSettings()).finance);
}

/** O cliente não define juros/multa (o servidor calcula); `paidAt` inválido ou vazio = "hoje" ao receber. */
function cleanSettlementBody(body: Record<string, unknown>) {
  delete body.lateCharge;
  if (body.paidAt !== undefined && !(typeof body.paidAt === "string" && ISO_DATE.test(body.paidAt))) delete body.paidAt;
}

/**
 * Data do recebimento/pagamento e juros/multa por atraso.
 * Só recalcula quando muda algo que pesa no cálculo (status, datas, valor ou perdão):
 * mudar as taxas depois não altera o que já foi recebido.
 */
function applySettlement(entry: IFinanceEntry, rules: LateChargeRules) {
  const settled = entry.status === "received" || entry.status === "paid";
  if (!settled) {
    entry.set("paidAt", undefined);
    entry.set("lateCharge", undefined);
    return;
  }
  if (!entry.paidAt) entry.paidAt = todayBR();
  if (!entry.isNew && !entry.isModified(["status", "paidAt", "date", "value", "lateChargeWaived", "type"])) return;
  const charge = entry.type === "income" && !entry.lateChargeWaived ? computeLateCharge(entry.value, entry.date, entry.paidAt, rules) : null;
  entry.set("lateCharge", charge || undefined);
}

/** Entrada a receber vencida: quanto daria se fosse paga hoje. */
function withProjection<T extends { type: string; status: string; value: number; date: string }>(entry: T, rules: LateChargeRules, today: string) {
  if (entry.type !== "income" || entry.status !== "pending" || entry.date >= today) return entry;
  const projected = computeLateCharge(entry.value, entry.date, today, rules);
  return projected ? { ...entry, projectedLateCharge: projected } : entry;
}

/** Vínculos com negociação/contato/empresa: id válido ou vazio (remove o vínculo). */
function linkUpdates(body: Record<string, unknown>) {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const key of ["leadId", "contactId", "companyId"]) {
    if (body[key] === undefined) continue;
    if (typeof body[key] === "string" && isValidObjectId(body[key])) set[key] = body[key];
    else unset.push(key);
    delete body[key];
  }
  return { set, unset };
}

/** Sem cliente digitado, usa o nome do contato ou da empresa vinculados. */
async function fillClientName(entry: IFinanceEntry) {
  if (entry.type !== "income" || entry.client) return;
  const company = entry.companyId ? await Company.findById(entry.companyId).select("name").lean() : null;
  const contact = !company && entry.contactId ? await Contact.findById(entry.contactId).select("name").lean() : null;
  entry.client = company?.name || contact?.name || "";
}

function goalOwner(req: Request) {
  const scoped = ownerScope(req).ownerId;
  return scoped || req.user!._id;
}

/** GET /finance/entries?month=YYYY-MM | ?year=YYYY (planilha) | ?leadId= (parcelas da venda); &cashbox= filtra o caixa. */
export async function listEntries(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = ownerScope(req);
    const box = cashboxFilter(req);
    // Parcelas de uma mesma compra/venda (para editar as datas de cada uma).
    if (typeof req.query.groupId === "string" && isValidObjectId(req.query.groupId)) {
      const entries = await FinanceEntry.find({ ...recordScope(req), installmentGroupId: req.query.groupId }).sort({ date: 1, "installment.number": 1 }).lean();
      res.json({ data: await withOwnerNames(entries) });
      return;
    }
    if (typeof req.query.leadId === "string" && isValidObjectId(req.query.leadId)) {
      const entries = await FinanceEntry.find({ ...recordScope(req), leadId: req.query.leadId }).sort({ date: 1, createdAt: 1 }).lean();
      res.json({ data: await withOwnerNames(entries) });
      return;
    }
    if (typeof req.query.year === "string" && /^\d{4}$/.test(req.query.year)) {
      const year = req.query.year;
      for (let m = 1; m <= 12; m += 1) await materializeRecurring(scope, `${year}-${String(m).padStart(2, "0")}`);
      const entries = await FinanceEntry.find({ ...scope, ...box, date: { $regex: `^${year}-` } })
        .sort({ date: 1, createdAt: 1 })
        .lean();
      res.json({ data: await withOwnerNames(entries), meta: { year } });
      return;
    }
    const month = monthParam(req.query.month);
    await materializeRecurring(scope, month);
    const entries = await FinanceEntry.find({ ...scope, ...box, date: { $regex: `^${month}-` } })
      .sort({ date: -1, createdAt: -1 })
      .lean();
    const goal = await MonthlyGoal.findOne({ ownerId: goalOwner(req), month, cashbox: String(box.cashbox || "") }).lean();
    // Entradas que já foram distribuídas nas caixas de distribuição.
    const distributed = new Set(
      (await BucketMovement.distinct("entryId", { entryId: { $in: entries.map((entry) => entry._id) } })).map(String),
    );
    const rules = await lateRules();
    const today = todayBR();
    const data = entries.map((entry) => withProjection({ ...entry, distributed: distributed.has(String(entry._id)) }, rules, today));
    res.json({ data: await withOwnerNames(data), meta: { month, goal: goal?.value || 0 } });
  } catch (error) {
    next(error);
  }
}

export async function createEntry(req: Request, res: Response, next: NextFunction) {
  try {
    const { recurring, installments, schedule, ...body } = stripOwner(req.body) as EntryBody;
    delete body.externalSource;
    delete body.externalId;
    cleanSettlementBody(body as Record<string, unknown>);
    cleanInterest(body as Record<string, unknown>);
    delete body.installment;
    delete body.installmentGroupId;
    delete body.importBatchId;
    if (Math.floor(Number(installments) || 1) > 60) {
      res.status(400).json({ error: "Use no máximo 60 parcelas." });
      return;
    }
    const sale = cardSaleFor(body, normalizeCardSale({ ...(body as Record<string, unknown>), installments }));
    stripCardFields(body as Record<string, unknown>);
    const links = linkUpdates(body as Record<string, unknown>);
    const count = sale.count;
    if (count > 1) {
      // Cronograma editado no formulário (datas/valores de cada parcela).
      let parts: InstallmentPart[] | undefined;
      if (Array.isArray(schedule) && schedule.length) {
        if (schedule.length !== count) {
          res.status(400).json({ error: "O cronograma precisa ter uma linha por parcela." });
          return;
        }
        const result = scheduleInstallments(Number(body.value) || 0, Number(body.interest) || 0, sale.cardFee, schedule);
        if ("error" in result) {
          res.status(400).json({ error: result.error });
          return;
        }
        parts = result.parts;
      }
      const data = await createInstalledEntries(req, { ...body, cardFee: sale.cardFee, cardFeeRate: sale.cardFeeRate, cardPlan: sale.cardPlan }, links.set, count, parts);
      await rememberSaleFee(String(body.payment || ""), sale);
      res.status(201).json({ data: data[0], meta: { installments: data } });
      return;
    }
    const entry = new FinanceEntry({
      ...body,
      ...links.set,
      ownerId: req.user!._id,
      cardFee: sale.cardFee,
      cardFeeRate: sale.cardFeeRate,
      ...(sale.cardPlan ? { cardPlan: sale.cardPlan } : {}),
    });
    await fillClientName(entry);
    applySettlement(entry, await lateRules());
    await entry.validate();
    if (recurring && entry.type === "expense") {
      const series = await RecurringExpense.create({
        ownerId: entry.ownerId,
        description: entry.description,
        category: entry.category,
        value: entry.value,
        day: Number(entry.date.slice(8, 10)),
        payment: entry.payment,
        cashbox: entry.cashbox,
        bank: entry.bank,
        startMonth: entry.date.slice(0, 7),
      });
      entry.recurringId = series._id;
    }
    await entry.save();
    await rememberSaleFee(entry.payment, sale);
    res.status(201).json({ data: entry.toJSON() });
  } catch (error) {
    next(error);
  }
}

/**
 * Compra/venda parcelada lançada direto no financeiro (ex.: cartão em 3x): `value` é o valor
 * total sem juros e `interest` o total de juros; cada parcela vai para o mês seguinte.
 * A primeira parcela fica com a situação escolhida; as próximas ficam em aberto.
 */
async function createInstalledEntries(
  req: Request,
  body: Partial<IFinanceEntry>,
  links: Record<string, unknown>,
  count: number,
  parts?: InstallmentPart[],
) {
  const docs = await buildInstalledEntries(req.user!._id, body, links, count, await lateRules(), parts);
  if (!docs.length) await new FinanceEntry({ ...body, ownerId: req.user!._id }).validate();
  await Promise.all(docs.map((doc) => doc.validate()));
  const saved = await FinanceEntry.insertMany(docs);
  return saved.map((doc) => doc.toJSON());
}

/** Monta (sem salvar) as parcelas de um lançamento parcelado; usado no lançamento manual e na importação. */
async function buildInstalledEntries(
  ownerId: Types.ObjectId,
  body: Partial<IFinanceEntry>,
  links: Record<string, unknown>,
  count: number,
  rules: LateChargeRules,
  custom?: InstallmentPart[],
) {
  const groupId = new Types.ObjectId();
  const firstDate = typeof body.date === "string" ? body.date : "";
  const parts =
    custom ||
    (ISO_DATE.test(firstDate)
      ? splitInstallments(Number(body.value) || 0, Number(body.interest) || 0, count, firstDate, Number(body.cardFee) || 0)
      : []);
  const docs: IFinanceEntry[] = [];
  for (const part of parts) {
    const entry = new FinanceEntry({
      ...body,
      ...links,
      ownerId,
      value: part.value,
      interest: part.interest,
      cardFee: part.cardFee,
      date: part.date,
      installment: { number: part.number, total: count },
      installmentGroupId: groupId,
    });
    if (part.number > 1) {
      entry.status = entry.type === "income" ? "pending" : "planned";
      entry.set("paidAt", undefined);
    }
    await fillClientName(entry);
    applySettlement(entry, rules);
    docs.push(entry);
  }
  return docs;
}

/** Edição: taxa do cartão (R$ e %) informada; `cardPlan` não muda (é como a venda foi lançada). */
function cardFieldsUpdate(body: Record<string, unknown>) {
  const set: Record<string, unknown> = {};
  if (body.cardFee !== undefined) set.cardFee = MONEY(Math.max(0, Number(body.cardFee) || 0));
  if (body.cardFeeRate !== undefined) set.cardFeeRate = Math.min(100, Math.max(0, Math.round((Number(body.cardFeeRate) || 0) * 100) / 100));
  return set;
}

export async function updateEntry(req: Request, res: Response, next: NextFunction) {
  try {
    const entry = await FinanceEntry.findOne({ _id: req.params.id, ...recordScope(req) });
    if (!entry) {
      res.status(404).json({ error: "Movimentação não encontrada." });
      return;
    }
    const { recurring, installments: _ignored, ...body } = stripOwner(req.body) as EntryBody;
    delete body.recurringId;
    delete body.installment;
    delete body.installmentGroupId;
    delete body.importBatchId;
    delete body.externalSource;
    delete body.externalId;
    cleanSettlementBody(body as Record<string, unknown>);
    cleanInterest(body as Record<string, unknown>);
    const cardUpdate = cardFieldsUpdate(body as Record<string, unknown>);
    stripCardFields(body as Record<string, unknown>);
    const links = linkUpdates(body as Record<string, unknown>);
    entry.set({ ...body, ...links.set, ...cardUpdate });
    // Taxa do cartão só em entradas e no máximo o valor bruto.
    if (entry.type !== "income") entry.cardFee = 0;
    entry.cardFee = MONEY(Math.min(entry.cardFee || 0, Math.max(0, (entry.value || 0) + (entry.interest || 0))));
    links.unset.forEach((key) => entry.set(key, undefined));
    await fillClientName(entry);
    applySettlement(entry, await lateRules());

    if (recurring === false && entry.recurringId) {
      await RecurringExpense.updateOne({ _id: entry.recurringId }, { active: false });
      entry.recurringId = undefined;
    } else if (recurring === true && !entry.recurringId && entry.type === "expense") {
      const series = await RecurringExpense.create({
        ownerId: entry.ownerId,
        description: entry.description,
        category: entry.category,
        value: entry.value,
        day: Number(entry.date.slice(8, 10)),
        payment: entry.payment,
        cashbox: entry.cashbox,
        bank: entry.bank,
        startMonth: entry.date.slice(0, 7),
        skippedMonths: [],
      });
      entry.recurringId = series._id;
    }
    await entry.save();
    res.json({ data: entry.toJSON() });
  } catch (error) {
    next(error);
  }
}

/**
 * `?scope=series` encerra a recorrência; sem isso, só pula este mês.
 * `?scope=installments` (parcela) apaga esta parcela e as seguintes da mesma compra/venda.
 */
export async function deleteEntry(req: Request, res: Response, next: NextFunction) {
  try {
    const entry = await FinanceEntry.findOne({ _id: req.params.id, ...recordScope(req) });
    if (!entry) {
      res.status(404).json({ error: "Movimentação não encontrada." });
      return;
    }
    if (req.query.scope === "installments" && entry.installmentGroupId) {
      await FinanceEntry.deleteMany({
        ...recordScope(req),
        installmentGroupId: entry.installmentGroupId,
        // Com datas editadas a ordem é a do número da parcela (não da data).
        ...(entry.installment?.number ? { "installment.number": { $gte: entry.installment.number } } : { date: { $gte: entry.date } }),
      });
      res.status(204).send();
      return;
    }
    if (entry.recurringId) {
      if (req.query.scope === "series") {
        await RecurringExpense.updateOne({ _id: entry.recurringId }, { active: false });
        await FinanceEntry.deleteMany({
          recurringId: entry.recurringId,
          status: "planned",
          date: { $gt: entry.date },
        });
      } else {
        await RecurringExpense.updateOne(
          { _id: entry.recurringId },
          { $addToSet: { skippedMonths: entry.date.slice(0, 7) } },
        );
      }
    }
    await entry.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

export async function getYearSummary(req: Request, res: Response, next: NextFunction) {
  try {
    const year = /^\d{4}$/.test(String(req.query.year)) ? String(req.query.year) : String(new Date().getFullYear());
    const entries = await FinanceEntry.find({ ...ownerScope(req), ...cashboxFilter(req), date: { $regex: `^${year}-` } }).lean();
    const months = Array.from({ length: 12 }, (_, index) => ({
      month: `${year}-${String(index + 1).padStart(2, "0")}`,
      received: 0,
      expenses: 0,
      result: 0,
      pending: 0,
    }));
    for (const entry of entries) {
      const row = months[Number(entry.date.slice(5, 7)) - 1];
      // Recebido inclui juros/multa por atraso.
      if (entry.type === "income" && entry.status === "received") row.received += entryTotal(entry);
      if (entry.type === "income" && entry.status === "pending") row.pending += entryTotal(entry);
      if (entry.type === "expense" && entry.status === "paid") row.expenses += entryTotal(entry);
    }
    months.forEach((row) => {
      row.received = MONEY(row.received);
      row.expenses = MONEY(row.expenses);
      row.pending = MONEY(row.pending);
      row.result = MONEY(row.received - row.expenses);
    });
    res.json({ data: { year, months } });
  } catch (error) {
    next(error);
  }
}

export async function setGoal(req: Request, res: Response, next: NextFunction) {
  try {
    const month = monthParam(req.params.month);
    const value = Math.max(0, Number(req.body.value) || 0);
    const cashbox = typeof req.body.cashbox === "string" ? req.body.cashbox : "";
    const goal = await MonthlyGoal.findOneAndUpdate(
      { ownerId: req.user!._id, month, cashbox },
      { value },
      { returnDocument: "after", upsert: true },
    );
    res.json({ data: goal.toJSON() });
  } catch (error) {
    next(error);
  }
}

const MONEY = (value: number) => Math.round(value * 100) / 100;

/**
 * POST /finance/installments — lança uma venda no financeiro, à vista ou em
 * parcelas (ex.: boletos). Cada parcela vira uma entrada ligada à negociação.
 */
export async function createInstallments(req: Request, res: Response, next: NextFunction) {
  try {
    const body = stripOwner(req.body) as Record<string, unknown>;
    const items = Array.isArray(body.installments) ? (body.installments as Record<string, unknown>[]) : [];
    const parcels = items
      .map((item) => ({ value: MONEY(Math.max(0, Number(item.value) || 0)), date: String(item.date || "") }))
      .filter((item) => item.value > 0 && /^\d{4}-\d{2}-\d{2}$/.test(item.date));
    if (!parcels.length || parcels.length !== items.length || parcels.length > 60) {
      res.status(400).json({ error: "Informe valor e data de cada parcela." });
      return;
    }
    const description = String(body.description || "").trim();
    if (!description) {
      res.status(400).json({ error: "Informe a descrição." });
      return;
    }
    // Taxa do cartão: total da venda dividido entre as parcelas, proporcional ao valor de cada uma.
    const sale = normalizeCardSale({ ...body, installments: parcels.length, cardPlan: body.cardPlan });
    const gross = parcels.reduce((sum, parcel) => sum + parcel.value, 0);
    sale.cardFee = MONEY(Math.min(sale.cardFee, gross));
    const parcelFees = splitProportional(sale.cardFee, parcels.map((parcel) => parcel.value));
    const plan = parcels.length > 1 && sale.cardPlan ? { ...sale.cardPlan, receive: "installments" as const } : sale.cardPlan;
    const links = linkUpdates(body);
    const received = body.firstReceived === true;
    const docs = [];
    const rules = await lateRules();
    const groupId = parcels.length > 1 ? new Types.ObjectId() : undefined;
    for (const [index, parcel] of parcels.entries()) {
      const entry = new FinanceEntry({
        ownerId: req.user!._id,
        type: "income",
        description,
        client: String(body.client || "").trim(),
        category: String(body.category || "Outro"),
        value: parcel.value,
        date: parcel.date,
        status: received && index === 0 ? "received" : "pending",
        payment: String(body.payment || "Pix"),
        cashbox: String(body.cashbox || ""),
        bank: String(body.bank || ""),
        notes: String(body.notes || ""),
        cardFee: parcelFees[index] || 0,
        cardFeeRate: sale.cardFeeRate,
        ...(plan ? { cardPlan: plan } : {}),
        ...(parcels.length > 1 ? { installment: { number: index + 1, total: parcels.length }, installmentGroupId: groupId } : {}),
        ...links.set,
      });
      await fillClientName(entry);
      applySettlement(entry, rules);
      docs.push(entry);
    }
    await Promise.all(docs.map((doc) => doc.validate()));
    const saved = await FinanceEntry.insertMany(docs);
    await rememberSaleFee(String(body.payment || ""), { ...sale, count: parcels.length, cardPlan: plan });
    res.status(201).json({ data: saved.map((doc) => doc.toJSON()) });
  } catch (error) {
    next(error);
  }
}

/* ---------- Importação de planilha ---------- */

interface ImportResult {
  line: number;
  row: NormalizedImportRow;
  errors: ImportRowError[];
  /** Já existe (mesma data, descrição e valor) ou repete outra linha da planilha. */
  duplicate: "" | "existing" | "file";
  /** Categoria que não está na lista (será criada ou vai para "Sem categoria"). */
  newCategory: string;
  /** Avisos que não impedem a importação (ex.: caixa fora da lista). */
  warnings: string[];
}

function pickImportFields(raw: unknown): RawImportRow {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const row: RawImportRow = { line: source.line, force: source.force };
  for (const field of IMPORT_FIELDS) {
    const value = source[field];
    if (typeof value === "string" || typeof value === "number") row[field] = value;
  }
  return row;
}

/** Normaliza, casa com as listas de opções e marca duplicidades. Não grava nada. */
async function analyzeImport(req: Request, rawRows: unknown[], unknownCategories: "create" | "default", defaultCashbox: string) {
  const today = todayBR();
  const options = await OptionItem.find({ list: { $in: ["incomeCategory", "expenseCategory", "financeCashbox", "bankAccount", "paymentMethod"] } })
    .select("list value label")
    .lean();
  const listOf = (list: string) => options.filter((item) => item.list === list);
  const categories = { income: listOf("incomeCategory"), expense: listOf("expenseCategory") };
  const cashboxes = listOf("financeCashbox");
  const banks = listOf("bankAccount");
  const payments = listOf("paymentMethod");

  const results: ImportResult[] = rawRows.map((raw, index) => {
    const { row, errors } = normalizeImportRow(pickImportFields(raw), index, today);
    const result: ImportResult = { line: row.line, row, errors, duplicate: "", newCategory: "", warnings: [] };
    if (!row.category) row.category = NO_CATEGORY;
    else {
      const known = matchOption(categories[row.type], row.category);
      if (known) row.category = known;
      else if (fold(row.category) !== fold(NO_CATEGORY)) {
        result.newCategory = row.category;
        if (unknownCategories === "default") row.category = NO_CATEGORY;
      }
    }
    if (!row.cashbox) row.cashbox = defaultCashbox;
    else if (cashboxes.length) {
      const known = matchOption(cashboxes, row.cashbox);
      if (known) row.cashbox = known;
      else result.warnings.push(`Caixa "${row.cashbox}" não está na lista de caixas.`);
    }
    if (row.bank) row.bank = matchOption(banks, row.bank) || row.bank;
    if (row.payment) row.payment = matchOption(payments, row.payment) || row.payment;
    return result;
  });

  // Duplicidades: contra o que já existe (no alcance do usuário) e dentro da própria planilha.
  const dates = [...new Set(results.filter((item) => item.row.date).map((item) => item.row.date))];
  const existing = dates.length
    ? await FinanceEntry.find({ ...recordScope(req), date: { $in: dates } }).select("date description value type").lean()
    : [];
  const existingKeys = new Set(existing.map((entry) => duplicateKey(entry)));
  const seen = new Set<string>();
  for (const result of results) {
    if (result.errors.length) continue;
    const key = duplicateKey(result.row);
    if (existingKeys.has(key)) result.duplicate = "existing";
    else if (seen.has(key)) result.duplicate = "file";
    seen.add(key);
  }
  return results;
}

/** Cria na lista as categorias novas (do jeito que vieram na planilha). */
async function createCategories(results: ImportResult[]) {
  for (const type of ["income", "expense"] as const) {
    const list = type === "income" ? "incomeCategory" : "expenseCategory";
    const labels = new Map<string, string>();
    results.filter((item) => item.row.type === type && item.newCategory).forEach((item) => {
      if (!labels.has(fold(item.newCategory))) labels.set(fold(item.newCategory), item.newCategory);
    });
    if (!labels.size) continue;
    const existing = await OptionItem.find({ list }).select("value label order").lean();
    let order = existing.reduce((max, item) => Math.max(max, item.order), -1);
    const values = new Set(existing.map((item) => item.value));
    for (const label of labels.values()) {
      if (matchOption(existing, label)) continue;
      let value = label;
      for (let n = 2; values.has(value); n += 1) value = `${label} ${n}`;
      values.add(value);
      order += 1;
      await OptionItem.create({ list, value, label, order });
      results.filter((item) => item.row.type === type && fold(item.newCategory) === fold(label)).forEach((item) => {
        item.row.category = value;
      });
    }
  }
}

/**
 * POST /finance/import — `{ rows, dryRun?, unknownCategories?: "create" | "default", cashbox? }`.
 * Cada linha vira um lançamento (ou as parcelas dele, se vier "parcelas"); todas ficam com o
 * mesmo `importBatchId` para poder desfazer. `dryRun` devolve só a análise (prévia).
 * Duplicadas são puladas, a não ser que a linha venha com `force: true`.
 */
export async function importEntries(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawRows = Array.isArray(body.rows) ? body.rows : [];
    if (!rawRows.length) {
      res.status(400).json({ error: "Nenhuma linha para importar." });
      return;
    }
    if (rawRows.length > IMPORT_MAX_ROWS) {
      res.status(400).json({ error: `Importe no máximo ${IMPORT_MAX_ROWS} linhas por vez.` });
      return;
    }
    const unknownCategories = body.unknownCategories === "create" ? "create" : "default";
    const defaultCashbox = typeof body.cashbox === "string" ? body.cashbox.trim().slice(0, 60) : "";
    const results = await analyzeImport(req, rawRows, unknownCategories, defaultCashbox);
    const forced = new Set(rawRows.map((raw, index) => ((raw as RawImportRow)?.force === true ? index : -1)).filter((index) => index >= 0));

    if (body.dryRun === true) {
      res.json({ data: { results } });
      return;
    }

    const selected = results.filter((item, index) => !item.errors.length && (!item.duplicate || forced.has(index)));
    const total = selected.reduce((sum, item) => sum + item.row.installments, 0);
    if (total > IMPORT_MAX_ENTRIES) {
      res.status(400).json({ error: `A importação geraria ${total} lançamentos; o máximo é ${IMPORT_MAX_ENTRIES}.` });
      return;
    }
    if (unknownCategories === "create") await createCategories(selected);

    const batchId = new Types.ObjectId();
    const ownerId = req.user!._id;
    const rules = await lateRules();
    const docs: IFinanceEntry[] = [];
    const failed: { line: number; message: string }[] = [];
    let imported = 0;
    for (const item of selected) {
      const { row } = item;
      const base: Partial<IFinanceEntry> = {
        type: row.type,
        description: row.description,
        client: row.client,
        category: row.category,
        value: row.value,
        date: row.date,
        status: row.status,
        payment: row.payment,
        cashbox: row.cashbox,
        bank: row.bank,
        notes: row.notes,
        importBatchId: batchId,
        ...(row.paidAt ? { paidAt: row.paidAt } : {}),
      };
      // Mesma regra do lançamento manual: parcelas mensais a partir da data, a 1ª com a situação informada.
      const rowDocs =
        row.installments > 1
          ? await buildInstalledEntries(ownerId, base, {}, row.installments, rules)
          : [new FinanceEntry({ ...base, ownerId, ...(row.installment ? { installment: row.installment } : {}) })];
      if (row.installments <= 1) applySettlement(rowDocs[0], rules);
      try {
        await Promise.all(rowDocs.map((doc) => doc.validate()));
        docs.push(...rowDocs);
        imported += 1;
      } catch (error) {
        failed.push({ line: item.line, message: error instanceof Error ? error.message : "Linha inválida." });
      }
    }
    for (let start = 0; start < docs.length; start += 500) await FinanceEntry.insertMany(docs.slice(start, start + 500));

    const errors = results.filter((item) => item.errors.length).map((item) => ({ line: item.line, message: item.errors.map((error) => error.message).join(" ") }));
    res.status(201).json({
      data: {
        batchId: docs.length ? String(batchId) : "",
        imported,
        entries: docs.length,
        skipped: results.filter((item, index) => !item.errors.length && item.duplicate && !forced.has(index)).length,
        errors: [...errors, ...failed],
      },
    });
  } catch (error) {
    next(error);
  }
}

/** GET /finance/imports — últimas importações (para desfazer depois). */
export async function listImports(req: Request, res: Response, next: NextFunction) {
  try {
    const rows = await FinanceEntry.aggregate<{ _id: Types.ObjectId; count: number; createdAt: Date; first: string; last: string }>([
      { $match: { ...recordScope(req), importBatchId: { $exists: true } } },
      { $group: { _id: "$importBatchId", count: { $sum: 1 }, createdAt: { $min: "$createdAt" }, first: { $min: "$date" }, last: { $max: "$date" } } },
      { $sort: { createdAt: -1 } },
      { $limit: 5 },
    ]);
    res.json({ data: rows.map((row) => ({ batchId: String(row._id), count: row.count, createdAt: row.createdAt, firstDate: row.first, lastDate: row.last })) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /finance/import/:batchId — desfaz uma importação (apaga os lançamentos daquele lote). */
export async function undoImport(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.batchId)) {
      res.status(400).json({ error: "Importação inválida." });
      return;
    }
    const result = await FinanceEntry.deleteMany({ ...recordScope(req), importBatchId: new Types.ObjectId(req.params.batchId) });
    if (!result.deletedCount) {
      res.status(404).json({ error: "Importação não encontrada ou já desfeita." });
      return;
    }
    res.json({ data: { deleted: result.deletedCount } });
  } catch (error) {
    next(error);
  }
}

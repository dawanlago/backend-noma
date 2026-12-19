import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import { accessEnded, BUILTIN_ROLE_NAMES, defaultAccess } from "../lib/access";
import {
  addDays,
  addMonths,
  chargeState,
  courtesyAccessUntil,
  courtesyState,
  isDate,
  isPixKey,
  monthsUntil,
  normalizePixKey,
  pixPayload,
  reportTotals,
  revenueByMonth,
  sumCents,
  todayBR,
} from "../lib/backoffice";
import { emailConfigured, sendMail } from "../lib/email";
import { createOrganization } from "../lib/organizations";
import { clientIp, createRateLimiter, isScriptToken, newScriptToken } from "../lib/scriptShare";
import {
  BackofficeLog,
  BackofficeSettings,
  Charge,
  CHARGE_METHODS,
  Courtesy,
  type IBackofficeSettings,
  type ICharge,
  type ICourtesy,
} from "../models/Backoffice";
import Organization, { type IOrganization } from "../models/Organization";
import User from "../models/User";
import type { UserRole } from "../types";
import { appUrl, hashToken } from "./auth.controller";

/** Erro com status, para as validações ficarem em linha. */
class Fail extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Handler = (req: Request, res: Response) => Promise<void>;

const handle = (action: Handler) => (req: Request, res: Response, next: NextFunction) => {
  action(req, res).catch((error) => {
    if (error instanceof Fail) res.status(error.status).json({ error: error.message });
    else next(error);
  });
};

const text = (value: unknown, max = 300) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 86_400_000;
const brDate = (date: string) => date.split("-").reverse().join("/");
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const log = (req: Request, message: string) => BackofficeLog.create({ email: req.backoffice!.email, text: message });

async function settings(): Promise<IBackofficeSettings> {
  return (await BackofficeSettings.findOneAndUpdate({ key: "main" }, { $setOnInsert: { key: "main" } }, { upsert: true, returnDocument: "after" }).lean())!;
}

/* ---------- Usuários e contas ---------- */

/** GET /backoffice/users?q=&accountId=&status=active|blocked|unused&page=&limit= */
export const listUsers = handle(async (req, res) => {
  const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const filter: Record<string, unknown> = {};
  const q = text(req.query.q, 100);
  if (q) filter.$or = ["name", "email"].map((key) => ({ [key]: { $regex: escapeRegex(q), $options: "i" } }));
  if (isValidObjectId(req.query.accountId) && req.query.accountId) filter["memberships.orgId"] = new Types.ObjectId(String(req.query.accountId));
  if (req.query.status === "active") filter.isActive = { $ne: false };
  if (req.query.status === "blocked") filter.isActive = false;
  if (req.query.status === "unused") filter.lastSeenAt = null;
  const [users, total, orgs] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select("name email avatarUrl isActive isSuperAdmin memberships.orgId memberships.role lastSeenAt createdAt")
      .lean(),
    User.countDocuments(filter),
    Organization.find().select("name").lean(),
  ]);
  const names = new Map(orgs.map((org) => [String(org._id), org.name]));
  res.json({
    data: users.map((user) => ({
      _id: String(user._id),
      name: user.name,
      email: user.email,
      avatarUrl: user.avatarUrl || "",
      isActive: user.isActive !== false,
      isSuperAdmin: Boolean(user.isSuperAdmin),
      accounts: (user.memberships || [])
        .filter((item) => names.has(String(item.orgId)))
        .map((item) => ({ _id: String(item.orgId), name: names.get(String(item.orgId)), role: BUILTIN_ROLE_NAMES[item.role] || item.role })),
      lastSeenAt: user.lastSeenAt || null,
      createdAt: user.createdAt,
    })),
    total,
    page,
    limit,
  });
});

/** "blocked" (bloqueada à mão), "ended" (cortesia terminou), "inactive" (desativada no sistema) ou "active". */
function accountState(org: { isActive: boolean; blockedAt?: Date | null; accessUntil?: Date | null }) {
  if (org.blockedAt) return "blocked";
  if (accessEnded(org)) return "ended";
  return org.isActive ? "active" : "inactive";
}

type LeanOrg = Pick<IOrganization, "_id" | "name" | "kind" | "isActive" | "isPrimary" | "external" | "accessUntil" | "blockedAt" | "contact" | "createdAt">;

const ACCOUNT_FIELDS = "name kind isActive isPrimary external accessUntil blockedAt contact createdAt";

/** Conta com os números que a lista mostra. */
function accountJson(org: LeanOrg, info: { users: number; courtesies: ICourtesy[]; charges: ICharge[] }, today = todayBR()) {
  const courtesy = info.courtesies.find((item) => courtesyState(item, today) === "active");
  const overdue = info.charges.filter((charge) => chargeState(charge, today) === "overdue");
  const open = info.charges.filter((charge) => chargeState(charge, today) === "open");
  return {
    _id: String(org._id),
    name: org.name,
    kind: org.kind === "pessoal" ? "pessoal" : "empresa",
    isActive: org.isActive,
    isPrimary: Boolean(org.isPrimary),
    external: Boolean(org.external),
    contact: { name: org.contact?.name || "", email: org.contact?.email || "", phone: org.contact?.phone || "" },
    createdAt: org.createdAt,
    users: info.users,
    state: accountState(org),
    courtesy: courtesy ? { endsAt: courtesy.endsAt } : null,
    overdue: { count: overdue.length, cents: sumCents(overdue) },
    open: { count: open.length, cents: sumCents(open) },
  };
}

/** GET /backoffice/accounts — todas as contas, com pessoas, cortesia e cobranças. */
export const listAccounts = handle(async (_req, res) => {
  const [orgs, users, courtesies, charges] = await Promise.all([
    Organization.find().sort({ name: 1 }).select(ACCOUNT_FIELDS).lean(),
    User.aggregate<{ _id: Types.ObjectId; count: number }>([{ $unwind: "$memberships" }, { $group: { _id: "$memberships.orgId", count: { $sum: 1 } } }]),
    Courtesy.find({ revokedAt: null }).lean(),
    Charge.find({ status: "open", accountId: { $ne: null } }).lean(),
  ]);
  const counts = new Map(users.map((row) => [String(row._id), row.count]));
  const of = <T extends { accountId?: unknown }>(list: T[], id: unknown) => list.filter((item) => String(item.accountId) === String(id));
  const today = todayBR();
  res.json({
    data: orgs.map((org) => accountJson(org, { users: counts.get(String(org._id)) || 0, courtesies: of(courtesies, org._id), charges: of(charges, org._id) }, today)),
  });
});

async function findAccount(req: Request) {
  const org = isValidObjectId(req.params.id) ? await Organization.findById(req.params.id) : null;
  if (!org) throw new Fail(404, "Conta não encontrada.");
  return org;
}

/** GET /backoffice/accounts/:id — ficha: pessoas, cobranças e cortesias. */
export const getAccount = handle(async (req, res) => {
  const org = await findAccount(req);
  const [users, courtesies, charges] = await Promise.all([
    User.find({ "memberships.orgId": org._id }).sort({ createdAt: 1 }).select("name email isActive isSuperAdmin memberships.orgId memberships.role lastSeenAt createdAt").lean(),
    Courtesy.find({ accountId: org._id }).sort({ createdAt: -1 }).lean(),
    Charge.find({ accountId: org._id }).sort({ dueDate: -1, number: -1 }).lean(),
  ]);
  const today = todayBR();
  res.json({
    data: {
      ...accountJson(org.toObject() as unknown as LeanOrg, { users: users.length, courtesies, charges }, today),
      people: users.map((user) => {
        const role = (user.memberships || []).find((item) => String(item.orgId) === String(org._id))?.role || "seller";
        return {
          _id: String(user._id),
          name: user.name,
          email: user.email,
          role: BUILTIN_ROLE_NAMES[role] || role,
          isActive: user.isActive !== false,
          lastSeenAt: user.lastSeenAt || null,
          canInvite: canInvite(user, Boolean(org.external)),
          canRemove: Boolean(org.external) && (user.memberships || []).length > 1,
        };
      }),
      charges: charges.map((charge) => chargeJson(charge, today)),
      courtesies: courtesies.map((item) => courtesyJson(item, today)),
      receivedCents: sumCents(charges.filter((charge) => charge.status === "paid")),
    },
  });
});

interface NewAccount {
  name: string;
  kind: "empresa" | "pessoal";
  contact: { name: string; email: string; phone: string };
}

/** Dados de uma conta nova, conferidos antes de gravar qualquer coisa. */
async function newAccountFrom(body: Record<string, unknown>): Promise<NewAccount> {
  const input: NewAccount = {
    name: text(body.accountName, 120),
    kind: body.kind === "pessoal" ? "pessoal" : "empresa",
    contact: { name: text(body.contactName, 120), email: text(body.contactEmail, 200).toLowerCase(), phone: text(body.contactPhone, 30) },
  };
  if (!input.name) throw new Fail(400, "Informe o nome da conta.");
  if (!input.contact.name) throw new Fail(400, "Informe o nome do responsável.");
  if (!EMAIL.test(input.contact.email)) throw new Fail(400, "Informe um e-mail válido.");
  const existing = await User.findOne({ email: input.contact.email }).select("isActive").lean();
  if (existing?.isActive === false) throw new Fail(409, "Este e-mail é de um usuário bloqueado.");
  const same = await Organization.exists({ name: { $regex: `^${escapeRegex(input.name)}$`, $options: "i" } });
  if (same) throw new Fail(409, "Já existe uma conta com este nome.");
  return input;
}

/** Cria a conta isolada das empresas da casa e o responsável como administrador. `invite` = link para criar a senha. */
async function openAccount(req: Request, input: NewAccount) {
  const org = await createOrganization({ name: input.name, kind: input.kind });
  await Organization.updateOne({ _id: org._id }, { $set: { external: true, contact: input.contact } });
  return { orgId: org._id, invite: (await grantAccess(req, org._id, input.contact)).invite };
}

/**
 * Põe a pessoa na conta. Quem já usa o Noma (inclusive na equipe de outra conta) continua com o mesmo
 * login e passa a trocar de conta pelo nome da empresa no topo; quem é novo recebe um link para criar a senha.
 */
async function grantAccess(req: Request, orgId: Types.ObjectId, person: { name: string; email: string }, role: UserRole = "admin") {
  const membership = { orgId, role, access: defaultAccess(role) };
  const existing = await User.findOne({ email: person.email }).select("_id").lean();
  if (existing) {
    const { modifiedCount } = await User.updateOne({ _id: existing._id, "memberships.orgId": { $ne: orgId } }, { $push: { memberships: membership } });
    return { userId: existing._id, invite: "", added: modifiedCount > 0 };
  }
  const user = await User.create({
    name: person.name,
    email: person.email,
    password: crypto.randomBytes(24).toString("base64url"),
    role: "seller",
    memberships: [membership],
  });
  return { userId: user._id, invite: await inviteLink(req, user._id), added: true };
}

/**
 * POST /backoffice/accounts { accountName, contactName, contactEmail, contactPhone?, kind?, sendInvite?, billing }
 * billing: "paid" { amountCents, dueDate, months } | "courtesy" { endsAt?, blockOnEnd?, reason? } | "none"
 */
export const createAccount = handle(async (req, res) => {
  const body = req.body || {};
  const input = await newAccountFrom(body);
  const today = todayBR();
  // Tudo conferido antes: um erro na cobrança não pode deixar a conta criada pela metade.
  const paid =
    body.billing === "paid"
      ? await chargeFields({ customerName: input.name, customerEmail: input.contact.email, description: text(body.description, 300) || "Assinatura do Noma", amountCents: body.amountCents, dueDate: body.dueDate }, false)
      : null;
  const months = paid ? chargeMonths(body.months) : 0;
  const endsAt = body.billing === "courtesy" ? courtesyEnd(body.endsAt, today) : "";

  const { orgId, invite } = await openAccount(req, input);
  if (paid) await insertCharges(req, { ...paid, accountId: orgId }, months);
  if (body.billing === "courtesy") {
    const courtesy = await Courtesy.create({
      accountId: orgId,
      accountName: input.name,
      contactName: input.contact.name,
      contactEmail: input.contact.email,
      startsAt: today,
      endsAt,
      blockOnEnd: body.blockOnEnd === true,
      reason: text(body.reason, 500),
      newAccount: true,
      createdBy: req.backoffice!.email,
    });
    await applyAccess(courtesy);
  }
  let emailed = false;
  if (invite && body.sendInvite === true && emailConfigured()) {
    emailed = await mailInvite({ contactEmail: input.contact.email, contactName: input.contact.name, accountName: input.name, endsAt }, invite)
      .then(() => true)
      .catch((error) => (console.error("[backoffice:convite]", error), false));
  }
  await log(req, `Criou a conta ${input.name}${paid ? ` (${months === 1 ? "1 cobrança" : `${months} mensalidades`} de ${money(paid.amountCents!)})` : body.billing === "courtesy" ? " (cortesia)" : ""}`);
  res.status(201).json({ data: { _id: String(orgId), invite, emailed } });
});

/** PATCH /backoffice/accounts/:id { name?, contactName?, contactEmail?, contactPhone?, block? } */
export const updateAccount = handle(async (req, res) => {
  const org = await findAccount(req);
  const body = req.body || {};
  if (typeof body.block === "boolean") {
    if (body.block && org.isPrimary) throw new Fail(400, "A empresa principal da Noma não pode ser bloqueada.");
    org.blockedAt = body.block ? org.blockedAt || new Date() : null;
    await org.save();
    await log(req, `${body.block ? "Bloqueou" : "Liberou"} a conta ${org.name}`);
  } else {
    if (body.name !== undefined) {
      const name = text(body.name, 120);
      if (!name) throw new Fail(400, "Informe o nome da conta.");
      org.name = name;
    }
    const email = body.contactEmail === undefined ? org.contact?.email || "" : text(body.contactEmail, 200).toLowerCase();
    if (email && !EMAIL.test(email)) throw new Fail(400, "E-mail do responsável inválido.");
    org.set("contact", {
      name: body.contactName === undefined ? org.contact?.name || "" : text(body.contactName, 120),
      email,
      phone: body.contactPhone === undefined ? org.contact?.phone || "" : text(body.contactPhone, 30),
    });
    await org.save();
    await Courtesy.updateMany({ accountId: org._id }, { $set: { accountName: org.name } });
    await log(req, `Editou a conta ${org.name}`);
  }
  res.json({ data: { _id: String(org._id) } });
});

/** Só quem nasceu numa conta externa e nunca entrou: o link de convite troca a senha. */
function canInvite(user: { lastSeenAt?: Date | null; isSuperAdmin?: boolean; isActive?: boolean; memberships?: unknown[] }, external: boolean) {
  return external && !user.lastSeenAt && !user.isSuperAdmin && user.isActive !== false && user.memberships?.length === 1;
}

/** Só contas de clientes: nas empresas da Noma, a equipe é cuidada em Usuários, dentro do sistema. */
async function findClientAccount(req: Request) {
  const org = await findAccount(req);
  if (!org.external) throw new Fail(400, "Nas empresas da Noma, as pessoas são adicionadas em Usuários e acessos, dentro do sistema.");
  return org;
}

/** POST /backoffice/accounts/:id/users { name, email, role?, sendInvite? } — dá acesso à conta (quem já usa o Noma mantém o login). */
export const addPerson = handle(async (req, res) => {
  const org = await findClientAccount(req);
  const body = req.body || {};
  const email = text(body.email, 200).toLowerCase();
  if (!EMAIL.test(email)) throw new Fail(400, "Informe um e-mail válido.");
  const role: UserRole = body.role === "manager" || body.role === "seller" ? body.role : "admin";
  const existing = await User.findOne({ email }).select("name isActive").lean();
  if (existing?.isActive === false) throw new Fail(409, "Este e-mail é de um usuário bloqueado.");
  const name = existing?.name || text(body.name, 120);
  if (!name) throw new Fail(400, "Esta pessoa ainda não usa o Noma: informe o nome dela.");
  const { invite, added } = await grantAccess(req, org._id, { name, email }, role);
  if (!added) throw new Fail(409, "Esta pessoa já tem acesso a esta conta.");
  let emailed = false;
  if (invite && body.sendInvite === true && emailConfigured()) {
    emailed = await mailInvite({ contactEmail: email, contactName: name, accountName: org.name, endsAt: "" }, invite)
      .then(() => true)
      .catch((error) => (console.error("[backoffice:convite]", error), false));
  }
  await log(req, `Deu acesso à conta ${org.name} para ${email}`);
  res.status(201).json({ data: { name, invite, emailed } });
});

/** DELETE /backoffice/accounts/:id/users/:userId — tira o acesso a esta conta (o login e as outras contas continuam). */
export const removePerson = handle(async (req, res) => {
  const org = await findClientAccount(req);
  const user = isValidObjectId(req.params.userId) ? await User.findOne({ _id: req.params.userId, "memberships.orgId": org._id }).select("email").lean() : null;
  if (!user) throw new Fail(404, "Pessoa não encontrada nesta conta.");
  // Ninguém fica sem conta nenhuma por aqui: para isso existe o bloqueio da conta.
  const { modifiedCount } = await User.updateOne({ _id: user._id, "memberships.1": { $exists: true } }, { $pull: { memberships: { orgId: org._id } } });
  if (!modifiedCount) throw new Fail(409, "Esta é a única conta desta pessoa. Para tirar o acesso, bloqueie a conta.");
  await log(req, `Tirou o acesso de ${user.email} à conta ${org.name}`);
  res.json({ data: { ok: true } });
});

/** POST /backoffice/accounts/:id/users/:userId/invite — novo link para quem ainda não criou a senha. */
export const invitePerson = handle(async (req, res) => {
  const org = await findAccount(req);
  const user = isValidObjectId(req.params.userId)
    ? await User.findOne({ _id: req.params.userId, "memberships.orgId": org._id }).select("name email lastSeenAt isSuperAdmin isActive memberships").lean()
    : null;
  if (!user) throw new Fail(404, "Pessoa não encontrada nesta conta.");
  if (!canInvite(user, Boolean(org.external))) throw new Fail(409, "Esta pessoa já usa o sistema. Ela pode usar “Esqueci a senha” no login.");
  const invite = await inviteLink(req, user._id);
  await log(req, `Gerou um novo convite para ${user.email}`);
  res.json({ data: { invite } });
});

/* ---------- Cobranças ---------- */

function chargeJson(charge: ICharge, today = todayBR()) {
  return { ...charge, _id: String(charge._id), accountId: charge.accountId ? String(charge.accountId) : "", state: chargeState(charge, today) };
}

async function findCharge(req: Request) {
  const charge = isValidObjectId(req.params.id) ? await Charge.findById(req.params.id) : null;
  if (!charge) throw new Fail(404, "Cobrança não encontrada.");
  return charge;
}

/** Campos da cobrança enviados pelo formulário (só os que vieram, na edição). */
async function chargeFields(body: Record<string, unknown>, partial: boolean) {
  const fields: Partial<ICharge> = {};
  const has = (key: string) => !partial || body[key] !== undefined;
  if (has("customerName")) {
    fields.customerName = text(body.customerName, 120);
    if (!fields.customerName) throw new Fail(400, "Informe o nome do cliente.");
  }
  if (has("customerEmail")) {
    fields.customerEmail = text(body.customerEmail, 200).toLowerCase();
    if (fields.customerEmail && !EMAIL.test(fields.customerEmail)) throw new Fail(400, "E-mail do cliente inválido.");
  }
  if (has("description")) {
    fields.description = text(body.description, 300);
    if (!fields.description) throw new Fail(400, "Descreva a cobrança.");
  }
  if (has("amountCents")) {
    const amount = body.amountCents;
    if (!Number.isInteger(amount) || Number(amount) < 1 || Number(amount) > 1_000_000_000) throw new Fail(400, "Informe um valor maior que zero.");
    fields.amountCents = Number(amount);
  }
  if (has("dueDate")) {
    if (!isDate(body.dueDate)) throw new Fail(400, "Informe a data de vencimento.");
    fields.dueDate = body.dueDate;
  }
  if (body.notes !== undefined) fields.notes = text(body.notes, 2000);
  if (body.accountId !== undefined) {
    const id = text(body.accountId);
    if (id && !(isValidObjectId(id) && (await Organization.exists({ _id: id })))) throw new Fail(400, "Conta não encontrada.");
    fields.accountId = id ? new Types.ObjectId(id) : null;
  }
  return fields;
}

function chargeMonths(value: unknown) {
  const months = value === undefined ? 1 : Number(value);
  if (!Number.isInteger(months) || months < 1 || months > 36) throw new Fail(400, "Gere de 1 a 36 mensalidades por vez.");
  return months;
}

/** Grava a cobrança (ou as mensalidades, uma por mês no mesmo dia). */
async function insertCharges(req: Request, fields: Partial<ICharge>, months: number) {
  // Reserva os números de uma vez: duas pessoas gerando juntas não repetem.
  const counter = await BackofficeSettings.findOneAndUpdate({ key: "main" }, { $inc: { lastChargeNumber: months } }, { upsert: true, returnDocument: "after" }).lean();
  const first = counter!.lastChargeNumber - months + 1;
  const groupId = months > 1 ? crypto.randomUUID() : "";
  return Charge.insertMany(
    Array.from({ length: months }, (_, index) => ({
      ...fields,
      dueDate: addMonths(fields.dueDate!, index),
      number: first + index,
      token: newScriptToken(),
      groupId,
      installment: index + 1,
      installments: months,
      createdBy: req.backoffice!.email,
    })),
  );
}

/** GET /backoffice/charges */
export const listCharges = handle(async (_req, res) => {
  const charges = await Charge.find().sort({ dueDate: -1, number: -1 }).limit(5000).lean();
  const today = todayBR();
  res.json({ data: charges.map((charge) => chargeJson(charge, today)) });
});

/** POST /backoffice/charges { customerName, customerEmail, description, amountCents, dueDate, accountId?, notes?, months? } */
export const createCharges = handle(async (req, res) => {
  const fields = await chargeFields(req.body || {}, false);
  const months = chargeMonths(req.body?.months);
  const created = await insertCharges(req, fields, months);
  await log(req, `Gerou ${months === 1 ? "a cobrança" : `${months} mensalidades`} de ${money(fields.amountCents!)} para ${fields.customerName}`);
  res.status(201).json({ data: created.map((charge) => chargeJson(charge.toObject() as ICharge)) });
});

/** PATCH /backoffice/charges/:id — edita os dados ou muda a situação ({ action: "pay"|"reopen"|"cancel" }). */
export const updateCharge = handle(async (req, res) => {
  const charge = await findCharge(req);
  const action = req.body?.action;
  if (action === "pay") {
    if (charge.status !== "open") throw new Fail(409, "Esta cobrança não está em aberto.");
    const paidDate = isDate(req.body.paidDate) ? req.body.paidDate : todayBR();
    if (paidDate > todayBR()) throw new Fail(400, "A data do pagamento não pode ser no futuro.");
    charge.set({ status: "paid", paidDate, method: CHARGE_METHODS.includes(req.body.method) ? req.body.method : "pix" });
    await log(req, `Marcou como paga a cobrança nº ${charge.number} (${charge.customerName}, ${money(charge.amountCents)})`);
  } else if (action === "reopen") {
    charge.set({ status: "open", paidDate: "", method: "" });
    await log(req, `Reabriu a cobrança nº ${charge.number} (${charge.customerName})`);
  } else if (action === "cancel") {
    if (charge.status === "paid") throw new Fail(409, "Reabra a cobrança antes de cancelar: ela está paga.");
    charge.set({ status: "canceled" });
    await log(req, `Cancelou a cobrança nº ${charge.number} (${charge.customerName})`);
  } else if (action === undefined) {
    if (charge.status !== "open") throw new Fail(409, "Só dá para editar cobranças em aberto.");
    charge.set(await chargeFields(req.body || {}, true));
    await log(req, `Editou a cobrança nº ${charge.number} (${charge.customerName})`);
  } else {
    throw new Fail(400, "Ação inválida.");
  }
  await charge.save();
  res.json({ data: chargeJson(charge.toObject() as ICharge) });
});

/** POST /backoffice/charges/:id/send — manda a cobrança por e-mail, com o link de pagamento. */
export const sendCharge = handle(async (req, res) => {
  const charge = await findCharge(req);
  if (charge.status !== "open") throw new Fail(409, "Só dá para enviar cobranças em aberto.");
  if (!charge.customerEmail) throw new Fail(400, "Esta cobrança não tem e-mail do cliente.");
  if (!emailConfigured()) throw new Fail(503, "O envio de e-mail não está configurado no servidor.");
  const link = `${appUrl(req)}/cobranca/${charge.token}`;
  const lines = [`Olá, ${charge.customerName}!`, `Sua cobrança da Noma: ${charge.description}.`, `Valor: ${money(charge.amountCents)} · Vencimento: ${brDate(charge.dueDate)}`];
  await sendMail({
    to: charge.customerEmail,
    subject: `Cobrança nº ${charge.number} · ${money(charge.amountCents)} · Noma`,
    text: `${lines.join("\n\n")}\n\nVer e pagar: ${link}`,
    html: `${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}<p><a href="${link}" style="display:inline-block;padding:12px 20px;background:#1b1614;color:#fff;border-radius:999px;text-decoration:none;font-weight:600">Ver e pagar</a></p>`,
  });
  charge.sentAt = new Date();
  await charge.save();
  await log(req, `Enviou por e-mail a cobrança nº ${charge.number} para ${charge.customerEmail}`);
  res.json({ data: chargeJson(charge.toObject() as ICharge) });
});

const publicLimiter = createRateLimiter(30, 60_000);

/** GET /public/charges/:token — o que o cliente vê (sem notas internas, e-mail ou vínculos). */
export const publicCharge = handle(async (req, res) => {
  if (!publicLimiter.hit(`${clientIp(req.headers, req.ip)}`)) throw new Fail(429, "Muitos acessos. Espere um minuto.");
  const charge = isScriptToken(req.params.token) ? await Charge.findOne({ token: req.params.token }).lean() : null;
  if (!charge) throw new Fail(404, "Cobrança não encontrada.");
  const config = await settings();
  const open = charge.status === "open";
  res.json({
    data: {
      number: charge.number,
      customerName: charge.customerName,
      description: charge.description,
      amountCents: charge.amountCents,
      dueDate: charge.dueDate,
      paidDate: charge.paidDate,
      installment: charge.installment,
      installments: charge.installments,
      state: chargeState(charge),
      pix: open ? pixPayload({ key: config.pixKey, name: config.pixName, city: config.pixCity, amountCents: charge.amountCents, txid: `NOMA${charge.number}` }) : "",
      pixName: open ? config.pixName : "",
      instructions: open ? config.instructions : "",
    },
  });
});

/* ---------- Cortesias ---------- */

function courtesyJson(item: ICourtesy, today = todayBR()) {
  return { ...item, _id: String(item._id), accountId: String(item.accountId), state: courtesyState(item, today) };
}

async function findCourtesy(req: Request) {
  const item = isValidObjectId(req.params.id) ? await Courtesy.findById(req.params.id) : null;
  if (!item) throw new Fail(404, "Cortesia não encontrada.");
  return item;
}

function courtesyEnd(value: unknown, startsAt: string) {
  if (value === undefined || value === null || value === "") return "";
  if (!isDate(value)) throw new Fail(400, "Data de validade inválida.");
  if (value < startsAt) throw new Fail(400, "A validade precisa ser depois do início.");
  return value;
}

/** Leva a regra da cortesia para a conta (é o que o login consulta). */
const applyAccess = (item: Pick<ICourtesy, "accountId" | "endsAt" | "blockOnEnd" | "revokedAt">) =>
  Organization.updateOne({ _id: item.accountId }, { $set: { accessUntil: courtesyAccessUntil(item) } });

const INVITE_DAYS = 7;

/** Link para a pessoa criar a própria senha (o mesmo do "Esqueci a senha", com validade maior). */
async function inviteLink(req: Request, userId: Types.ObjectId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await User.updateOne({ _id: userId }, { $set: { resetTokenHash: hashToken(token), resetTokenExpiresAt: new Date(Date.now() + INVITE_DAYS * DAY) } });
  return `${appUrl(req)}/redefinir-senha?token=${token}`;
}

async function mailInvite(item: Pick<ICourtesy, "contactEmail" | "contactName" | "accountName" | "endsAt">, link: string) {
  const until = item.endsAt ? ` A cortesia vale até ${brDate(item.endsAt)}.` : "";
  const intro = `Sua conta "${item.accountName}" no Noma está pronta.${until}`;
  await sendMail({
    to: item.contactEmail,
    subject: "Sua conta no Noma está pronta",
    text: `Olá, ${item.contactName}!\n\n${intro}\n\nCrie a sua senha (o link vale por ${INVITE_DAYS} dias):\n${link}`,
    html: `<p>Olá, ${escapeHtml(item.contactName)}!</p><p>${escapeHtml(intro)}</p><p><a href="${link}" style="display:inline-block;padding:12px 20px;background:#1b1614;color:#fff;border-radius:999px;text-decoration:none;font-weight:600">Criar minha senha</a></p><p style="color:#666;font-size:13px">O link vale por ${INVITE_DAYS} dias.</p>`,
  });
}

export const listCourtesies = handle(async (_req, res) => {
  const items = await Courtesy.find().sort({ createdAt: -1 }).limit(2000).lean();
  const today = todayBR();
  res.json({ data: items.map((item) => courtesyJson(item, today)) });
});

/**
 * POST /backoffice/courtesies
 * Conta que já existe: { accountId, endsAt?, blockOnEnd?, reason? }
 * Conta nova: { accountName, contactName, contactEmail, kind?, sendInvite?, endsAt?, blockOnEnd?, reason? }
 */
export const createCourtesy = handle(async (req, res) => {
  const body = req.body || {};
  const startsAt = todayBR();
  const endsAt = courtesyEnd(body.endsAt, startsAt);
  const blockOnEnd = body.blockOnEnd === true;
  const common = { startsAt, endsAt, blockOnEnd, reason: text(body.reason, 500), createdBy: req.backoffice!.email };
  let invite = "";
  let emailed = false;
  let saved: ICourtesy;

  if (body.accountId) {
    const org = isValidObjectId(body.accountId) ? await Organization.findById(body.accountId).lean() : null;
    if (!org) throw new Fail(404, "Conta não encontrada.");
    if (org.isPrimary && blockOnEnd) throw new Fail(400, "A empresa principal da Noma não pode perder o acesso. Desmarque o bloqueio.");
    const current = await Courtesy.find({ accountId: org._id, revokedAt: null }).lean();
    if (current.some((item) => courtesyState(item) === "active")) throw new Fail(409, "Esta conta já tem uma cortesia ativa. Edite a que existe.");
    saved = (await Courtesy.create({ ...common, accountId: org._id, accountName: org.name })).toObject() as ICourtesy;
  } else {
    const input = await newAccountFrom(body);
    const opened = await openAccount(req, input);
    invite = opened.invite;
    saved = (await Courtesy.create({ ...common, accountId: opened.orgId, accountName: input.name, contactName: input.contact.name, contactEmail: input.contact.email, newAccount: true })).toObject() as ICourtesy;
    if (invite && body.sendInvite === true && emailConfigured()) {
      emailed = await mailInvite(saved, invite).then(() => true).catch((error) => (console.error("[backoffice:convite]", error), false));
    }
  }
  await applyAccess(saved);
  await log(req, `Deu cortesia para ${saved.accountName} (${endsAt ? `até ${brDate(endsAt)}` : "sem validade"})`);
  res.status(201).json({ data: { courtesy: courtesyJson(saved), invite, emailed } });
});

/** PATCH /backoffice/courtesies/:id { endsAt?, blockOnEnd?, reason?, revoke?, restore? } */
export const updateCourtesy = handle(async (req, res) => {
  const item = await findCourtesy(req);
  const body = req.body || {};
  const org = await Organization.findById(item.accountId).select("isPrimary").lean();
  if (!org) throw new Fail(404, "A conta desta cortesia não existe mais.");
  if (body.revoke === true) {
    item.revokedAt = item.revokedAt || new Date();
  } else {
    if (item.revokedAt && body.restore !== true) throw new Fail(409, "Esta cortesia foi encerrada. Reative para editar.");
    if (body.restore === true) {
      const others = await Courtesy.find({ accountId: item.accountId, _id: { $ne: item._id }, revokedAt: null }).lean();
      if (others.some((other) => courtesyState(other) === "active")) throw new Fail(409, "Esta conta já tem outra cortesia ativa.");
      item.revokedAt = null;
    }
    if (body.endsAt !== undefined) item.endsAt = courtesyEnd(body.endsAt, item.startsAt);
    if (typeof body.blockOnEnd === "boolean") item.blockOnEnd = body.blockOnEnd;
    if (body.reason !== undefined) item.reason = text(body.reason, 500);
    if (org.isPrimary && item.blockOnEnd) throw new Fail(400, "A empresa principal da Noma não pode perder o acesso. Desmarque o bloqueio.");
  }
  await item.save();
  await applyAccess(item);
  await log(req, body.revoke === true ? `Encerrou a cortesia de ${item.accountName}` : `Atualizou a cortesia de ${item.accountName} (${item.endsAt ? `até ${brDate(item.endsAt)}` : "sem validade"})`);
  res.json({ data: courtesyJson(item.toObject() as ICourtesy) });
});

/** POST /backoffice/courtesies/:id/invite — novo link para quem ainda não criou a senha. */
export const renewInvite = handle(async (req, res) => {
  const item = await findCourtesy(req);
  const user = item.newAccount ? await User.findOne({ email: item.contactEmail, "memberships.orgId": item.accountId }).select("lastSeenAt isSuperAdmin memberships").lean() : null;
  // Só para contas que nasceram aqui e nunca entraram: este link troca a senha.
  if (!user || user.lastSeenAt || user.isSuperAdmin || user.memberships.length !== 1) throw new Fail(409, "Esta pessoa já usa o sistema. Ela pode usar “Esqueci a senha” no login.");
  const invite = await inviteLink(req, user._id);
  const emailed = req.body?.send === true && emailConfigured() ? await mailInvite(item, invite).then(() => true).catch(() => false) : false;
  await log(req, `Gerou um novo convite para ${item.contactEmail}`);
  res.json({ data: { invite, emailed } });
});

/* ---------- Painel, relatórios e ajustes ---------- */

/** GET /backoffice/dashboard */
export const dashboard = handle(async (_req, res) => {
  const today = todayBR();
  const month = today.slice(0, 7);
  const months = monthsUntil(month, 12);
  const previous = months[10];
  const since = new Date(`${months[0]}-01T00:00:00-03:00`);
  const [charges, courtesies, usersTotal, usersNew, usersActive, usersBefore, growth, accounts, recentUsers, logs] = await Promise.all([
    Charge.find().select("status dueDate paidDate amountCents method customerName number").lean(),
    Courtesy.find().lean(),
    User.countDocuments(),
    User.countDocuments({ createdAt: { $gte: new Date(`${month}-01T00:00:00-03:00`) } }),
    User.countDocuments({ lastSeenAt: { $gte: new Date(Date.now() - 7 * DAY) } }),
    User.countDocuments({ createdAt: { $lt: since } }),
    User.aggregate<{ _id: string; count: number }>([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "America/Sao_Paulo" } }, count: { $sum: 1 } } },
    ]),
    Organization.countDocuments({ isActive: true }),
    User.find().sort({ createdAt: -1 }).limit(5).select("name email createdAt").lean(),
    BackofficeLog.find().sort({ createdAt: -1 }).limit(8).lean(),
  ]);
  const revenue = revenueByMonth(charges, months);
  const open = charges.filter((charge) => chargeState(charge, today) === "open");
  const overdue = charges.filter((charge) => chargeState(charge, today) === "overdue");
  const active = courtesies.filter((item) => courtesyState(item, today) === "active");
  const soon = addDays(today, 15);
  const newByMonth = new Map(growth.map((row) => [row._id, row.count]));
  let running = usersBefore;
  const brief = (list: typeof charges) =>
    [...list]
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 5)
      .map((charge) => ({ _id: String(charge._id), number: charge.number, customerName: charge.customerName, amountCents: charge.amountCents, dueDate: charge.dueDate }));
  res.json({
    data: {
      month,
      receivedCents: revenue[11].receivedCents,
      receivedPreviousCents: revenue.find((row) => row.month === previous)!.receivedCents,
      open: { count: open.length, cents: sumCents(open) },
      overdue: { count: overdue.length, cents: sumCents(overdue) },
      users: { total: usersTotal, newThisMonth: usersNew, activeWeek: usersActive },
      accounts,
      courtesies: { active: active.length, endless: active.filter((item) => !item.endsAt).length },
      revenue,
      userGrowth: months.map((key) => ({ month: key, total: (running += newByMonth.get(key) || 0), added: newByMonth.get(key) || 0 })),
      overdueCharges: brief(overdue),
      nextCharges: brief(open),
      expiringCourtesies: active
        .filter((item) => item.endsAt && item.endsAt <= soon)
        .sort((a, b) => a.endsAt.localeCompare(b.endsAt))
        .slice(0, 5)
        .map((item) => ({ _id: String(item._id), accountName: item.accountName, endsAt: item.endsAt })),
      recentUsers: recentUsers.map((user) => ({ _id: String(user._id), name: user.name, email: user.email, createdAt: user.createdAt })),
      logs: logs.map((item) => ({ _id: String(item._id), email: item.email, text: item.text, createdAt: item.createdAt })),
    },
  });
});

/** GET /backoffice/reports?from=YYYY-MM-DD&to=YYYY-MM-DD */
export const reports = handle(async (req, res) => {
  const { from, to } = req.query;
  if (!isDate(from) || !isDate(to) || from > to) throw new Fail(400, "Escolha um período válido.");
  const months = monthsUntil(to.slice(0, 7), (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1);
  if (months.length > 36) throw new Fail(400, "Escolha um período de até 36 meses.");
  const range = { $gte: new Date(`${from}T00:00:00-03:00`), $lte: new Date(`${to}T23:59:59.999-03:00`) };
  const inRange = { $gte: from, $lte: to };
  const [charges, newUsers, newAccounts, courtesies] = await Promise.all([
    Charge.find({ $or: [{ dueDate: inRange }, { paidDate: inRange }] }).sort({ dueDate: 1, number: 1 }).lean(),
    User.countDocuments({ createdAt: range }),
    Organization.countDocuments({ createdAt: range }),
    Courtesy.countDocuments({ createdAt: range }),
  ]);
  const today = todayBR();
  // Nos meses das pontas, conta só o que cai dentro do período.
  const clipped = charges.map((charge) => ({
    ...charge,
    dueDate: charge.dueDate >= from && charge.dueDate <= to ? charge.dueDate : "",
    paidDate: charge.paidDate >= from && charge.paidDate <= to ? charge.paidDate : "",
  }));
  res.json({
    data: { ...reportTotals(charges, from, to, today), revenue: revenueByMonth(clipped, months), newUsers, newAccounts, courtesies, charges: charges.map((charge) => chargeJson(charge, today)) },
  });
});

const settingsJson = (config: IBackofficeSettings) => ({
  pixKey: config.pixKey,
  pixName: config.pixName,
  pixCity: config.pixCity,
  instructions: config.instructions,
  emailReady: emailConfigured(),
});

export const getSettings = handle(async (_req, res) => {
  res.json({ data: settingsJson(await settings()) });
});

/** PUT /backoffice/settings { pixKey, pixName, pixCity, instructions } */
export const saveSettings = handle(async (req, res) => {
  const pixKey = normalizePixKey(text(req.body?.pixKey, 100));
  const pixName = text(req.body?.pixName, 25);
  const pixCity = text(req.body?.pixCity, 15);
  if (text(req.body?.pixKey) && !isPixKey(pixKey)) throw new Fail(400, "Chave Pix inválida. Celular: use +55 e o DDD, ou (DDD) e o número.");
  if (pixKey && (!pixName || !pixCity)) throw new Fail(400, "Informe também o nome e a cidade de quem recebe.");
  const before = await settings();
  const saved = await BackofficeSettings.findOneAndUpdate(
    { key: "main" },
    { $set: { pixKey, pixName, pixCity, instructions: text(req.body?.instructions, 1000) } },
    { returnDocument: "after" },
  ).lean();
  await log(req, before.pixKey !== pixKey ? "Trocou a chave Pix das cobranças" : "Atualizou os dados de recebimento");
  res.json({ data: settingsJson(saved!) });
});

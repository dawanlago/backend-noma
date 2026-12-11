import type { Types } from "mongoose";
import AlertFired from "../../models/AlertFired";
import AlertQueue from "../../models/AlertQueue";
import AlertRule from "../../models/AlertRule";
import NoteSpace from "../../models/NoteSpace";
import Notification from "../../models/Notification";
import SpaceAlertPref from "../../models/SpaceAlertPref";
import SpaceMessage from "../../models/SpaceMessage";
import User from "../../models/User";
import { accessLevels, customRolesOf } from "../access";
import { emailConfigured, sendMail } from "../email";
import { currentOrgId } from "../tenant";
import { sendWhatsAppText, zapiReady } from "../zapi";
import { defaultPrefs, spaceDecision, splitByFrequency, type SpacePrefs } from "./prefs";
import { ruleMatches } from "./rules";
import type { AlertChannel, AlertEvent, AlertFrequency, RuleLike, SpaceAlertCategory } from "./types";

/*
 * Entrega dos avisos: aplica as preferências da pessoa no espaço (interruptor, tipo, canais e frequência)
 * e manda por cada canal — sino (Notification), e-mail (mesmo SMTP do relatório semanal), WhatsApp
 * (Z-API da empresa, se configurada) e conversa do espaço (SpaceMessage "system"). Quem não quer na hora
 * vai para a fila do resumo (AlertQueue). Nunca derruba a ação que gerou o aviso.
 */

export interface AlertPayload {
  type: string;
  title: string;
  body?: string;
  link?: string;
  /** Texto da mensagem automática na conversa do espaço (padrão: o título). */
  chatText?: string;
  meta?: { taskId?: unknown; projectId?: unknown };
}

export interface DeliveryTarget {
  userId: string;
  channels: AlertChannel[];
  frequency: AlertFrequency;
}

interface SpaceRef {
  _id: unknown;
  name: string;
}

const log = (where: string, error: unknown) => console.error(`[avisos:${where}]`, error instanceof Error ? error.message : error);

/** Preferências salvas de cada pessoa no espaço (sem documento = padrão). */
export async function loadSpacePrefs(spaceId: unknown, userIds: string[]): Promise<Map<string, SpacePrefs>> {
  const docs = userIds.length ? await SpaceAlertPref.find({ spaceId: String(spaceId), userId: { $in: userIds } }).lean() : [];
  const map = new Map<string, SpacePrefs>();
  for (const doc of docs) {
    map.set(String(doc.userId), {
      enabled: doc.enabled !== false,
      channels: Array.isArray(doc.channels) ? doc.channels : defaultPrefs().channels,
      frequency: doc.frequency || "instant",
      events: { ...defaultPrefs().events, ...(doc.events || {}) },
      phone: doc.phone || "",
    });
  }
  return map;
}

/** WhatsApp de cada pessoa (o número salvo em qualquer espaço dela). */
async function phonesOf(userIds: string[]) {
  if (!userIds.length) return new Map<string, string>();
  const docs = await SpaceAlertPref.find({ userId: { $in: userIds }, phone: { $ne: "" } }).select("userId phone").lean();
  return new Map(docs.map((doc) => [String(doc.userId), doc.phone]));
}

const absolute = (link?: string) => {
  const base = (process.env.FRONTEND_URL || "").replace(/\/+$/, "");
  return link && base ? `${base}${link}` : "";
};

/** Manda agora por sistema, e-mail e WhatsApp (cada pessoa pelos canais dela). */
export async function sendNow(targets: { userId: string; channels: AlertChannel[] }[], payload: AlertPayload) {
  const by = (channel: AlertChannel) => targets.filter((target) => target.channels.includes(channel)).map((target) => target.userId);
  const system = by("system");
  if (system.length) {
    await Notification.insertMany(system.map((userId) => ({ userId, type: payload.type, title: payload.title, body: payload.body || "", link: payload.link || "" }))).catch((error) =>
      log("sistema", error),
    );
  }
  const text = [payload.body, absolute(payload.link)].filter(Boolean).join("\n\n");
  const email = by("email");
  if (email.length && emailConfigured()) {
    const users = await User.find({ _id: { $in: email }, isActive: true }).select("email").lean();
    await Promise.allSettled(users.filter((user) => user.email).map((user) => sendMail({ to: user.email, subject: payload.title, text: text || payload.title })));
  }
  const whatsapp = by("whatsapp");
  if (whatsapp.length && (await zapiReady())) {
    const phones = await phonesOf(whatsapp);
    await Promise.allSettled(
      whatsapp
        .map((id) => phones.get(id))
        .filter((phone): phone is string => Boolean(phone))
        .map((phone) => sendWhatsAppText(phone, [`*${payload.title}*`, text].filter(Boolean).join("\n"))),
    );
  }
}

/** Uma mensagem automática na conversa do espaço. */
export async function postToSpace(spaceId: unknown, payload: AlertPayload) {
  try {
    const text = (payload.chatText || payload.title).slice(0, 4000);
    await SpaceMessage.create({
      spaceId: String(spaceId),
      kind: "system",
      text,
      refs: [],
      meta: { taskId: payload.meta?.taskId ? String(payload.meta.taskId) : undefined, projectId: payload.meta?.projectId ? String(payload.meta.projectId) : undefined, link: payload.link || "" },
    });
  } catch (error) {
    log("conversa", error);
  }
}

/** Guarda para o resumo diário/semanal. */
async function queue(targets: DeliveryTarget[], payload: AlertPayload, space: SpaceRef | null) {
  const rows = targets
    .filter((target) => target.frequency !== "instant" && target.channels.length)
    .map((target) => ({
      userId: target.userId,
      spaceId: space?._id,
      spaceName: space?.name || "",
      frequency: target.frequency,
      channels: target.channels,
      title: payload.title,
      body: payload.body || "",
      link: payload.link || "",
    }));
  if (rows.length) await AlertQueue.insertMany(rows).catch((error) => log("fila", error));
}

/**
 * Entrega para cada pessoa pelos canais dela: o que é "na hora" sai já, o resto vai para o resumo.
 * A conversa do espaço recebe uma mensagem só (não uma por pessoa), salvo `skipSpacePost`.
 */
export async function dispatch(targets: DeliveryTarget[], payload: AlertPayload, space: SpaceRef | null, options: { skipSpacePost?: boolean } = {}) {
  const now: { userId: string; channels: AlertChannel[] }[] = [];
  const later: DeliveryTarget[] = [];
  let post = false;
  for (const target of targets) {
    const split = splitByFrequency({ deliver: true, channels: target.channels, frequency: target.frequency });
    if (split.now.includes("space")) post = true;
    const personal = split.now.filter((channel) => channel !== "space");
    if (personal.length) now.push({ userId: target.userId, channels: personal });
    if (split.later.length) later.push({ ...target, channels: split.later });
  }
  if (post && space && !options.skipSpacePost) await postToSpace(space._id, payload);
  if (now.length) await sendNow(now, payload);
  if (later.length) await queue(later, payload, space);
}

export interface SpaceNotifyInput {
  /** Espaço de onde vem o aviso. */
  id: unknown;
  category: SpaceAlertCategory;
  /** O aviso é uma menção a quem recebe (conta para "Só menções"). */
  mention?: boolean;
  /** Já há uma mensagem na conversa (ex.: a própria mensagem do chat): não posta outra. */
  noSpacePost?: boolean;
  chatText?: string;
}

/**
 * Avisos dos espaços (notas, mural, conversa, pessoas, conclusões): chamado por `notify()` quando o aviso
 * tem `space`. Filtra pelas preferências de cada pessoa naquele espaço e entrega pelos canais dela.
 */
export async function deliverSpaceAlert(userIds: string[], payload: AlertPayload, input: SpaceNotifyInput) {
  try {
    if (!currentOrgId() || !userIds.length) return;
    const space = await NoteSpace.findById(input.id).select("name").lean();
    if (!space) {
      await sendNow(userIds.map((userId) => ({ userId, channels: ["system"] })), payload);
      return;
    }
    const prefs = await loadSpacePrefs(space._id, userIds);
    const targets: DeliveryTarget[] = [];
    for (const userId of userIds) {
      const decision = spaceDecision(prefs.get(userId), input.category, Boolean(input.mention));
      if (decision.deliver) targets.push({ userId, channels: decision.channels, frequency: decision.frequency });
    }
    const skipSpacePost = input.noSpacePost || input.category === "chat" || Boolean(input.mention);
    await dispatch(targets, { ...payload, chatText: input.chatText || payload.chatText }, { _id: space._id, name: space.name }, { skipSpacePost });
  } catch (error) {
    log("espaço", error);
  }
}

/* ---------- Avisos personalizados ---------- */

type Levels = Record<string, string>;

/** Quem pode ver o registro do evento (nível do módulo: Todos / Só os meus / Sem acesso). */
export function canSeeEvent(levels: Levels | null, userId: string, event: Pick<AlertEvent, "area" | "ownerIds">) {
  if (!levels) return false;
  const level = event.area === "operacional" ? levels.projetos : levels.crm;
  if (level === "all") return true;
  if (level === "own") return (event.ownerIds || []).map(String).includes(userId);
  return false;
}

async function levelsOf(userIds: string[]): Promise<Map<string, Levels | null>> {
  const orgId = currentOrgId();
  const users = await User.find({ _id: { $in: userIds }, isActive: true }).select("memberships isSuperAdmin").lean();
  const roles = await customRolesOf(users.flatMap((user) => user.memberships || []));
  const map = new Map<string, Levels | null>();
  for (const user of users) {
    if (user.isSuperAdmin) {
      map.set(String(user._id), { projetos: "all", crm: "all" });
      continue;
    }
    const membership = (user.memberships || []).find((item) => String(item.orgId) === orgId);
    if (!membership) continue;
    const custom = membership.roleId ? roles.get(String(membership.roleId)) : undefined;
    map.set(String(user._id), accessLevels(membership, custom) as Levels);
  }
  return map;
}

/** Marca "já avisado"; false se já estava marcado. */
async function firstTime(key: string) {
  try {
    await AlertFired.create({ key });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

export interface RuleDeliveryOptions {
  /** Espaços que já receberam a mensagem deste acontecimento (ex.: conclusão no espaço do projeto). */
  postedSpaceIds?: string[];
}

/** Casa o evento com os avisos personalizados da empresa atual e entrega. Devolve quantas regras dispararam. */
export async function deliverRuleEvent(event: AlertEvent, options: RuleDeliveryOptions = {}) {
  try {
    if (!currentOrgId()) return 0;
    const candidates = await AlertRule.find({ enabled: true, event: event.type }).lean();
    const matched = (candidates as unknown as (RuleLike & { _id: Types.ObjectId })[]).filter((rule) => ruleMatches(rule, event));
    if (!matched.length) return 0;
    const owners = [...new Set(matched.map((rule) => String(rule.userId)))];
    const levels = await levelsOf(owners);
    const spaceIds = [...new Set(matched.map((rule) => String(rule.spaceId)))];
    const spaces = new Map((await NoteSpace.find({ _id: { $in: spaceIds } }).select("name").lean()).map((space) => [String(space._id), space]));
    const posted = new Set(options.postedSpaceIds || []);
    const payload: AlertPayload = {
      type: `alert_${event.type}`,
      title: event.title,
      body: event.body,
      link: event.link,
      chatText: event.title,
      meta: { taskId: event.taskId, projectId: event.projectId },
    };
    let fired = 0;
    for (const rule of matched) {
      const userId = String(rule.userId);
      const space = spaces.get(String(rule.spaceId));
      if (!space || !canSeeEvent(levels.get(userId) || null, userId, event)) continue;
      const prefs = (await loadSpacePrefs(space._id, [userId])).get(userId) || defaultPrefs();
      if (!prefs.enabled) continue;
      if (event.key && !(await firstTime(`${event.key}|${String(rule._id)}`))) continue;
      // Quem fez a ação não recebe aviso pessoal do que ele mesmo fez (a conversa do espaço ainda recebe).
      const isActor = event.actorId && String(event.actorId) === userId;
      const channels = rule.channels.filter((channel) => (channel === "space" ? !posted.has(String(space._id)) : !isActor));
      if (!channels.length) continue;
      await dispatch([{ userId, channels, frequency: prefs.frequency }], payload, { _id: space._id, name: space.name });
      if (channels.includes("space")) posted.add(String(space._id));
      fired += 1;
    }
    return fired;
  } catch (error) {
    log("regras", error);
    return 0;
  }
}

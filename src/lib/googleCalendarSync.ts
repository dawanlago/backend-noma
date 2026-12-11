import crypto from "crypto";
import { env } from "../config/env";
import GoogleCalendarSync from "../models/GoogleCalendarSync";
import type { ITask } from "../models/Task";
import Task from "../models/Task";
import User from "../models/User";
import { accessToken, calendarRequest, EVENTS_URL, GoogleAuthRevoked, TIME_ZONE } from "./googleCalendar";
import { acrossOrgs } from "./tenant";

/*
 * Sincronização de volta: Google Agenda → Noma.
 *
 * O Noma já empurra as atividades com data e hora para a agenda do responsável (syncTask). Aqui
 * lemos o que mudou na agenda dele (events.list com syncToken) e aplicamos nas atividades que o
 * próprio Noma criou (achadas pelo googleEventId): data, hora, duração, título e descrição.
 *
 * Quando roda:
 *  - aviso do Google (events.watch → POST /api/google/webhook), canal renovado antes de expirar;
 *  - a cada rodada do cron (/api/cron/tick), para quem não recebeu aviso recentemente;
 *  - ao abrir a Agenda e a cada poucos minutos enquanto ela está aberta (POST /api/google/sync).
 *
 * Sem laço: cada escrita do Noma guarda o etag devolvido pelo Google (Task.googleEtag); um evento
 * com esse mesmo etag é a nossa própria alteração e é ignorado. Além disso, se a atividade foi
 * alterada no Noma depois da última alteração do evento, vale a do Noma (ela é reenviada ao Google
 * pelo syncTask). A aplicação nunca chama o syncTask, então nada volta para o Google.
 *
 * Evento apagado no Google: a atividade continua no Noma (nada é apagado), mas fica desvinculada
 * (googleEventId vazio) e marcada com googleDetached para o Noma não recriar o evento.
 */

export const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
const WATCH_URL = `${EVENTS_URL}/watch`;
const STOP_URL = `${CALENDAR_BASE}/channels/stop`;
/** Canal pedido por 7 dias (máximo aceito pelo Google para eventos); renovado quando faltam menos de 2. */
const CHANNEL_TTL_SECONDS = 7 * 24 * 3600;
const RENEW_BEFORE_MS = 2 * 24 * 3600 * 1000;
const MAX_PAGES = 20;
const NOMA_FOOTER = "Criado pelo Noma.";

export interface GoogleEvent {
  id: string;
  etag?: string;
  status?: string;
  summary?: string;
  description?: string;
  updated?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
}

type TaskFields = Pick<ITask, "title" | "notes" | "dueDate" | "time" | "duration" | "googleEtag"> & { updatedAt?: Date | string };

export type InboundChange =
  | { action: "skip"; reason: "own-change" | "noma-newer" | "unchanged" }
  | { action: "detach" }
  | { action: "update"; set: Partial<Pick<ITask, "title" | "notes" | "dueDate" | "time" | "duration" | "googleEtag">>; changed: string[] };

/** "2026-12-12T13:00:00-03:00" → { date: "2026-12-12", time: "13:00" } no fuso de Brasília. */
export function localDateTime(iso: string): { date: string; time: string } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((part) => [part.type, part.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** O Google às vezes devolve a descrição em HTML (quando editada pelo site): volta para texto. */
export function htmlToText(value: string): string {
  if (!/<[a-z/][^>]*>/i.test(value)) return value;
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Descrição do evento → anotações da atividade (tira o rodapé "Criado pelo Noma." e o link da negociação). */
export function notesFromDescription(description: string | undefined): string {
  let text = htmlToText(description || "").replace(/\r\n/g, "\n");
  text = text.replace(/\s*Criado pelo Noma\.\s*$/, "");
  // Bloco "Negociação: <nome>\n<link>/crm/<id>" que o Noma acrescenta (ver eventBody).
  text = text.replace(/(^|\n)\s*Negociação: [^\n]*(\n\s*https?:\/\/\S*\/crm\/\S*)?\s*$/, "");
  return text.trim();
}

const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

/** Decide o que fazer com a atividade a partir do evento lido do Google. Pura (testada). */
export function eventToTaskChange(event: GoogleEvent, task: TaskFields): InboundChange {
  if (event.status === "cancelled") return { action: "detach" };
  // Nossa própria escrita voltando do Google.
  if (event.etag && task.googleEtag && event.etag === task.googleEtag) return { action: "skip", reason: "own-change" };
  // A atividade mudou no Noma depois: vale a do Noma (o syncTask já a mandou/vai mandar ao Google).
  const eventUpdated = event.updated ? Date.parse(event.updated) : NaN;
  const taskUpdated = task.updatedAt ? new Date(task.updatedAt).getTime() : NaN;
  if (!Number.isNaN(eventUpdated) && !Number.isNaN(taskUpdated) && taskUpdated > eventUpdated) return { action: "skip", reason: "noma-newer" };

  const set: Partial<Pick<ITask, "title" | "notes" | "dueDate" | "time" | "duration" | "googleEtag">> = {};
  const changed: string[] = [];

  if (event.start?.dateTime) {
    const start = localDateTime(event.start.dateTime);
    if (start) {
      if (start.date !== task.dueDate) (set.dueDate = start.date), changed.push("dueDate");
      if (start.time !== task.time) (set.time = start.time), changed.push("time");
      const end = event.end?.dateTime ? Date.parse(event.end.dateTime) : NaN;
      if (!Number.isNaN(end)) {
        const minutes = Math.min(1440, Math.max(5, Math.round((end - Date.parse(event.start.dateTime)) / 60_000)));
        if (minutes !== (task.duration || 60)) (set.duration = minutes), changed.push("duration");
      }
    }
  } else if (event.start?.date && /^\d{4}-\d{2}-\d{2}$/.test(event.start.date)) {
    // Virou "dia inteiro" no Google: só a data acompanha (a hora fica, para o Noma não apagar o evento).
    if (event.start.date !== task.dueDate) (set.dueDate = event.start.date), changed.push("dueDate");
  }

  if (typeof event.summary === "string") {
    const title = event.summary.replace(/^✓\s*/, "").trim();
    if (title && title !== task.title) (set.title = title), changed.push("title");
  }

  if (event.description !== undefined || task.notes) {
    const notes = notesFromDescription(event.description);
    if (normalize(notes) !== normalize(task.notes || "")) (set.notes = notes), changed.push("notes");
  }

  if (!changed.length && (!event.etag || event.etag === task.googleEtag)) return { action: "skip", reason: "unchanged" };
  if (event.etag) set.googleEtag = event.etag;
  return { action: "update", set, changed };
}

export interface ListPage {
  items?: GoogleEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

class SyncTokenExpired extends Error {}

/** Lê do Google tudo o que mudou desde `syncToken` (ou, sem ele, a lista completa para obter o primeiro token). */
async function listChanges(token: string, syncToken: string) {
  const events: GoogleEvent[] = [];
  let pageToken = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ maxResults: "2500" });
    if (syncToken) params.set("syncToken", syncToken);
    if (pageToken) params.set("pageToken", pageToken);
    const response = await calendarRequest(token, "GET", `${EVENTS_URL}?${params.toString()}`);
    // Token vencido/inválido: o Google pede uma sincronização completa.
    if (response.status === 410) throw new SyncTokenExpired();
    if (!response.ok) throw new Error(`Google Agenda respondeu ${response.status}.`);
    const json = (await response.json()) as ListPage;
    events.push(...(json.items || []));
    if (json.nextPageToken) {
      pageToken = json.nextPageToken;
      continue;
    }
    return { events, nextSyncToken: json.nextSyncToken || "" };
  }
  // Agenda grande demais para uma rodada: aplica o que leu, sem novo token (tenta de novo depois).
  return { events, nextSyncToken: "" };
}

export interface PullResult {
  status: "ok" | "not_connected" | "error";
  events: number;
  updated: number;
  detached: number;
}

/** Aplica no Noma as alterações feitas no Google Agenda da pessoa. */
export async function pullChanges(userId: string): Promise<PullResult> {
  const empty = (status: PullResult["status"]): PullResult => ({ status, events: 0, updated: 0, detached: 0 });
  if (!env.google) return empty("not_connected");
  let token: string | null;
  try {
    token = await accessToken(userId);
  } catch (error) {
    if (error instanceof GoogleAuthRevoked) await GoogleCalendarSync.deleteOne({ userId });
    return empty(error instanceof GoogleAuthRevoked ? "not_connected" : "error");
  }
  if (!token) return empty("not_connected");

  const state = (await GoogleCalendarSync.findOne({ userId })) || new GoogleCalendarSync({ userId });
  try {
    let result: { events: GoogleEvent[]; nextSyncToken: string };
    try {
      result = await listChanges(token, state.syncToken);
    } catch (error) {
      if (!(error instanceof SyncTokenExpired)) throw error;
      result = await listChanges(token, "");
    }
    const outcome = await applyEvents(userId, result.events);
    if (result.nextSyncToken) state.syncToken = result.nextSyncToken;
    state.lastPulledAt = new Date();
    state.lastError = "";
    await state.save();
    return { status: "ok", events: result.events.length, ...outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[google-agenda] leitura:", message);
    state.lastError = message.slice(0, 300);
    await state.save().catch(() => undefined);
    return empty("error");
  }
}

/** Aplica os eventos lidos nas atividades da pessoa que apontam para eles. */
export async function applyEvents(userId: string, events: GoogleEvent[]) {
  const byId = new Map(events.filter((event) => event.id).map((event) => [event.id, event]));
  let updated = 0;
  let detached = 0;
  if (!byId.size) return { updated, detached };
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const tasks = await acrossOrgs(() =>
      Task.find({ ownerId: userId, googleEventId: { $in: ids.slice(i, i + 500) } })
        .select("title notes dueDate time duration googleEventId googleEtag updatedAt")
        .lean()
        .exec(),
    );
    for (const task of tasks) {
      const change = eventToTaskChange(byId.get(task.googleEventId)!, task);
      if (change.action === "detach") {
        await acrossOrgs(() => Task.updateOne({ _id: task._id }, { $set: { googleEventId: "", googleEtag: "", googleDetached: true } }, { timestamps: false }).exec());
        detached += 1;
      } else if (change.action === "update") {
        const update: Record<string, unknown> = { $set: change.set };
        // Mudou o horário: o lembrete pode sair de novo no horário novo.
        if (change.changed.includes("dueDate") || change.changed.includes("time")) update.$unset = { remindedAt: 1 };
        await acrossOrgs(() => Task.updateOne({ _id: task._id }, update, { timestamps: change.changed.length > 0 }).exec());
        if (change.changed.length) updated += 1;
      }
    }
  }
  return { updated, detached };
}

/** Endereço público que recebe os avisos do Google (precisa ser https). */
export function webhookUrl(): string {
  const explicit = process.env.GOOGLE_WEBHOOK_URL || "";
  if (explicit) return explicit;
  const redirect = env.google?.redirectUri || "";
  return redirect ? redirect.replace(/\/callback\/?$/, "/webhook") : "";
}

async function stopChannel(token: string, channelId: string, resourceId: string) {
  if (!channelId || !resourceId) return;
  try {
    await calendarRequest(token, "POST", STOP_URL, { id: channelId, resourceId });
  } catch {
    // Canal expira sozinho.
  }
}

/** Abre (ou renova, se perto de expirar) o canal de avisos do Google para a pessoa. */
export async function ensureWatch(userId: string, now = Date.now()): Promise<"ok" | "renewed" | "skipped" | "error"> {
  const address = webhookUrl();
  if (!env.google || !address.startsWith("https://")) return "skipped";
  const state = (await GoogleCalendarSync.findOne({ userId }).select("+channelToken")) || new GoogleCalendarSync({ userId });
  if (state.channelId && state.channelExpiresAt && state.channelExpiresAt.getTime() - now > RENEW_BEFORE_MS) return "ok";
  try {
    const token = await accessToken(userId);
    if (!token) return "skipped";
    const channelId = crypto.randomUUID();
    const channelToken = crypto.randomBytes(24).toString("hex");
    const response = await calendarRequest(token, "POST", WATCH_URL, {
      id: channelId,
      type: "web_hook",
      address,
      token: channelToken,
      params: { ttl: String(CHANNEL_TTL_SECONDS) },
    });
    const json = (await response.json().catch(() => ({}))) as { resourceId?: string; expiration?: string };
    if (!response.ok || !json.resourceId) throw new Error(`watch respondeu ${response.status}.`);
    const previous = { id: state.channelId, resourceId: state.channelResourceId };
    state.channelId = channelId;
    state.channelResourceId = json.resourceId;
    state.channelToken = channelToken;
    state.channelExpiresAt = new Date(Number(json.expiration) || now + CHANNEL_TTL_SECONDS * 1000);
    await state.save();
    await stopChannel(token, previous.id, previous.resourceId);
    return "renewed";
  } catch (error) {
    console.error("[google-agenda] canal de avisos:", error instanceof Error ? error.message : error);
    return "error";
  }
}

/** Fecha o canal e esquece o estado (ao desconectar). Chamar ANTES de revogar o acesso. */
export async function stopWatch(userId: string) {
  const state = await GoogleCalendarSync.findOne({ userId });
  if (!state) return;
  try {
    const token = await accessToken(userId);
    if (token) await stopChannel(token, state.channelId, state.channelResourceId);
  } catch {
    // Sem acesso: o canal expira sozinho e os avisos são ignorados (estado apagado).
  }
  await GoogleCalendarSync.deleteOne({ _id: state._id });
}

export interface WebhookHeaders {
  channelId: string;
  channelToken: string;
  resourceState: string;
}

/** Aviso do Google: confere canal e segredo e lê as alterações. Devolve se o aviso era válido. */
export async function handleNotification(headers: WebhookHeaders): Promise<boolean> {
  if (!headers.channelId) return false;
  const state = await GoogleCalendarSync.findOne({ channelId: headers.channelId }).select("+channelToken");
  if (!state || !state.channelToken) return false;
  const a = Buffer.from(headers.channelToken || "");
  const b = Buffer.from(state.channelToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  // "sync" = confirmação de abertura do canal: nada mudou ainda.
  if (headers.resourceState === "sync") return true;
  await pullChanges(String(state.userId));
  return true;
}

/** Rodada do cron: renova canais e lê alterações de quem está conectado. */
export async function googleCronSync(now = Date.now(), minIntervalMs = 5 * 60_000) {
  const result = { users: 0, renewed: 0, updated: 0, detached: 0 };
  if (!env.google) return result;
  const users = await User.find({ googleConnectedAt: { $exists: true }, isActive: { $ne: false } }).select("_id").limit(500).lean();
  const states = new Map(
    (await GoogleCalendarSync.find({ userId: { $in: users.map((user) => user._id) } }).select("userId lastPulledAt").lean()).map((state) => [
      String(state.userId),
      state,
    ]),
  );
  for (const user of users) {
    const userId = String(user._id);
    if ((await ensureWatch(userId, now)) === "renewed") result.renewed += 1;
    const last = states.get(userId)?.lastPulledAt;
    if (last && now - new Date(last).getTime() < minIntervalMs) continue;
    const pulled = await pullChanges(userId);
    result.users += 1;
    result.updated += pulled.updated;
    result.detached += pulled.detached;
  }
  return result;
}

/** Leitura sob demanda (Agenda aberta): no máximo uma a cada `minIntervalMs` por pessoa. */
export async function pullIfStale(userId: string, minIntervalMs = 20_000): Promise<PullResult & { skipped?: boolean }> {
  const state = await GoogleCalendarSync.findOne({ userId }).select("lastPulledAt").lean();
  if (state?.lastPulledAt && Date.now() - new Date(state.lastPulledAt).getTime() < minIntervalMs) {
    return { status: "ok", events: 0, updated: 0, detached: 0, skipped: true };
  }
  return pullChanges(userId);
}

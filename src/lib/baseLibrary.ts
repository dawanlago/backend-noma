import { isValidObjectId } from "mongoose";

/*
 * Base de dados operacional: "Ferramentas de uso" (assinaturas e contas da equipe) e
 * "Banco de referências" (links e imagens de inspiração). Regras puras: validação do que
 * chega do formulário, custo mensal e reconhecimento de links (YouTube, Instagram...).
 */

/** active = assinada; wishlist = ainda não assinada (guardada para consulta); cancelled = cancelada. */
export const WORK_TOOL_STATUSES = ["active", "wishlist", "cancelled"] as const;
export type WorkToolStatus = (typeof WORK_TOOL_STATUSES)[number];

export const REFERENCE_TYPES = ["video", "image", "script", "audio", "site"] as const;
export type ReferenceType = (typeof REFERENCE_TYPES)[number];

export const LINK_PROVIDERS = ["youtube", "instagram", "vimeo", "drive", "tiktok", "other", ""] as const;
export type LinkProvider = (typeof LINK_PROVIDERS)[number];

export interface LinkItem {
  label: string;
  url: string;
}

type Result<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

const text = (value: unknown, max = 500) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Aceita "site.com" e devolve "https://site.com"; vazio continua vazio; esquemas estranhos (javascript:) viram "". */
export function normalizeUrl(value: unknown): string {
  const raw = text(value, 2000);
  if (!raw) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function isoDate(value: unknown): string | null {
  if (value === null || value === "") return "";
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : value;
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(String).filter((id) => isValidObjectId(id)))];
}

function links(value: unknown): LinkItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const entry = (item || {}) as Record<string, unknown>;
      return { label: text(entry.label, 120), url: normalizeUrl(entry.url) };
    })
    .filter((item) => item.url)
    .slice(0, 30);
}

function optionalId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return isValidObjectId(String(value)) ? String(value) : undefined;
}

/** Parece uma senha? A ferramenta guarda só quem é o dono da conta, nunca a senha. */
export function looksLikePassword(value: string): boolean {
  return /(senha|password|passwd|pwd)\s*[:=]/i.test(value);
}

export interface WorkToolInput {
  name: string;
  /** Para que serve (texto curto). */
  purpose: string;
  category: string;
  url: string;
  account: string;
  plan: string;
  monthlyCost: number;
  renewalDate: string;
  userIds: string[];
  status: WorkToolStatus;
  notes: string;
  links: LinkItem[];
}

/** Valida o cadastro de uma ferramenta. `partial`: só os campos enviados (edição). */
export function sanitizeWorkTool(body: unknown, partial = false): Result<Partial<WorkToolInput>> {
  const input = (body || {}) as Record<string, unknown>;
  const data: Partial<WorkToolInput> = {};
  const has = (key: string) => !partial || key in input;

  if (has("name")) {
    const name = text(input.name, 120);
    if (!name) return { error: "Informe o nome da ferramenta." };
    data.name = name;
  }
  if (has("purpose")) data.purpose = text(input.purpose, 600);
  if (has("category")) data.category = text(input.category, 80);
  if (has("url")) {
    const url = normalizeUrl(input.url);
    if (text(input.url) && !url) return { error: "Link da ferramenta inválido." };
    data.url = url;
  }
  if (has("account")) {
    const account = text(input.account, 200);
    if (looksLikePassword(account)) return { error: "Não guarde senhas aqui: informe só o login ou o dono da conta." };
    data.account = account;
  }
  if (has("plan")) data.plan = text(input.plan, 120);
  if (has("monthlyCost")) {
    const raw = input.monthlyCost;
    const cost = raw === "" || raw === null || raw === undefined ? 0 : Number(raw);
    if (!Number.isFinite(cost) || cost < 0) return { error: "Custo mensal inválido." };
    data.monthlyCost = Math.round(cost * 100) / 100;
  }
  if (has("renewalDate")) {
    const date = isoDate(input.renewalDate ?? "");
    if (date === null) return { error: "Data de renovação inválida." };
    data.renewalDate = date;
  }
  if (has("userIds")) data.userIds = idList(input.userIds);
  if (has("status")) {
    const status = input.status ?? "active";
    if (!WORK_TOOL_STATUSES.includes(status as WorkToolStatus)) return { error: "Status inválido." };
    data.status = status as WorkToolStatus;
  }
  if (has("notes")) {
    const notes = text(input.notes, 5000);
    if (looksLikePassword(notes)) return { error: "Não guarde senhas aqui: tire a senha das observações." };
    data.notes = notes;
  }
  if (has("links")) data.links = links(input.links);
  return { data };
}

/** Custo mensal das ferramentas assinadas (não assinadas e canceladas ficam de fora). */
export function monthlyTotal(tools: { status?: string; monthlyCost?: number }[]): number {
  const total = tools.reduce((sum, tool) => ((tool.status || "active") === "active" ? sum + (Number(tool.monthlyCost) || 0) : sum), 0);
  return Math.round(total * 100) / 100;
}

export interface LinkInfo {
  provider: LinkProvider;
  /** Miniatura pública quando dá para montar sem chamar o serviço (YouTube, Drive). */
  thumbnail: string;
}

/** Reconhece o serviço do link e, quando possível, monta a miniatura (sem oEmbed). */
export function detectLink(value: string): LinkInfo {
  const url = normalizeUrl(value);
  if (!url) return { provider: "", thumbnail: "" };
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^www\.|^m\./, "").toLowerCase();

  if (host === "youtu.be" || host.endsWith("youtube.com") || host === "youtube-nocookie.com") {
    let id = "";
    if (host === "youtu.be") id = parsed.pathname.slice(1).split("/")[0];
    else if (parsed.searchParams.get("v")) id = parsed.searchParams.get("v") || "";
    else {
      const match = parsed.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
      id = match?.[1] || "";
    }
    id = /^[\w-]{6,20}$/.test(id) ? id : "";
    return { provider: "youtube", thumbnail: id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : "" };
  }
  if (host === "instagram.com" || host === "instagr.am") return { provider: "instagram", thumbnail: "" };
  if (host === "vimeo.com" || host === "player.vimeo.com") return { provider: "vimeo", thumbnail: "" };
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return { provider: "tiktok", thumbnail: "" };
  if (host === "drive.google.com" || host === "docs.google.com") {
    const id = parsed.pathname.match(/\/d\/([\w-]{10,})/)?.[1] || parsed.searchParams.get("id") || "";
    const valid = /^[\w-]{10,}$/.test(id);
    // A miniatura só aparece se o arquivo estiver compartilhado; a tela volta ao ícone se falhar.
    return { provider: "drive", thumbnail: valid && host === "drive.google.com" ? `https://drive.google.com/thumbnail?id=${id}&sz=w640` : "" };
  }
  return { provider: "other", thumbnail: "" };
}

export interface ReferenceInput {
  title: string;
  type: ReferenceType;
  url: string;
  image: string;
  tags: string[];
  clientId: string | null;
  projectId: string | null;
  notes: string;
  provider: LinkProvider;
  thumbnail: string;
}

/** Etiquetas livres: sem repetição (ignora maiúsculas/acentos ao comparar), sem "#" no começo. */
export function normalizeTags(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of list) {
    const tag = String(item ?? "").trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 40);
    const key = tag.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags.slice(0, 20);
}

/** Valida uma referência. Recalcula serviço e miniatura quando o link muda. */
export function sanitizeReference(body: unknown, partial = false): Result<Partial<ReferenceInput>> {
  const input = (body || {}) as Record<string, unknown>;
  const data: Partial<ReferenceInput> = {};
  const has = (key: string) => !partial || key in input;

  if (has("title")) {
    const title = text(input.title, 160);
    if (!title) return { error: "Informe o título da referência." };
    data.title = title;
  }
  if (has("type")) {
    const type = input.type ?? "video";
    if (!REFERENCE_TYPES.includes(type as ReferenceType)) return { error: "Tipo de referência inválido." };
    data.type = type as ReferenceType;
  }
  if (has("url")) {
    const url = normalizeUrl(input.url);
    if (text(input.url) && !url) return { error: "Link da referência inválido." };
    data.url = url;
    const info = detectLink(url);
    data.provider = info.provider;
    data.thumbnail = info.thumbnail;
  }
  if (has("image")) {
    const image = normalizeUrl(input.image);
    if (text(input.image) && !image) return { error: "Imagem inválida." };
    data.image = image;
  }
  if (has("tags")) data.tags = normalizeTags(input.tags);
  for (const key of ["clientId", "projectId"] as const) {
    if (!has(key)) continue;
    const id = optionalId(input[key]);
    if (id === undefined && input[key] !== undefined) return { error: key === "clientId" ? "Cliente inválido." : "Projeto inválido." };
    data[key] = id ?? null;
  }
  if (has("notes")) data.notes = text(input.notes, 5000);
  if (!partial && !data.url && !data.image && data.type !== "script") {
    return { error: "Informe um link ou envie uma imagem." };
  }
  return { data };
}

/*
 * Integração com a Conta Azul (API v2, OAuth2 authorization code).
 *
 * Documentação oficial: https://developers.contaazul.com
 * - Autorização: https://login.contaazul.com/#/oauth/authorize (o "#" faz parte do endereço)
 * - Token: POST https://api-v2.contaazul.com/oauth/token (Basic client_id:client_secret, form-urlencoded)
 * - API: https://api-v2.contaazul.com/v1/... com "Authorization: Bearer <access_token>"
 * - Access token dura 1 h; o refresh token é trocado a cada renovação (o antigo deixa de valer).
 *
 * Este arquivo tem só a parte "pura" (HTTP com fetch injetável, mapeamento e dedupe), para ser
 * testada sem banco nem rede. A sincronização com o banco fica em lib/contaAzulSync.ts.
 */

export const CA_AUTHORIZE_URL = "https://login.contaazul.com/#/oauth/authorize";
export const CA_API_URL = "https://api-v2.contaazul.com";
export const CA_TOKEN_URL = `${CA_API_URL}/oauth/token`;
export const CA_SCOPE = "openid profile aws.cognito.signin.user.admin";

export interface ContaAzulConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Credenciais do app (variáveis de ambiente). null = integração não configurada no servidor. */
export function contaAzulConfig(env: NodeJS.ProcessEnv = process.env): ContaAzulConfig | null {
  const clientId = (env.CONTAAZUL_CLIENT_ID || "").trim();
  const clientSecret = (env.CONTAAZUL_CLIENT_SECRET || "").trim();
  const redirectUri = (env.CONTAAZUL_REDIRECT_URI || "").trim();
  return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

export function authorizationUrl(config: ContaAzulConfig, state: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state,
    scope: CA_SCOPE,
  });
  return `${CA_AUTHORIZE_URL}?${query.toString()}`;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** Epoch (ms) em que o access token expira. */
  expiresAt: number;
}

export class ContaAzulError extends Error {
  status: number;
  code: string;
  subtype: string;
  constructor(message: string, status = 0, code = "", subtype = "") {
    super(message);
    this.name = "ContaAzulError";
    this.status = status;
    this.code = code;
    this.subtype = subtype;
  }
  /** A conexão não vale mais (acesso revogado ou refresh token inválido): precisa conectar de novo. */
  get needsReconnect() {
    return this.code === "invalid_grant" || this.code === "not_connected";
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: text.slice(0, 200) };
  }
}

async function requestToken(config: ContaAzulConfig, params: Record<string, string>, fetchImpl: FetchLike, now: number): Promise<TokenSet> {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  const response = await fetchImpl(CA_TOKEN_URL, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const data = await readJson(response);
  if (!response.ok || typeof data.access_token !== "string") {
    throw new ContaAzulError(
      String(data.error_description || data.error || `Falha ao obter o token (${response.status}).`),
      response.status,
      String(data.error || ""),
      String(data.error_subtype || ""),
    );
  }
  return {
    accessToken: data.access_token,
    // Se a resposta não trouxer um refresh token novo, mantém o anterior.
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : params.refresh_token || "",
    expiresAt: now + (Number(data.expires_in) || 3600) * 1000,
  };
}

/** Troca o `code` do callback pelos tokens. */
export function exchangeCode(config: ContaAzulConfig, code: string, fetchImpl: FetchLike = fetch, now = Date.now()) {
  return requestToken(config, { grant_type: "authorization_code", code, redirect_uri: config.redirectUri }, fetchImpl, now);
}

/** Renova o access token (a Conta Azul devolve um refresh token novo: guarde-o). */
export function refreshTokens(config: ContaAzulConfig, refreshToken: string, fetchImpl: FetchLike = fetch, now = Date.now()) {
  return requestToken(config, { grant_type: "refresh_token", refresh_token: refreshToken }, fetchImpl, now);
}

/** Onde os tokens ficam guardados (no banco, criptografados). */
export interface TokenStore {
  load(): Promise<TokenSet | null>;
  save(tokens: TokenSet): Promise<void>;
}

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Cliente da API: renova o token antes de expirar (ou ao receber 401) e respeita o Retry-After do 429. */
export class ContaAzulClient {
  private tokens: TokenSet | null = null;

  constructor(
    private config: ContaAzulConfig,
    private store: TokenStore,
    private fetchImpl: FetchLike = fetch,
    private now: () => number = Date.now,
    private wait: (ms: number) => Promise<unknown> = sleep,
  ) {}

  private async accessToken(force = false): Promise<string> {
    if (!this.tokens) this.tokens = await this.store.load();
    if (!this.tokens?.refreshToken && !this.tokens?.accessToken) throw new ContaAzulError("Conta Azul não conectada.", 0, "not_connected");
    const expiring = this.tokens.expiresAt - 60_000 <= this.now();
    if (force || expiring || !this.tokens.accessToken) {
      if (!this.tokens.refreshToken) throw new ContaAzulError("Conexão expirada. Conecte a Conta Azul de novo.", 0, "not_connected");
      this.tokens = await refreshTokens(this.config, this.tokens.refreshToken, this.fetchImpl, this.now());
      await this.store.save(this.tokens);
    }
    return this.tokens.accessToken;
  }

  async request<T = Record<string, unknown>>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(path, CA_API_URL);
    for (const [key, value] of Object.entries(options.query || {})) {
      if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
    }
    let refreshed = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const token = await this.accessToken();
      const response = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        await this.accessToken(true);
        continue;
      }
      if (response.status === 429) {
        const seconds = Math.min(30, Math.max(1, Number(response.headers.get("retry-after")) || 1));
        await this.wait(seconds * 1000);
        continue;
      }
      if (response.status === 204) return {} as T;
      const data = await readJson(response);
      if (!response.ok) {
        throw new ContaAzulError(
          String(data.error_description || data.message || data.error || `Erro ${response.status} na Conta Azul.`),
          response.status,
          String(data.error || ""),
        );
      }
      return data as T;
    }
    throw new ContaAzulError("A Conta Azul não respondeu (muitas tentativas).", 429, "too_many_requests");
  }

  /** Lê todas as páginas de uma listagem `{ itens, itens_totais }`. */
  async listAll<T>(path: string, query: Record<string, string | number | undefined> = {}, pageSize = 100, maxPages = 50): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.request<{ itens?: T[]; items?: T[]; itens_totais?: number }>("GET", path, {
        query: { ...query, pagina: page, tamanho_pagina: pageSize },
      });
      const items = data.itens || data.items || [];
      all.push(...items);
      const total = Number(data.itens_totais);
      if (items.length < pageSize || (Number.isFinite(total) && all.length >= total)) break;
    }
    return all;
  }
}

/* ---------- Mapeamento Conta Azul → lançamento do Noma ---------- */

export type ContaAzulKind = "receber" | "pagar";

/** Item de GET /v1/financeiro/contas-a-receber | contas-a-pagar (uma parcela). */
export interface ContaAzulItem {
  id: string;
  descricao?: string;
  data_vencimento?: string;
  data_competencia?: string;
  data_alteracao?: string;
  total?: number;
  pago?: number;
  nao_pago?: number;
  status?: string;
  status_traduzido?: string;
  categorias?: { id?: string; nome?: string }[];
  cliente?: { id?: string; nome?: string } | null;
  fornecedor?: { id?: string; nome?: string } | null;
}

export interface MappedEntry {
  externalId: string;
  externalUpdatedAt: string;
  type: "income" | "expense";
  description: string;
  client: string;
  category: string;
  value: number;
  date: string;
  status: "received" | "pending" | "paid" | "planned";
  paidAt?: string;
  notes: string;
}

const SETTLED = new Set(["RECEBIDO", "ACQUITTED", "QUITADO", "PAGO"]);
/** Parcelas que não devem virar lançamento (perdidas, canceladas, renegociadas em outras). */
const IGNORED = new Set(["PERDIDO", "LOST", "CANCELADO", "CANCELLED", "RENEGOCIADO", "RENEGOTIATED"]);

const money = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;
const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Converte uma parcela da Conta Azul em lançamento. null = ignorar (sem valor, sem data, perdida/cancelada). */
export function mapContaAzulItem(item: ContaAzulItem, kind: ContaAzulKind): MappedEntry | null {
  const status = String(item.status || "").toUpperCase();
  if (!item.id || IGNORED.has(status)) return null;
  const date = String(item.data_vencimento || "").slice(0, 10);
  const value = money(item.total);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(value > 0)) return null;
  const income = kind === "receber";
  const paid = money(item.pago);
  const open = item.nao_pago === undefined ? value - paid : money(item.nao_pago);
  const settled = SETTLED.has(status) || (paid > 0 && open <= 0.005);
  const partial = !settled && paid > 0;
  const person = income ? item.cliente?.nome : item.fornecedor?.nome || item.cliente?.nome;
  const notes = ["Importado da Conta Azul.", partial ? `${income ? "Recebido" : "Pago"} parcialmente: ${brl(paid)}.` : ""].filter(Boolean).join(" ");
  return {
    externalId: String(item.id),
    externalUpdatedAt: String(item.data_alteracao || ""),
    type: income ? "income" : "expense",
    description: String(item.descricao || "").trim() || (income ? "Conta a receber (Conta Azul)" : "Conta a pagar (Conta Azul)"),
    client: String(person || "").trim(),
    category: String(item.categorias?.[0]?.nome || "").trim(),
    value,
    date,
    status: settled ? (income ? "received" : "paid") : income ? "pending" : "planned",
    // A listagem não traz a data da baixa: usa o vencimento como data do recebimento/pagamento.
    ...(settled ? { paidAt: date } : {}),
    notes,
  };
}

export interface ExistingExternal {
  _id: unknown;
  externalId?: string;
  externalUpdatedAt?: string;
}

export interface SyncPlan {
  create: MappedEntry[];
  update: { id: unknown; entry: MappedEntry }[];
  unchanged: number;
}

/**
 * Dedupe pelo id externo: o que não existe é criado; o que existe só é atualizado quando a
 * Conta Azul informa uma alteração mais nova (ou quando não temos a data da alteração).
 * Repetições do mesmo id na resposta contam uma vez.
 */
export function planSync(items: MappedEntry[], existing: ExistingExternal[]): SyncPlan {
  const byId = new Map(existing.filter((item) => item.externalId).map((item) => [String(item.externalId), item]));
  const seen = new Set<string>();
  const plan: SyncPlan = { create: [], update: [], unchanged: 0 };
  for (const entry of items) {
    if (seen.has(entry.externalId)) continue;
    seen.add(entry.externalId);
    const current = byId.get(entry.externalId);
    if (!current) plan.create.push(entry);
    else if (!entry.externalUpdatedAt || !current.externalUpdatedAt || entry.externalUpdatedAt > current.externalUpdatedAt) {
      plan.update.push({ id: current._id, entry });
    } else plan.unchanged += 1;
  }
  return plan;
}

/* ---------- Janelas de datas (a API aceita no máximo 365 dias por intervalo) ---------- */

function shiftDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Intervalos de vencimento: do passado (`pastDays`) até o futuro (`futureDays`), cada um com até 365 dias. */
export function dueDateWindows(today: string, pastDays = 365, futureDays = 365): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  let from = shiftDays(today, -pastDays);
  const end = shiftDays(today, futureDays);
  while (from <= end) {
    const to = shiftDays(from, 364) < end ? shiftDays(from, 364) : end;
    windows.push({ from, to });
    from = shiftDays(to, 1);
  }
  return windows;
}

/** Forma de pagamento do Noma → método de pagamento da Conta Azul. */
export function paymentMethodOf(payment: string): string {
  const value = payment
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  if (value.includes("pix")) return "PIX_PAGAMENTO_INSTANTANEO";
  if (value.includes("boleto")) return "BOLETO_BANCARIO";
  if (value.includes("debito")) return "CARTAO_DEBITO";
  if (value.includes("cartao") || value.includes("credito")) return "CARTAO_CREDITO";
  if (value.includes("dinheiro") || value.includes("especie")) return "DINHEIRO";
  if (value.includes("transfer") || value.includes("ted") || value.includes("doc")) return "TRANSFERENCIA_BANCARIA";
  return "OUTRO";
}

/** Corpo do POST /v1/financeiro/contas-a-receber | contas-a-pagar para um lançamento do Noma. */
export function buildContaAzulEvent(
  entry: { _id: unknown; type: string; description: string; value: number; interest?: number; date: string; payment?: string; notes?: string },
  ids: { account: string; category: string; person: string },
) {
  const value = money((Number(entry.value) || 0) + (Number(entry.interest) || 0));
  const person = entry.type === "income" ? { id_cliente: ids.person } : { id_fornecedor: ids.person };
  return {
    data_competencia: entry.date,
    valor: value,
    descricao: entry.description.slice(0, 250),
    observacao: (entry.notes || "").slice(0, 500),
    referencia_externa: `noma:${String(entry._id)}`,
    conta_financeira: ids.account,
    ...person,
    rateio: [{ id_categoria: ids.category, valor: value }],
    condicao_pagamento: {
      parcelas: [
        {
          descricao: entry.description.slice(0, 250),
          data_vencimento: entry.date,
          conta_financeira: ids.account,
          detalhe_valor: { valor_bruto: value },
          metodo_pagamento: paymentMethodOf(entry.payment || ""),
        },
      ],
    },
  };
}

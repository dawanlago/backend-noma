/*
 * Sincronização Conta Azul ⇄ financeiro do Noma (por empresa).
 *
 * - Importa contas a receber/pagar (cada parcela vira um lançamento; dedupe por `externalId`).
 * - Cria no Noma as categorias da Conta Azul que ainda não existem.
 * - Opcional: envia para a Conta Azul os lançamentos em aberto criados no Noma depois da conexão.
 * - Tokens ficam em Integration.secrets (criptografados); nunca vão para o navegador.
 */
import type { Types } from "mongoose";
import FinanceEntry from "../models/FinanceEntry";
import Integration, { type IIntegration } from "../models/Integration";
import OptionItem from "../models/OptionItem";
import {
  buildContaAzulEvent,
  ContaAzulClient,
  ContaAzulError,
  contaAzulConfig,
  dueDateWindows,
  mapContaAzulItem,
  planSync,
  type ContaAzulConfig,
  type ContaAzulItem,
  type ContaAzulKind,
  type FetchLike,
  type MappedEntry,
  type TokenSet,
} from "./contaAzul";
import { fold, matchOption, NO_CATEGORY } from "./financeImport";
import { findIntegration, saveIntegration, secret } from "./integrations";
import { todayBR } from "./lateCharge";
import { acrossOrgs, runWithOrg } from "./tenant";

export const PROVIDER = "contaazul" as const;

export interface ContaAzulOptions {
  importReceivables: boolean;
  importPayables: boolean;
  /** Sincroniza sozinho (agendador, no máximo a cada 6 h). */
  autoSync: boolean;
  /** Envia para a Conta Azul os lançamentos em aberto criados no Noma. */
  pushNew: boolean;
  /** Conta financeira da Conta Azul usada no envio. */
  accountId: string;
  /** Caixa do Noma onde entram os lançamentos importados. */
  cashbox: string;
}

export interface LastSync {
  at: string;
  ok: boolean;
  message: string;
  imported: number;
  updated: number;
  unchanged: number;
  pushed: number;
  categories: number;
  errors: string[];
}

export const DEFAULT_OPTIONS: ContaAzulOptions = {
  importReceivables: true,
  importPayables: true,
  autoSync: false,
  pushNew: false,
  accountId: "",
  cashbox: "",
};

export function optionsOf(doc: IIntegration | null): ContaAzulOptions {
  const config = (doc?.config || {}) as Record<string, unknown>;
  const raw = (config.options || {}) as Partial<ContaAzulOptions>;
  return {
    importReceivables: raw.importReceivables !== false,
    importPayables: raw.importPayables !== false,
    autoSync: raw.autoSync === true,
    pushNew: raw.pushNew === true,
    accountId: typeof raw.accountId === "string" ? raw.accountId : "",
    cashbox: typeof raw.cashbox === "string" ? raw.cashbox : "",
  };
}

export function isConnected(doc: IIntegration | null) {
  return Boolean(doc?.enabled && doc.secrets?.refreshToken);
}

/** Tokens guardados na integração da empresa atual. */
export function integrationTokenStore(): { load(): Promise<TokenSet | null>; save(tokens: TokenSet): Promise<void> } {
  return {
    async load() {
      const doc = await findIntegration(PROVIDER);
      if (!isConnected(doc)) return null;
      return {
        accessToken: secret(doc, "accessToken"),
        refreshToken: secret(doc, "refreshToken"),
        expiresAt: Number((doc!.config as Record<string, unknown>).accessExpiresAt) || 0,
      };
    },
    async save(tokens) {
      await saveIntegration(PROVIDER, {
        config: { accessExpiresAt: tokens.expiresAt },
        secrets: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken },
      });
    },
  };
}

export function clientForCurrentOrg(config: ContaAzulConfig, fetchImpl?: FetchLike) {
  return new ContaAzulClient(config, integrationTokenStore(), fetchImpl);
}

/** Cria as categorias da Conta Azul que faltam na lista do Noma. Devolve quantas criou. */
async function importCategories(client: ContaAzulClient) {
  const categories = await client.listAll<{ nome?: string; tipo?: string }>("/v1/financeiro/categorias", {}, 500, 10);
  let created = 0;
  for (const [tipo, list] of [
    ["RECEITA", "incomeCategory"],
    ["DESPESA", "expenseCategory"],
  ] as const) {
    const names = [...new Map(categories.filter((item) => item.tipo === tipo && item.nome?.trim()).map((item) => [fold(item.nome!), item.nome!.trim()])).values()];
    if (!names.length) continue;
    const existing = await OptionItem.find({ list }).select("value label order").lean();
    let order = existing.reduce((max, item) => Math.max(max, item.order), -1);
    for (const name of names) {
      if (matchOption(existing, name) || fold(name) === fold(NO_CATEGORY)) continue;
      order += 1;
      await OptionItem.create({ list, value: name, label: name, order });
      existing.push({ value: name, label: name, order } as never);
      created += 1;
    }
  }
  return { created, categories };
}

async function fetchKind(client: ContaAzulClient, kind: ContaAzulKind, since: string | null, today: string) {
  const path = kind === "receber" ? "/v1/financeiro/contas-a-receber" : "/v1/financeiro/contas-a-pagar";
  const items: ContaAzulItem[] = [];
  if (since) {
    // Sincronizações seguintes: só o que mudou desde a última (data/hora de São Paulo, sem fuso).
    const until = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19);
    items.push(...(await client.listAll<ContaAzulItem>(path, { data_alteracao_de: since, data_alteracao_ate: until })));
  } else {
    for (const window of dueDateWindows(today)) {
      items.push(...(await client.listAll<ContaAzulItem>(path, { data_vencimento_de: window.from, data_vencimento_ate: window.to })));
    }
  }
  return items.map((item) => mapContaAzulItem(item, kind)).filter((item): item is MappedEntry => Boolean(item));
}

/** Casa a categoria vinda da Conta Azul com a lista do Noma (ou "Sem categoria"). */
function categoryFor(entry: MappedEntry, lists: Record<"income" | "expense", { value: string; label: string }[]>) {
  if (!entry.category) return NO_CATEGORY;
  return matchOption(lists[entry.type], entry.category) || entry.category;
}

async function pushNewEntries(client: ContaAzulClient, options: ContaAzulOptions, connectedAt: string, categories: { id?: string; nome?: string; tipo?: string }[]) {
  const errors: string[] = [];
  let pushed = 0;
  if (!options.pushNew || !options.accountId) return { pushed, errors };
  const entries = await FinanceEntry.find({
    externalId: { $exists: false },
    importBatchId: { $exists: false },
    status: { $in: ["pending", "planned"] },
    createdAt: { $gte: new Date(connectedAt || 0) },
  })
    .sort({ createdAt: 1 })
    .limit(50);
  const personCache = new Map<string, string>();
  for (const entry of entries) {
    const tipo = entry.type === "income" ? "RECEITA" : "DESPESA";
    const category = categories.find((item) => item.tipo === tipo && fold(item.nome || "") === fold(entry.category || ""));
    if (!category?.id) {
      errors.push(`"${entry.description}": categoria "${entry.category}" não existe na Conta Azul.`);
      continue;
    }
    const name = (entry.client || "").trim();
    if (!name) {
      errors.push(`"${entry.description}": informe o ${entry.type === "income" ? "cliente" : "fornecedor"} para enviar à Conta Azul.`);
      continue;
    }
    try {
      let person = personCache.get(fold(name));
      if (person === undefined) {
        const found = await client.request<{ itens?: { id?: string; nome?: string }[]; items?: { id?: string; nome?: string }[] }>("GET", "/v1/pessoas", {
          query: { busca: name, pagina: 1, tamanho_pagina: 10 },
        });
        const list = found.itens || found.items || [];
        person = (list.find((item) => fold(item.nome || "") === fold(name)) || list[0])?.id || "";
        personCache.set(fold(name), person);
      }
      if (!person) {
        errors.push(`"${entry.description}": "${name}" não foi encontrado nos contatos da Conta Azul.`);
        continue;
      }
      const path = entry.type === "income" ? "/v1/financeiro/contas-a-receber" : "/v1/financeiro/contas-a-pagar";
      const created = await client.request<{ id?: string; condicao_pagamento?: { parcelas?: { id?: string }[] } }>("POST", path, {
        body: buildContaAzulEvent(entry, { account: options.accountId, category: category.id, person }),
      });
      const externalId = created.condicao_pagamento?.parcelas?.[0]?.id || created.id;
      if (externalId) {
        entry.externalSource = PROVIDER;
        entry.externalId = String(externalId);
        await entry.save();
      }
      pushed += 1;
    } catch (error) {
      if (error instanceof ContaAzulError && error.needsReconnect) throw error;
      errors.push(`"${entry.description}": ${error instanceof Error ? error.message : "erro ao enviar"}.`);
    }
  }
  return { pushed, errors };
}

/**
 * Sincroniza a empresa atual (precisa rodar dentro de runWithOrg / requisição autenticada).
 * `ownerId`: dono dos lançamentos novos (quem conectou ou quem pediu a sincronização).
 */
export async function syncContaAzul(ownerId: Types.ObjectId | string, fetchImpl?: FetchLike): Promise<LastSync> {
  const config = contaAzulConfig();
  const doc = await findIntegration(PROVIDER);
  const result: LastSync = { at: new Date().toISOString(), ok: true, message: "", imported: 0, updated: 0, unchanged: 0, pushed: 0, categories: 0, errors: [] };
  if (!config || !isConnected(doc)) {
    return { ...result, ok: false, message: config ? "Conta Azul não conectada." : "Integração não configurada no servidor." };
  }
  const options = optionsOf(doc);
  const stored = (doc!.config || {}) as Record<string, unknown>;
  const client = clientForCurrentOrg(config, fetchImpl);
  try {
    const { created, categories } = await importCategories(client);
    result.categories = created;

    // Desde a última sincronização bem-sucedida (com folga de 1 dia); a 1ª busca por vencimento.
    const lastOkAt = typeof stored.lastSuccessAt === "string" ? stored.lastSuccessAt : "";
    const since = lastOkAt && Date.now() - Date.parse(lastOkAt) < 300 * 86400_000 ? new Date(Date.parse(lastOkAt) - 27 * 3600_000).toISOString().slice(0, 19) : null;
    const today = todayBR();
    const mapped: MappedEntry[] = [];
    if (options.importReceivables) mapped.push(...(await fetchKind(client, "receber", since, today)));
    if (options.importPayables) mapped.push(...(await fetchKind(client, "pagar", since, today)));

    const existing = mapped.length
      ? await FinanceEntry.find({ externalSource: PROVIDER, externalId: { $in: mapped.map((item) => item.externalId) } }).select("externalId externalUpdatedAt")
      : [];
    const plan = planSync(mapped, existing.map((item) => ({ _id: item._id, externalId: item.externalId, externalUpdatedAt: item.externalUpdatedAt })));
    const options2 = await OptionItem.find({ list: { $in: ["incomeCategory", "expenseCategory"] } }).select("list value label").lean();
    const lists = {
      income: options2.filter((item) => item.list === "incomeCategory"),
      expense: options2.filter((item) => item.list === "expenseCategory"),
    };
    const fields = (entry: MappedEntry) => ({
      type: entry.type,
      description: entry.description,
      client: entry.client,
      category: categoryFor(entry, lists),
      value: entry.value,
      date: entry.date,
      status: entry.status,
      paidAt: entry.paidAt,
      // Juros/multa já vêm (ou não) no valor da Conta Azul: o Noma não recalcula atraso.
      lateChargeWaived: true,
      externalUpdatedAt: entry.externalUpdatedAt,
    });
    const docs = plan.create.map(
      (entry) =>
        new FinanceEntry({
          ...fields(entry),
          ownerId,
          notes: entry.notes,
          cashbox: options.cashbox,
          externalSource: PROVIDER,
          externalId: entry.externalId,
        }),
    );
    for (let start = 0; start < docs.length; start += 500) await FinanceEntry.insertMany(docs.slice(start, start + 500));
    result.imported = docs.length;
    for (const item of plan.update) {
      const entry = await FinanceEntry.findById(item.id);
      if (!entry) continue;
      entry.set(fields(item.entry));
      if (!item.entry.paidAt) entry.set("paidAt", undefined);
      await entry.save();
      result.updated += 1;
    }
    result.unchanged = plan.unchanged;

    const push = await pushNewEntries(client, options, String(stored.connectedAt || ""), categories as never);
    result.pushed = push.pushed;
    result.errors = push.errors.slice(0, 20);
    result.message = `${result.imported} importado(s), ${result.updated} atualizado(s)${result.pushed ? `, ${result.pushed} enviado(s)` : ""}.`;
  } catch (error) {
    result.ok = false;
    result.message = error instanceof Error ? error.message : "Falha na sincronização.";
    if (error instanceof ContaAzulError && error.needsReconnect) {
      result.message = "A conexão com a Conta Azul expirou ou foi revogada. Conecte de novo.";
      await saveIntegration(PROVIDER, { enabled: false, secrets: { accessToken: "", refreshToken: "" } });
    }
  }
  await saveIntegration(PROVIDER, {
    config: { lastSync: result, ...(result.ok ? { lastSuccessAt: result.at } : {}) },
  });
  return result;
}

/** Agendador: sincroniza as empresas com "sincronizar automaticamente" ligado (no máximo a cada 6 h). */
export async function contaAzulCronSync(now = Date.now()) {
  if (!contaAzulConfig()) return 0;
  const docs = await acrossOrgs(() => Integration.find({ provider: PROVIDER, enabled: true }).exec());
  let synced = 0;
  for (const doc of docs) {
    const options = optionsOf(doc);
    const config = (doc.config || {}) as Record<string, unknown>;
    const last = Date.parse(String((config.lastSync as LastSync | undefined)?.at || "")) || 0;
    if (!options.autoSync || now - last < 6 * 3600_000 || !config.ownerId) continue;
    await runWithOrg(String(doc.orgId), () => syncContaAzul(String(config.ownerId)));
    synced += 1;
  }
  return synced;
}

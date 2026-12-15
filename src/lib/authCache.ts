import mongoose from "mongoose";

const { BSON } = mongoose.mongo;

/**
 * Cache curto, em memória da instância, para o que toda requisição autenticada consulta
 * (usuário, empresas ativas, funções personalizadas). Em serverless cada consulta custa uma
 * ida ao banco; sem cache eram 2–3 por requisição antes mesmo do controller.
 *
 * Guarda BSON serializado: cada leitura devolve uma cópia nova (com ObjectIds de verdade),
 * então quem recebe pode alterar o objeto sem afetar as próximas requisições.
 *
 * Qualquer escrita em User / Organization / Role nesta instância limpa tudo (hooks nos
 * modelos). Outras instâncias veem a mudança em no máximo `ttlMs`.
 */
interface Entry {
  bytes: Uint8Array;
  expires: number;
}

const MAX_ENTRIES = 500;

export class TtlCache {
  private store = new Map<string, Entry>();

  constructor(private ttlMs: number) {}

  get<T>(key: string, now = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expires <= now) {
      this.store.delete(key);
      return undefined;
    }
    return BSON.deserialize(entry.bytes, { promoteValues: true }).v as T;
  }

  set(key: string, value: unknown, now = Date.now()) {
    if (this.store.size >= MAX_ENTRIES) this.store.delete(this.store.keys().next().value as string);
    this.store.set(key, { bytes: BSON.serialize({ v: value }), expires: now + this.ttlMs });
  }

  clear() {
    this.store.clear();
  }
}

/** Usuário (lean) por id. Curto: desativar alguém vale em até 10 s nas outras instâncias. */
export const userCache = new TtlCache(10_000);
/** Empresas ativas (lean) e funções personalizadas (lean). Mudam raramente. */
export const orgCache = new TtlCache(30_000);

export function invalidateAuthCache() {
  userCache.clear();
  orgCache.clear();
}

/** Hooks de escrita que limpam o cache (usar nos schemas de User, Organization e Role). */
export const AUTH_CACHE_WRITE_HOOKS = [
  "save",
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "findOneAndDelete",
  "findOneAndReplace",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "insertMany",
] as const;

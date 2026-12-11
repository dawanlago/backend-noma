/*
 * Gravação atômica das atividades/demandas.
 *
 * `doc.save()` de uma atividade com arrays (etiquetas, etapas, responsáveis...) usa o controle de
 * versão do Mongoose: trocar um array inteiro grava `where __v = N`. Se outra pessoa (ou outro clique)
 * salvou a mesma demanda entre a leitura e a gravação, o save falha com
 * "No matching document found for id ... version N modifiedPaths labelIds" — e a alteração some
 * para todo mundo. Aqui as alterações viram um `$set`/`$unset` só dos campos alterados, sem
 * depender da versão: a última gravação de cada campo vale e nada se perde nos outros campos.
 */
import type { Model } from "mongoose";

/** Documento mínimo para sincronizar status/feito (o hook de save do modelo também usa). */
interface StatusDoc {
  isModified: (path: string) => boolean;
  status: string;
  done: boolean;
  doneAt?: Date;
}

/** `status` e `done` andam juntos; `doneAt` acompanha a conclusão. */
export function syncStatusFields(doc: StatusDoc, now = new Date()) {
  if (doc.isModified("status")) doc.done = doc.status === "done";
  else if (doc.isModified("done")) doc.status = doc.done ? "done" : doc.status === "done" ? "todo" : doc.status;
  if (doc.isModified("done")) doc.doneAt = doc.done ? now : undefined;
}

/** Valor simples (sem os wrappers de array/subdocumento do Mongoose). */
function plain(value: unknown): unknown {
  if (value && typeof value === "object" && typeof (value as { toObject?: unknown }).toObject === "function") {
    return (value as { toObject: (options?: object) => unknown }).toObject({ depopulate: true });
  }
  return value;
}

export interface AtomicUpdate {
  $set: Record<string, unknown>;
  $unset: Record<string, 1>;
}

/** Campos que nunca entram no `$set` (identidade, versão e datas automáticas). */
const SKIP = new Set(["_id", "__v", "createdAt", "updatedAt", "orgId"]);

/**
 * `$set`/`$unset` com os campos de primeiro nível alterados no documento (alterar uma etapa grava a
 * lista de etapas). Campo `undefined` vira `$unset`.
 */
export function buildAtomicUpdate(doc: { directModifiedPaths: () => string[]; get: (path: string) => unknown }): AtomicUpdate {
  const roots = [...new Set(doc.directModifiedPaths().map((path) => path.split(".")[0]))].filter((path) => !SKIP.has(path));
  const update: AtomicUpdate = { $set: {}, $unset: {} };
  for (const root of roots) {
    const value = doc.get(root);
    if (value === undefined) update.$unset[root] = 1;
    else update.$set[root] = plain(value);
  }
  return update;
}

export function isEmptyUpdate(update: AtomicUpdate) {
  return !Object.keys(update.$set).length && !Object.keys(update.$unset).length;
}

/** Só os operadores com conteúdo (o Mongo recusa `$unset: {}` em algumas versões). */
export function compactUpdate(update: AtomicUpdate) {
  return {
    ...(Object.keys(update.$set).length ? { $set: update.$set } : {}),
    ...(Object.keys(update.$unset).length ? { $unset: update.$unset } : {}),
  };
}

interface SavableTask extends StatusDoc {
  _id: unknown;
  isNew: boolean;
  directModifiedPaths: () => string[];
  get: (path: string) => unknown;
  save: () => Promise<unknown>;
  toObject: () => unknown;
  constructor: unknown;
}

/**
 * Grava as alterações do documento sem controle de versão e devolve a versão atual do banco
 * (com o que outras pessoas tenham salvo ao mesmo tempo). Documento novo segue no `save()` normal.
 */
export async function saveTaskAtomic<T extends SavableTask>(task: T): Promise<T> {
  if (task.isNew) {
    await task.save();
    return task;
  }
  syncStatusFields(task);
  const update = buildAtomicUpdate(task);
  const model = task.constructor as Model<T>;
  if (isEmptyUpdate(update)) {
    const fresh = await model.findById(task._id);
    return fresh || task;
  }
  const fresh = await model.findOneAndUpdate({ _id: task._id }, compactUpdate(update), { new: true, runValidators: true });
  return fresh || task;
}

import { Types, isValidObjectId } from "mongoose";

/*
 * Menções no texto das notas e da conversa dos espaços.
 * Mencionar com "@" grava um link Markdown para a página do registro, ex.:
 *   [@Maria Souza](/contatos/<id>)   [@Acme](/empresas/<id>)   [@Natal](/projetos/<id>)
 *   [@Negociação X](/crm/<id>)       [@Lai](/usuarios/<id>)
 * O servidor lê esses links e guarda `refs` (tipo + id) para achar as notas pelo registro
 * (bloco "Anotações e atas" nas páginas de contato, empresa, projeto e negociação) e para avisar
 * quem foi mencionado.
 */

export type RefType = "contact" | "company" | "project" | "lead" | "user";

export const REF_TYPES: RefType[] = ["contact", "company", "project", "lead", "user"];

const ROUTES: Record<string, RefType> = {
  contatos: "contact",
  empresas: "company",
  projetos: "project",
  crm: "lead",
  usuarios: "user",
};

export interface NoteRef {
  type: RefType;
  id: Types.ObjectId;
}

const LINK = /\]\(\s*\/(contatos|empresas|projetos|crm|usuarios)\/([a-f0-9]{24})(?:[?#][^)\s]*)?\s*\)/gi;

/** Registros mencionados no texto (sem repetir; no máximo 50). */
export function parseRefs(content: unknown): NoteRef[] {
  if (typeof content !== "string" || !content) return [];
  const seen = new Set<string>();
  const refs: NoteRef[] = [];
  for (const match of content.matchAll(LINK)) {
    const type = ROUTES[match[1].toLowerCase()];
    const id = match[2].toLowerCase();
    const key = `${type}:${id}`;
    if (!type || seen.has(key) || !isValidObjectId(id)) continue;
    seen.add(key);
    refs.push({ type, id: new Types.ObjectId(id) });
    if (refs.length >= 50) break;
  }
  return refs;
}

/** Ids dos usuários mencionados. */
export function mentionedUserIds(refs: { type: string; id: unknown }[]): string[] {
  return [...new Set(refs.filter((ref) => ref.type === "user").map((ref) => String(ref.id)))];
}

/** Usuários mencionados agora que não estavam antes (só esses recebem aviso ao editar). */
export function newlyMentioned(before: { type: string; id: unknown }[], after: { type: string; id: unknown }[]): string[] {
  const old = new Set(mentionedUserIds(before));
  return mentionedUserIds(after).filter((id) => !old.has(id));
}

/** Texto legível (para avisos): "[@Maria](/contatos/x)" vira "@Maria". */
export function plainText(content: string, max = 140) {
  const text = content
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export interface RelatedIds {
  /** O próprio registro (contato, empresa, projeto ou negociação). */
  id: Types.ObjectId;
  /** Contatos ligados (ex.: os contatos de uma empresa). */
  contactIds?: Types.ObjectId[];
  /** Negociações ligadas (do contato/empresa). */
  leadIds?: Types.ObjectId[];
  /** Projetos ligados (do contato/empresa). */
  projectIds?: Types.ObjectId[];
  /** Demandas do projeto. */
  taskIds?: Types.ObjectId[];
}

/**
 * Notas que vinculam ou mencionam o registro (ou algo ligado a ele):
 * vínculo direto (links.*), negociações/demandas mencionadas e menções "@" no texto (refs).
 */
export function relatedNotesFilter(type: Exclude<RefType, "user">, ids: RelatedIds) {
  const or: Record<string, unknown>[] = [{ "refs.id": ids.id }];
  const contacts = [...(type === "contact" ? [ids.id] : []), ...(ids.contactIds || [])];
  const leads = [...(type === "lead" ? [ids.id] : []), ...(ids.leadIds || [])];
  const projects = [...(type === "project" ? [ids.id] : []), ...(ids.projectIds || [])];
  if (contacts.length) or.push({ "links.contactId": { $in: contacts } }, { "refs.id": { $in: contacts } });
  if (leads.length) or.push({ "links.leadId": { $in: leads } }, { "links.leadIds": { $in: leads } });
  if (projects.length) or.push({ "links.projectId": { $in: projects } }, { "refs.id": { $in: projects } });
  if (ids.taskIds?.length) or.push({ "links.taskId": { $in: ids.taskIds } }, { "links.taskIds": { $in: ids.taskIds } });
  return { $or: or };
}

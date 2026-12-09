import { isValidObjectId } from "mongoose";
import AppSettings from "../models/AppSettings";
import Lead from "../models/Lead";
import { getSettings } from "./seedDefaults";
import { orgFilter } from "./tenant";

/** Limite de contatos por negociação (evita listas gigantes por engano). */
export const MAX_LEAD_CONTACTS = 30;

function cleanIds(values: unknown[]) {
  const ids: string[] = [];
  for (const value of values) {
    const id = value === null || value === undefined ? "" : String(value);
    if (isValidObjectId(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Contatos da negociação: a lista `contactIds` em ordem, onde o primeiro é o principal (`contactId`).
 * Devolve a nova lista a partir do corpo da requisição, ou `null` quando o corpo não mexe nos contatos.
 *
 * - `contactIds: [...]` troca a lista inteira (ids inválidos e repetidos saem).
 * - `contactId` sozinho troca só o principal (código antigo e o formulário da negociação):
 *   o novo vai para a frente no lugar do antigo; vazio tira o principal e o próximo assume.
 * - Os dois juntos: a lista enviada, com `contactId` na frente.
 */
export function nextLeadContacts(current: unknown[], body: { contactId?: unknown; contactIds?: unknown }): string[] | null {
  const hasList = Array.isArray(body.contactIds);
  const hasPrimary = body.contactId !== undefined;
  if (!hasList && !hasPrimary) return null;
  const now = cleanIds(current);
  let ids = hasList ? cleanIds(body.contactIds as unknown[]) : now;
  if (hasPrimary) {
    const [primary] = cleanIds([body.contactId]);
    if (hasList) ids = primary ? [primary, ...ids.filter((id) => id !== primary)] : ids;
    else if (primary) ids = [primary, ...now.slice(1).filter((id) => id !== primary)];
    else ids = now.slice(1);
  }
  return ids.slice(0, MAX_LEAD_CONTACTS);
}

/** Lista de contatos de uma negociação lida do banco (antigas só têm `contactId`). */
export function leadContactIds(lead: { contactId?: unknown; contactIds?: unknown[] }) {
  const ids = cleanIds(lead.contactIds || []);
  const [primary] = cleanIds([lead.contactId]);
  if (primary && !ids.includes(primary)) return [primary, ...ids];
  return ids;
}

/** Filtro de negociações em que o contato participa (principal ou não). */
export function leadsWithContact(contactId: unknown): Record<string, unknown> {
  return { $or: [{ contactId }, { contactIds: contactId }] };
}

/** Negociações de antes: o contato único vira a lista `contactIds`. Roda uma vez por empresa. */
export async function migrateLeadContacts() {
  const key = "lead-contacts-v1";
  const settings = await getSettings();
  if (settings.migrations.includes(key)) return;
  // Direto na coleção (sem os hooks do plugin): o filtro da empresa vai à mão.
  await Lead.collection.updateMany({ contactIds: { $exists: false }, contactId: { $type: "objectId" }, ...orgFilter() }, [
    { $set: { contactIds: ["$contactId"] } },
  ]);
  await Lead.collection.updateMany({ contactIds: { $exists: false }, ...orgFilter() }, { $set: { contactIds: [] } });
  await AppSettings.updateOne({ key: "main" }, { $addToSet: { migrations: key } });
}

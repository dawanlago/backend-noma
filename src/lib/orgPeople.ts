import { Types } from "mongoose";
import Organization from "../models/Organization";
import { orgCache } from "./authCache";

/**
 * Contas externas (criadas pelo backoffice para clientes) são isoladas da casa: os
 * administradores gerais da Noma não entram nelas nem aparecem nas listas de pessoas.
 */
export async function isExternalOrg(orgId: unknown): Promise<boolean> {
  let ids = orgCache.get<string[]>("orgs:external");
  if (!ids) {
    ids = (await Organization.find({ external: true }).select("_id").lean()).map((org) => String(org._id));
    orgCache.set("orgs:external", ids);
  }
  return ids.includes(String(orgId));
}

/** Filtro do Mongo para "pessoas desta empresa" (com os administradores gerais, se a empresa for da casa). */
export async function orgPeopleFilter(orgId: unknown): Promise<Record<string, unknown>> {
  const member = { "memberships.orgId": new Types.ObjectId(String(orgId)) };
  return (await isExternalOrg(orgId)) ? { $or: [member] } : { $or: [member, { isSuperAdmin: true }] };
}

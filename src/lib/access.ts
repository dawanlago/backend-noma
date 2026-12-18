import { isValidObjectId } from "mongoose";
import Organization, { type IOrganization } from "../models/Organization";
import Role from "../models/Role";
import { maskLevelsByOrg, orgEnabledModules, sanitizeOrgKind, type OrgKind } from "./orgModules";
import { acrossOrgs } from "./tenant";
import { orgCache } from "./authCache";
import type { IMembership, IUser } from "../models/User";
import { ACCESS_LEVELS, DEFAULT_PERMISSIONS, MODULES, type AccessLevel, type ModuleKey, type UserRole } from "../types";

export type AccessLevels = Record<ModuleKey, AccessLevel>;

/** Acesso padrão do papel: admin vê tudo; os demais veem só o que criaram nos módulos do papel. */
export function defaultAccess(role: UserRole): AccessLevels {
  const allowed = DEFAULT_PERMISSIONS[role] || [];
  return Object.fromEntries(
    MODULES.map((key) => [key, role === "admin" ? "all" : allowed.includes(key) ? "own" : "none"]),
  ) as AccessLevels;
}

/** Nomes das funções do sistema (não podem ser apagadas). */
export const BUILTIN_ROLE_NAMES: Record<UserRole, string> = {
  admin: "Administrador",
  manager: "Gestor",
  seller: "Vendedor",
};

/** O que importa de uma função personalizada para calcular o acesso. */
export interface CustomRoleInfo {
  _id: unknown;
  name: string;
  base: UserRole;
  access?: Record<string, unknown>;
}

/** Copia sobre `target` só os níveis válidos de `source`. */
function overlay(target: AccessLevels, source: Record<string, unknown> | undefined | null) {
  for (const key of MODULES) {
    const level = source?.[key];
    if (ACCESS_LEVELS.includes(level as AccessLevel)) target[key] = level as AccessLevel;
  }
  // Níveis salvos antes de "Roteiros" ser um acesso próprio: vale o do briefing.
  if (source && source.roteiros === undefined && ACCESS_LEVELS.includes(source.briefing as AccessLevel)) target.roteiros = source.briefing as AccessLevel;
  return target;
}

/**
 * Acesso padrão de uma função: o do papel do sistema e, por cima, o da função personalizada.
 * Base admin = tudo, sempre.
 */
export function roleAccess(base: UserRole, custom?: Pick<CustomRoleInfo, "access"> | null): AccessLevels {
  const levels = defaultAccess(base);
  if (base === "admin" || !custom) return levels;
  return overlay(levels, custom.access);
}

/**
 * Níveis efetivos de um vínculo: o admin tem tudo; senão, os níveis salvos no vínculo
 * (ajustes por pessoa) por cima do padrão da função personalizada, por cima do padrão do papel.
 * Vínculos antigos (sem função personalizada) continuam iguais: papel + níveis salvos.
 */
export function accessLevels(
  membership: Pick<IMembership, "role" | "access">,
  customRole?: Pick<CustomRoleInfo, "access"> | null,
): AccessLevels {
  const base = roleAccess(membership.role, customRole);
  if (membership.role === "admin") return base;
  return overlay(base, membership.access);
}

/** Só os módulos em que `levels` difere do padrão da função (é o que fica salvo no vínculo). */
export function accessOverrides(levels: AccessLevels, defaults: AccessLevels): Partial<AccessLevels> {
  const saved = MODULES.filter((key) => levels[key] !== defaults[key]);
  // Briefing salvo sem roteiros seria lido como nível antigo (os dois juntos): grava os dois.
  if (saved.includes("briefing") && !saved.includes("roteiros")) saved.push("roteiros");
  return Object.fromEntries(saved.map((key) => [key, levels[key]]));
}

/** Funções personalizadas usadas nos vínculos, por id (de qualquer empresa). */
export async function customRolesOf(memberships: Pick<IMembership, "roleId">[]): Promise<Map<string, CustomRoleInfo>> {
  const ids = [...new Set(memberships.map((item) => (item.roleId ? String(item.roleId) : "")).filter(Boolean))];
  if (!ids.length) return new Map();
  const key = `roles:${ids.sort().join(",")}`;
  let roles = orgCache.get<CustomRoleInfo[]>(key);
  if (!roles) {
    roles = (await acrossOrgs(() => Role.find({ _id: { $in: ids } }).lean().exec())) as unknown as CustomRoleInfo[];
    orgCache.set(key, roles);
  }
  return new Map(roles.map((role) => [String(role._id), { _id: role._id, name: role.name, base: role.base, access: role.access }]));
}

/** Nome da função do vínculo: a personalizada, se houver; senão a do sistema. */
export function roleNameOf(membership: Pick<IMembership, "role" | "roleId">, roles: Map<string, CustomRoleInfo>): string {
  const custom = membership.roleId ? roles.get(String(membership.roleId)) : undefined;
  return custom?.name || BUILTIN_ROLE_NAMES[membership.role] || BUILTIN_ROLE_NAMES.seller;
}

/** Mantém só módulos e níveis válidos (os que faltarem vêm do padrão do papel ou de `defaults`). */
export function sanitizeAccess(value: unknown, role: UserRole, defaults?: AccessLevels): AccessLevels {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return overlay(defaults ? { ...defaults } : defaultAccess(role), input);
}

export interface ResolvedAccess {
  org: IOrganization;
  role: UserRole;
  /** Função personalizada na empresa ativa (null = função do sistema). */
  roleId: string | null;
  /** Nome da função na empresa ativa ("Financeiro", "Vendedor"...). */
  roleName: string;
  levels: AccessLevels;
  /** Empresas que o usuário pode abrir (para o seletor). */
  orgs: { _id: string; name: string; logo: string; color: string; role: UserRole; roleName: string; kind: OrgKind; modules: ModuleKey[] }[];
}

/** Empresas ativas, em ordem (cache curto da instância; documentos novos a cada chamada). */
async function activeOrganizations(): Promise<IOrganization[]> {
  let lean = orgCache.get<Record<string, unknown>[]>("orgs:active");
  if (!lean) {
    lean = (await Organization.find({ isActive: true }).sort({ order: 1, createdAt: 1 }).lean()) as unknown as Record<string, unknown>[];
    orgCache.set("orgs:active", lean);
  }
  return lean.map((item) => Organization.hydrate(item));
}

/** A conta está sem acesso? (bloqueada no backoffice ou com a cortesia terminada) */
export function accessEnded(org: { accessUntil?: Date | null; blockedAt?: Date | null }, now = Date.now()) {
  return Boolean(org.blockedAt) || Boolean(org.accessUntil && new Date(org.accessUntil).getTime() <= now);
}

/** Mensagem para quem ficou sem nenhuma empresa: diferencia a cortesia que terminou. */
export async function noAccessMessage(user: Pick<IUser, "memberships">): Promise<string> {
  const ids = (user.memberships || []).map((item) => String(item.orgId));
  const ended = (await activeOrganizations()).find((org) => ids.includes(String(org._id)) && accessEnded(org));
  if (!ended) return "Seu usuário não tem acesso a nenhuma empresa. Fale com um administrador.";
  if (ended.blockedAt) return `A conta "${ended.name}" está bloqueada. Fale com a Noma para liberar.`;
  const date = new Date(ended.accessUntil!).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  return `O acesso da conta "${ended.name}" terminou em ${date}. Fale com a Noma para renovar.`;
}

/**
 * Empresa ativa e acesso do usuário nela. Usa a empresa pedida (header X-Org-Id) se ele
 * tiver acesso; senão, a primeira disponível. null = usuário sem nenhuma empresa.
 */
export async function resolveAccess(user: IUser, requestedOrgId?: unknown): Promise<ResolvedAccess | null> {
  const all = await activeOrganizations();
  const memberships = user.memberships || [];
  const membershipOf = (org: IOrganization): Pick<IMembership, "role" | "roleId" | "access"> | undefined =>
    // Conta externa (cliente do backoffice): só por vínculo, mesmo para o administrador geral.
    user.isSuperAdmin && !org.external ? { role: "admin", roleId: null, access: {} } : memberships.find((item) => String(item.orgId) === String(org._id));
  const available = all.filter((org) => membershipOf(org) && !accessEnded(org));
  if (!available.length) return null;
  const requested = typeof requestedOrgId === "string" && isValidObjectId(requestedOrgId) ? requestedOrgId : "";
  const org = available.find((item) => String(item._id) === requested) || available[0];
  const membership = membershipOf(org)!;
  const roles = await customRolesOf(memberships);
  const custom = membership.roleId ? roles.get(String(membership.roleId)) : undefined;
  return {
    org,
    role: membership.role,
    roleId: custom ? String(custom._id) : null,
    roleName: roleNameOf(membership, roles),
    // Módulos desligados na conta (pessoa física) ficam sem acesso para todos, inclusive admins.
    levels: maskLevelsByOrg(accessLevels(membership, custom), org),
    orgs: available.map((item) => ({
      _id: String(item._id),
      name: item.name,
      logo: item.logo,
      color: item.color,
      role: membershipOf(item)!.role,
      roleName: roleNameOf(membershipOf(item)!, roles),
      kind: sanitizeOrgKind(item.kind),
      modules: orgEnabledModules(item),
    })),
  };
}

/** Usuário como o frontend espera: papel e módulos da empresa ativa + lista de empresas. */
export function sessionUser(user: IUser, access: ResolvedAccess) {
  const json = user.toJSON() as unknown as Record<string, unknown>;
  delete json.memberships;
  return {
    ...json,
    role: access.role,
    roleId: access.roleId,
    roleName: access.roleName,
    permissions: MODULES.filter((key) => access.levels[key] !== "none"),
    access: access.levels,
    orgId: String(access.org._id),
    orgs: access.orgs,
    isSuperAdmin: Boolean(user.isSuperAdmin),
  };
}

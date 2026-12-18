import type { Request, Response, NextFunction } from "express";
import { Types, isValidObjectId } from "mongoose";
import { accessLevels, accessOverrides, customRolesOf, roleAccess, roleNameOf, sanitizeAccess, type CustomRoleInfo } from "../lib/access";
import { acrossOrgs } from "../lib/tenant";
import Role from "../models/Role";
import User, { type IMembership, type IUser } from "../models/User";
import { MODULES, type UserRole } from "../types";
import { orgPeopleFilter } from "../lib/orgPeople";

const ROLES: UserRole[] = ["admin", "manager", "seller"];

/** Empresas em que quem está logado é administrador (são as que ele pode gerenciar nos usuários). */
function managedOrgIds(req: Request): string[] {
  return req.access!.orgs.filter((org) => org.role === "admin").map((org) => org._id);
}

/**
 * Usuário para a tela de usuários: papel/níveis na empresa ativa (compatível com o resto do sistema)
 * e `memberships` com o acesso em cada empresa que o administrador gerencia.
 */
function inOrg(user: IUser, orgId: string, managed: string[] = [], roles: Map<string, CustomRoleInfo> = new Map()) {
  type Item = Pick<IMembership, "role" | "roleId" | "access">;
  const membershipOf = (id: string): Item | undefined =>
    user.isSuperAdmin ? { role: "admin", roleId: null, access: {} } : user.memberships.find((item) => String(item.orgId) === id);
  const describe = (membership: Item) => {
    const custom = membership.roleId ? roles.get(String(membership.roleId)) : undefined;
    return {
      role: membership.role,
      roleId: custom ? String(custom._id) : null,
      roleName: roleNameOf(membership, roles),
      access: accessLevels(membership, custom),
    };
  };
  const active = describe(membershipOf(orgId) || { role: "seller", roleId: null, access: {} });
  const json = user.toJSON() as unknown as Record<string, unknown>;
  return {
    ...json,
    ...active,
    permissions: MODULES.filter((key) => active.access[key] !== "none"),
    memberships: managed
      .map((id) => ({ id, membership: membershipOf(id) }))
      .filter((item) => item.membership)
      .map((item) => ({ orgId: item.id, ...describe(item.membership!) })),
  };
}

/** Funções personalizadas usadas pelos usuários (para mostrar o nome e calcular o acesso). */
const rolesOfUsers = (users: IUser[]) => customRolesOf(users.flatMap((user) => user.memberships || []));

const orgOf = (req: Request) => String(req.access!.org._id);

/** Usuários de qualquer empresa que o administrador gerencia (e os administradores gerais). */
const managedFilter = (req: Request, managed: string[]) => ({
  $or: [{ "memberships.orgId": { $in: managed } }, ...(req.access!.org.external ? [] : [{ isSuperAdmin: true }])],
});

/**
 * Quem pode mexer no login (e-mail, senha, bloqueio) de alguém: a própria pessoa, o administrador geral ou o
 * administrador de TODAS as empresas dela. Sem isso, bastaria convidar um e-mail que já existe (ou estar na
 * mesma empresa de um administrador geral) para trocar a senha dele e entrar no lugar.
 */
export function canEditLogin(
  editor: { _id: unknown; isSuperAdmin?: boolean },
  target: { _id: unknown; isSuperAdmin?: boolean; memberships?: { orgId: unknown }[] },
  managed: string[],
) {
  if (editor.isSuperAdmin || String(editor._id) === String(target._id)) return true;
  if (target.isSuperAdmin) return false;
  return (target.memberships || []).every((item) => managed.includes(String(item.orgId)));
}

/**
 * GET /users — na empresa ativa: quem tem acesso a ela (filtros por responsável etc.).
 * Com ?scope=managed (tela de usuários): todo mundo das empresas que o administrador gerencia.
 */
export async function listUsers(req: Request, res: Response, next: NextFunction) {
  try {
    const orgId = orgOf(req);
    const managed = req.query.scope === "managed" && req.user!.role === "admin" ? managedOrgIds(req) : [];
    const filter = managed.length ? managedFilter(req, managed) : await orgPeopleFilter(orgId);
    const users = await User.find(filter).sort({ createdAt: -1 });
    const roles = await rolesOfUsers(users);
    res.json({ data: users.map((user) => inOrg(user, orgId, managed, roles)) });
  } catch (error) {
    next(error);
  }
}

export async function getUser(req: Request, res: Response, next: NextFunction) {
  try {
    const orgId = orgOf(req);
    const user = await User.findOne({ _id: req.params.id, ...(await orgPeopleFilter(orgId)) });
    if (!user) {
      res.status(404).json({ error: "Usuário não encontrado." });
      return;
    }
    res.json({ data: inOrg(user, orgId, [], await rolesOfUsers([user])) });
  } catch (error) {
    next(error);
  }
}

function profileFrom(body: Record<string, unknown>) {
  const payload: Record<string, unknown> = {};
  for (const key of ["name", "email", "password", "avatarUrl"] as const) {
    if (typeof body[key] === "string" && body[key]) payload[key] = body[key];
  }
  if (typeof body.isActive === "boolean") payload.isActive = body.isActive;
  return payload;
}

type Current = Pick<IMembership, "role" | "roleId" | "access">;

/** Funções personalizadas das empresas que o administrador gerencia. */
async function managedRoles(managed: string[]): Promise<(CustomRoleInfo & { orgId: string })[]> {
  const roles = await acrossOrgs(() => Role.find({ orgId: { $in: managed } }).lean().exec());
  return roles.map((role) => ({ _id: role._id, orgId: String(role.orgId), name: role.name, base: role.base, access: role.access }));
}

/**
 * Função e níveis de acesso enviados pelo formulário (aceita também a lista antiga de módulos).
 * `roleId` = função personalizada da empresa (a base dela define o papel); sem ela vale `role`.
 * Com função personalizada, o vínculo guarda só o que difere do padrão da função.
 */
export function membershipFrom(
  body: Record<string, unknown>,
  orgId: string,
  roles: (CustomRoleInfo & { orgId?: string })[],
  current?: Current,
) {
  const sameRoleAsBefore = body.role === undefined || body.role === current?.role;
  const roleIdInput = "roleId" in body ? body.roleId : sameRoleAsBefore ? current?.roleId : null;
  const custom = roleIdInput && isValidObjectId(String(roleIdInput))
    ? roles.find((item) => String(item._id) === String(roleIdInput) && (!item.orgId || item.orgId === orgId))
    : undefined;
  const role: UserRole = custom ? custom.base : ROLES.includes(body.role as UserRole) ? (body.role as UserRole) : current?.role || "seller";
  const roleId = custom ? new Types.ObjectId(String(custom._id)) : null;
  const defaults = roleAccess(role, custom);
  let input: unknown = body.access;
  if (input === undefined && Array.isArray(body.permissions)) {
    input = Object.fromEntries(MODULES.map((key) => [key, (body.permissions as unknown[]).includes(key) ? "own" : "none"]));
  }
  // Sem níveis enviados: mantém os atuais se a função não mudou; senão, o padrão da função nova.
  const sameRole = current && current.role === role && String(current.roleId || "") === String(roleId || "");
  if (input === undefined && sameRole) input = current.access;
  const full = sanitizeAccess(input, role, defaults);
  const access = custom && role !== "admin" ? accessOverrides(full, defaults) : full;
  return { role, roleId, access };
}

/**
 * Vínculos pedidos pelo formulário, só das empresas que o administrador gerencia.
 * `memberships: [{ orgId, role, roleId, access }]` = acesso por empresa (as que não vierem ficam sem acesso).
 * Sem `memberships` (formato antigo): `fallback` decide — todas as gerenciadas ao criar, só a ativa ao editar.
 */
async function membershipsFrom(req: Request, fallback: string[], current: IUser["memberships"] = []) {
  const managed = managedOrgIds(req);
  const roles = await managedRoles(managed);
  const body = req.body as Record<string, unknown>;
  const currentOf = (id: string) => current.find((item) => String(item.orgId) === id);
  if (Array.isArray(body.memberships)) {
    return (body.memberships as Record<string, unknown>[])
      .filter((item) => managed.includes(String(item?.orgId)))
      .map((item) => ({ orgId: new Types.ObjectId(String(item.orgId)), ...membershipFrom(item, String(item.orgId), roles, currentOf(String(item.orgId))) }));
  }
  return fallback.map((id) => ({ orgId: new Types.ObjectId(id), ...membershipFrom(body, id, roles, currentOf(id)) }));
}

/** Troca os vínculos das empresas gerenciadas pelos novos; os de outras empresas não mudam. */
function replaceManaged(user: IUser, managed: string[], next: IUser["memberships"]) {
  user.memberships = [...user.memberships.filter((item) => !managed.includes(String(item.orgId))), ...next];
  user.markModified("memberships");
}

/**
 * POST /users — um cadastro só: a pessoa entra em todas as empresas que o administrador gerencia
 * (ou nas escolhidas em `memberships`). Se o e-mail já existe, só ganha esses acessos.
 */
export async function createUser(req: Request, res: Response, next: NextFunction) {
  try {
    const orgId = orgOf(req);
    const managed = managedOrgIds(req);
    const email = String(req.body?.email || "").trim().toLowerCase();
    const memberships = await membershipsFrom(req, managed);
    if (!memberships.length) {
      res.status(400).json({ error: "Escolha pelo menos uma empresa para este usuário." });
      return;
    }
    const existing = email ? await User.findOne({ email }) : null;
    if (existing) {
      if (existing.memberships.some((item) => managed.includes(String(item.orgId)))) {
        res.status(409).json({ error: "Este e-mail já está cadastrado. Edite o usuário para mudar as empresas e os acessos." });
        return;
      }
      existing.memberships.push(...memberships);
      await existing.save();
      res.status(201).json({ data: inOrg(existing, orgId, managed, await rolesOfUsers([existing])) });
      return;
    }
    const user = await User.create({ ...profileFrom(req.body), role: memberships[0].role, memberships });
    res.status(201).json({ data: inOrg(user, orgId, managed, await rolesOfUsers([user])) });
  } catch (error) {
    next(error);
  }
}

export async function updateUser(req: Request, res: Response, next: NextFunction) {
  try {
    const orgId = orgOf(req);
    const managed = managedOrgIds(req);
    const user = await User.findOne({ _id: req.params.id, ...managedFilter(req, managed) });
    if (!user) {
      res.status(404).json({ error: "Usuário não encontrado." });
      return;
    }
    const profile = profileFrom(req.body);
    const isSelf = String(user._id) === String(req.user!._id);
    const changesAccess = req.body.memberships !== undefined || req.body.role !== undefined || req.body.access !== undefined || req.body.permissions !== undefined;
    const changesLogin =
      Boolean(profile.password) ||
      (profile.email !== undefined && String(profile.email).trim().toLowerCase() !== user.email) ||
      (profile.isActive !== undefined && profile.isActive !== user.isActive);
    if (changesLogin && !canEditLogin(req.user!, user, managed)) {
      res.status(403).json({ error: "Esta pessoa também usa outra empresa: só ela pode trocar o próprio e-mail e senha." });
      return;
    }
    Object.assign(user, profile);
    // O administrador geral é admin em todas as empresas: os vínculos dele não mudam aqui.
    if (!user.isSuperAdmin && changesAccess) {
      const next = await membershipsFrom(req, [orgId], user.memberships);
      if (isSelf && next.find((item) => String(item.orgId) === orgId)?.role !== "admin") {
        res.status(400).json({ error: "Você não pode remover o seu próprio acesso de administrador." });
        return;
      }
      // Formato antigo (sem `memberships`) mexe só na empresa ativa.
      replaceManaged(user, Array.isArray(req.body.memberships) ? managed : [orgId], next);
    }
    if (isSelf && profile.isActive === false) {
      res.status(400).json({ error: "Você não pode bloquear o seu próprio acesso." });
      return;
    }
    if (!user.isSuperAdmin && !user.memberships.length) {
      res.status(400).json({ error: "O usuário precisa ter acesso a pelo menos uma empresa. Para tirar de todas, use Remover." });
      return;
    }
    await user.save();
    res.json({ data: inOrg(user, orgId, managed, await rolesOfUsers([user])) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /users/:id — tira o acesso às empresas que o administrador gerencia; sem nenhuma outra, o usuário é apagado. */
export async function deleteUser(req: Request, res: Response, next: NextFunction) {
  try {
    const managed = managedOrgIds(req);
    const user = await User.findOne({ _id: req.params.id, "memberships.orgId": { $in: managed } });
    if (!user || user.isSuperAdmin) {
      res.status(user ? 400 : 404).json({ error: user ? "O administrador geral não pode ser removido." : "Usuário não encontrado." });
      return;
    }
    if (String(user._id) === String(req.user!._id)) {
      res.status(400).json({ error: "Você não pode remover o seu próprio acesso." });
      return;
    }
    replaceManaged(user, managed, []);
    if (user.memberships.length) await user.save();
    else await user.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

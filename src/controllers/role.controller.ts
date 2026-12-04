import type { NextFunction, Request, Response } from "express";
import { Types, isValidObjectId } from "mongoose";
import { BUILTIN_ROLE_NAMES, defaultAccess, roleAccess, sanitizeAccess } from "../lib/access";
import { acrossOrgs } from "../lib/tenant";
import Role, { type IRole } from "../models/Role";
import User from "../models/User";
import type { UserRole } from "../types";

const BASES: UserRole[] = ["admin", "manager", "seller"];

const BUILTIN_DESCRIPTIONS: Record<UserRole, string> = {
  admin: "Acesso a tudo e gerencia usuários e configurações.",
  manager: "Área comercial e financeiro; vê só o que criou.",
  seller: "Área comercial; vê só o que criou.",
};

const orgOf = (req: Request) => String(req.access!.org._id);

/** Empresas que quem está logado administra. */
const managedOrgIds = (req: Request) => req.access!.orgs.filter((org) => org.role === "admin").map((org) => org._id);

/** Quantas pessoas usam cada função nas empresas pedidas (chave: `orgId:roleId` ou `orgId:base`). */
async function memberCounts(orgIds: string[]) {
  const counts = new Map<string, number>();
  const users = await User.find({ "memberships.orgId": { $in: orgIds }, isSuperAdmin: { $ne: true } }).select("memberships").lean();
  for (const user of users) {
    for (const item of user.memberships || []) {
      const orgId = String(item.orgId);
      if (!orgIds.includes(orgId)) continue;
      const key = `${orgId}:${item.roleId ? String(item.roleId) : item.role}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

function builtinRole(base: UserRole, orgId: string, counts: Map<string, number>) {
  return {
    _id: base,
    orgId,
    name: BUILTIN_ROLE_NAMES[base],
    description: BUILTIN_DESCRIPTIONS[base],
    base,
    access: defaultAccess(base),
    system: true,
    members: counts.get(`${orgId}:${base}`) || 0,
  };
}

interface RoleLike {
  _id: unknown;
  orgId: unknown;
  name: string;
  description?: string;
  base: UserRole;
  access?: Record<string, unknown>;
}

function customRole(role: RoleLike, counts: Map<string, number>) {
  const orgId = String(role.orgId);
  return {
    _id: String(role._id),
    orgId,
    name: role.name,
    description: role.description || "",
    base: role.base,
    access: roleAccess(role.base, role),
    system: false,
    members: counts.get(`${orgId}:${String(role._id)}`) || 0,
  };
}

/**
 * GET /roles — funções da empresa ativa (as 3 do sistema + as personalizadas).
 * Com ?scope=managed: de todas as empresas que o administrador gerencia (formulário de usuários).
 */
export async function listRoles(req: Request, res: Response, next: NextFunction) {
  try {
    const orgIds = req.query.scope === "managed" ? managedOrgIds(req) : [orgOf(req)];
    const [roles, counts] = await Promise.all([
      acrossOrgs(() => Role.find({ orgId: { $in: orgIds } }).sort({ name: 1 }).lean().exec()),
      memberCounts(orgIds),
    ]);
    const data = orgIds.flatMap((orgId) => [
      ...BASES.map((base) => builtinRole(base, orgId, counts)),
      ...roles.filter((role) => String(role.orgId) === orgId).map((role) => customRole(role, counts)),
    ]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** Nome, descrição, base e acesso enviados pelo formulário. */
function roleFrom(body: Record<string, unknown>, current?: IRole) {
  const name = typeof body.name === "string" ? body.name.trim() : current?.name || "";
  const description = typeof body.description === "string" ? body.description.trim() : current?.description || "";
  const base = BASES.includes(body.base as UserRole) ? (body.base as UserRole) : current?.base || "seller";
  // Sem acessos enviados, mantém os atuais (mesmo trocando a base).
  const input = body.access !== undefined ? body.access : current?.access;
  const access = base === "admin" ? defaultAccess("admin") : sanitizeAccess(input, base);
  return { name, description, base, access };
}

function validationError(input: { name: string }) {
  if (!input.name) return "Dê um nome para a função.";
  if (input.name.length > 60) return "O nome da função pode ter no máximo 60 caracteres.";
  if (Object.values(BUILTIN_ROLE_NAMES).some((name) => name.toLowerCase() === input.name.toLowerCase())) {
    return "Já existe uma função do sistema com esse nome.";
  }
  return "";
}

async function nameTaken(name: string, exceptId?: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = await Role.findOne({ name: new RegExp(`^${escaped}$`, "i"), ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  return Boolean(found);
}

/** A função que o próprio administrador usa na empresa ativa (para não tirar o admin dele). */
function ownRoleId(req: Request) {
  if (req.user!.isSuperAdmin) return null;
  const membership = req.user!.memberships.find((item) => String(item.orgId) === orgOf(req));
  return membership?.roleId ? String(membership.roleId) : null;
}

/** POST /roles */
export async function createRole(req: Request, res: Response, next: NextFunction) {
  try {
    const input = roleFrom(req.body || {});
    const invalid = validationError(input);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    if (await nameTaken(input.name)) {
      res.status(409).json({ error: "Já existe uma função com esse nome." });
      return;
    }
    const role = await Role.create(input);
    res.status(201).json({ data: customRole(role, new Map()) });
  } catch (error) {
    next(error);
  }
}

/** PATCH /roles/:id — mudar a base atualiza o papel de quem tem a função. */
export async function updateRole(req: Request, res: Response, next: NextFunction) {
  try {
    const role = isValidObjectId(req.params.id) ? await Role.findById(req.params.id) : null;
    if (!role) {
      res.status(404).json({ error: BASES.includes(req.params.id as UserRole) ? "As funções do sistema não podem ser alteradas." : "Função não encontrada." });
      return;
    }
    const input = roleFrom(req.body || {}, role);
    const invalid = validationError(input);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    if (await nameTaken(input.name, String(role._id))) {
      res.status(409).json({ error: "Já existe uma função com esse nome." });
      return;
    }
    const baseChanged = input.base !== role.base;
    if (baseChanged && role.base === "admin" && ownRoleId(req) === String(role._id)) {
      res.status(400).json({ error: "Esta é a sua função: você perderia o acesso de administrador." });
      return;
    }
    Object.assign(role, input);
    role.markModified("access");
    await role.save();
    if (baseChanged) {
      await User.updateMany(
        { memberships: { $elemMatch: { orgId: role.orgId, roleId: role._id } } },
        { $set: { "memberships.$[item].role": role.base } },
        { arrayFilters: [{ "item.orgId": role.orgId, "item.roleId": role._id }] },
      );
    }
    const counts = await memberCounts([String(role.orgId)]);
    res.json({ data: customRole(role, counts) });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /roles/:id[?reassignTo=<função>] — se alguém usa a função, é preciso escolher
 * para qual função essas pessoas vão (uma do sistema ou outra personalizada).
 */
export async function deleteRole(req: Request, res: Response, next: NextFunction) {
  try {
    const role = isValidObjectId(req.params.id) ? await Role.findById(req.params.id) : null;
    if (!role) {
      res.status(BASES.includes(req.params.id as UserRole) ? 400 : 404).json({
        error: BASES.includes(req.params.id as UserRole) ? "As funções do sistema não podem ser excluídas." : "Função não encontrada.",
      });
      return;
    }
    const filter = { memberships: { $elemMatch: { orgId: role.orgId, roleId: role._id } } };
    const inUse = await User.countDocuments(filter);
    if (inUse) {
      const target = String(req.query.reassignTo || (req.body as Record<string, unknown> | undefined)?.reassignTo || "");
      if (!target) {
        res.status(409).json({
          error: `Esta função está em uso por ${inUse} usuário${inUse === 1 ? "" : "s"}. Escolha para qual função ${inUse === 1 ? "ele vai" : "eles vão"} antes de excluir.`,
          inUse,
        });
        return;
      }
      let base: UserRole;
      let roleId: Types.ObjectId | null = null;
      if (BASES.includes(target as UserRole)) {
        base = target as UserRole;
      } else {
        const other = isValidObjectId(target) && target !== String(role._id) ? await Role.findById(target) : null;
        if (!other) {
          res.status(400).json({ error: "Escolha uma função válida para quem usa esta." });
          return;
        }
        base = other.base;
        roleId = other._id;
      }
      if (base !== "admin" && role.base === "admin" && ownRoleId(req) === String(role._id)) {
        res.status(400).json({ error: "Esta é a sua função: escolha outra de administrador para não perder o acesso." });
        return;
      }
      // Quem muda de função passa a usar o acesso padrão da nova.
      await User.updateMany(filter, { $set: { "memberships.$[item].role": base, "memberships.$[item].roleId": roleId, "memberships.$[item].access": {} } }, {
        arrayFilters: [{ "item.orgId": role.orgId, "item.roleId": role._id }],
      });
    }
    await role.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import { createOrganization, deleteOrganization, organizationUsage } from "../lib/organizations";
import { orgEnabledModules, sanitizeOrgKind, sanitizeOrgModules } from "../lib/orgModules";
import Organization, { type IOrganization } from "../models/Organization";

const HEX = /^#[0-9a-fA-F]{6}$/;

function requireSuper(req: Request, res: Response) {
  if (req.user?.isSuperAdmin) return true;
  res.status(403).json({ error: "Só o administrador geral gerencia as empresas." });
  return false;
}

/** Empresa como o frontend espera: com o tipo e os módulos ativos já calculados. */
function orgJson(org: IOrganization | Record<string, unknown>) {
  const plain = ("toJSON" in org && typeof org.toJSON === "function" ? org.toJSON() : org) as Record<string, unknown>;
  return { ...plain, kind: sanitizeOrgKind(plain.kind), modules: orgEnabledModules(plain as never) };
}

/** GET /orgs — empresas que o usuário pode abrir (o administrador geral vê também as inativas). */
export async function listOrgs(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.user!.isSuperAdmin) {
      const orgs = await Organization.find({ external: { $ne: true } }).sort({ order: 1, createdAt: 1 }).lean();
      res.json({ data: orgs.map((org) => orgJson(org as never)) });
      return;
    }
    res.json({ data: req.access!.orgs });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /orgs { name, logo?, color?, copyFrom?, kind?, modules? } — copyFrom copia funis, opções e campos de outra empresa.
 * kind "pessoal" (pessoa física) liga só os `modules` escolhidos; "empresa" (padrão) tem tudo.
 */
export async function createOrg(req: Request, res: Response, next: NextFunction) {
  try {
    if (!requireSuper(req, res)) return;
    const name = String(req.body?.name || "").trim();
    if (!name) {
      res.status(400).json({ error: "Informe o nome da empresa." });
      return;
    }
    const copyFrom = isValidObjectId(req.body?.copyFrom) && (await Organization.exists({ _id: req.body.copyFrom })) ? new Types.ObjectId(String(req.body.copyFrom)) : null;
    const org = await createOrganization({
      name,
      logo: typeof req.body.logo === "string" ? req.body.logo.trim() : "",
      color: HEX.test(req.body?.color) ? req.body.color : "",
      copyFrom,
      kind: sanitizeOrgKind(req.body?.kind),
      modules: req.body?.modules,
    });
    res.status(201).json({ data: orgJson(org) });
  } catch (error) {
    next(error);
  }
}

export async function updateOrg(req: Request, res: Response, next: NextFunction) {
  try {
    if (!requireSuper(req, res)) return;
    const org = await Organization.findOne({ _id: req.params.id, external: { $ne: true } });
    if (!org) {
      res.status(404).json({ error: "Empresa não encontrada." });
      return;
    }
    if (typeof req.body.name === "string" && req.body.name.trim()) org.name = req.body.name.trim();
    if (typeof req.body.logo === "string") org.logo = req.body.logo.trim();
    if (typeof req.body.color === "string") org.color = HEX.test(req.body.color) ? req.body.color : "";
    if (typeof req.body.isActive === "boolean") {
      if (!req.body.isActive && (await Organization.countDocuments({ isActive: true, _id: { $ne: org._id } })) === 0) {
        res.status(400).json({ error: "Mantenha pelo menos uma empresa ativa." });
        return;
      }
      org.isActive = req.body.isActive;
    }
    if (req.body.kind !== undefined) org.kind = sanitizeOrgKind(req.body.kind);
    // Ao virar pessoa física sem lista, começa com a sugestão padrão.
    if (org.kind === "pessoal" && (req.body.modules !== undefined || !org.modules?.length)) org.modules = sanitizeOrgModules(req.body.modules);
    if (org.kind === "empresa") org.modules = [];
    await org.save();
    res.json({ data: orgJson(org) });
  } catch (error) {
    next(error);
  }
}

async function deletableOrg(req: Request, res: Response) {
  if (!requireSuper(req, res)) return null;
  const org = isValidObjectId(req.params.id) ? await Organization.findOne({ _id: req.params.id, external: { $ne: true } }) : null;
  if (!org) {
    res.status(404).json({ error: "Empresa não encontrada." });
    return null;
  }
  if (org.isPrimary) {
    res.status(400).json({ error: "A empresa principal não pode ser excluída (ela guarda os dados de antes da separação). Você pode desativá-la." });
    return null;
  }
  if ((await Organization.countDocuments({ _id: { $ne: org._id }, isActive: true })) === 0) {
    res.status(400).json({ error: "Esta é a única empresa ativa: crie ou reative outra antes de excluir." });
    return null;
  }
  return org;
}

/** GET /orgs/:id/usage — o que some junto com a empresa (pessoas que dependem dela e quantidade de registros). */
export async function getOrgUsage(req: Request, res: Response, next: NextFunction) {
  try {
    const org = await deletableOrg(req, res);
    if (!org) return;
    res.json({ data: await organizationUsage(org._id, req.user!._id) });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /orgs/:id { confirmName, confirmMembers? } — exclui a empresa e todos os dados dela, sem volta.
 * Exige digitar o nome exato; se outras pessoas usam a empresa, exige também `confirmMembers: true`.
 */
export async function deleteOrg(req: Request, res: Response, next: NextFunction) {
  try {
    const org = await deletableOrg(req, res);
    if (!org) return;
    if (String(req.body?.confirmName ?? "").trim() !== org.name) {
      res.status(400).json({ error: "Digite o nome exato da empresa para confirmar a exclusão." });
      return;
    }
    const usage = await organizationUsage(org._id, req.user!._id);
    if (usage.members.length && req.body?.confirmMembers !== true) {
      res.status(409).json({ error: "Outras pessoas usam esta empresa. Confirme que elas vão perder o acesso.", data: usage });
      return;
    }
    const deleted = await deleteOrganization(org._id);
    res.json({ data: { _id: String(org._id), deleted } });
  } catch (error) {
    next(error);
  }
}

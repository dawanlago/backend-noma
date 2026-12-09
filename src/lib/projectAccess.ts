import type { Request } from "express";
import { isProjectPrivileged, sectionsFor, type ProjectSection } from "./projectMemberAccess";

/**
 * Alcance nos projetos pelo nível do módulo "projetos": "Todos" vê os projetos da empresa;
 * "Só os meus" vê os projetos em que é responsável, supervisor ou da equipe (memberIds). Sem acesso não vê nenhum.
 */
export function projectScope(req: Request): Record<string, unknown> {
  const user = req.user!;
  const level = req.access?.levels.projetos || (user.role === "admin" ? "all" : "none");
  if (level === "all") return {};
  if (level === "own") return { $or: [{ ownerId: user._id }, { supervisorId: user._id }, { memberIds: user._id }] };
  return { _id: null };
}

export function seesAllProjects(req: Request) {
  return (req.access?.levels.projetos || (req.user!.role === "admin" ? "all" : "none")) === "all";
}

/** Administrador da empresa ativa. */
export function isOrgAdmin(req: Request) {
  return (req.access?.role || req.user?.role) === "admin";
}

interface AccessProject {
  ownerId?: unknown;
  supervisorId?: unknown;
  memberIds?: unknown[];
  memberAccess?: { userId: unknown; sections?: unknown[] }[];
}

/** Seções do projeto que quem está logado enxerga (Equipe → "O que vê"). */
export function projectSections(req: Request, project: AccessProject): ProjectSection[] {
  return sectionsFor(project, req.user!._id, isOrgAdmin(req));
}

/** Só responsável, supervisão e administradores definem o que cada pessoa da equipe vê. */
export function canManageMemberAccess(req: Request, project: AccessProject) {
  return isProjectPrivileged(project, req.user!._id, isOrgAdmin(req));
}

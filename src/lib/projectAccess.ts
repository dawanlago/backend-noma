import type { Request } from "express";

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

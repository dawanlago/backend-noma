import type { Request } from "express";
import { isValidObjectId, Types } from "mongoose";
import Project from "../models/Project";
import Task from "../models/Task";
import ToolDocument from "../models/ToolDocument";
import { recordScope } from "./ownership";
import { hasModule } from "./permissions";
import { projectScope, projectSections } from "./projectAccess";
import { memberOrStepFilter } from "./taskAccess";

/** Até onde a pessoa vai num roteiro que não é dela. */
export const SHARE_LEVELS = ["view", "edit"] as const;
export type ShareLevel = (typeof SHARE_LEVELS)[number];
export type ScriptRight = "owner" | ShareLevel;

const MAX_SHARED = 100;

interface ShareEntry {
  userId: unknown;
  level?: string;
}

/** Lista enviada pela tela: ids válidos, sem repetir e sem o dono; nível desconhecido vira "ver". */
export function sanitizeSharedWith(value: unknown, ownerId: unknown): { userId: string; level: ShareLevel }[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, ShareLevel>();
  for (const item of value) {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const userId = typeof entry.userId === "string" && isValidObjectId(entry.userId) ? entry.userId : "";
    if (!userId || userId === String(ownerId)) continue;
    out.set(userId, entry.level === "edit" ? "edit" : "view");
  }
  return [...out].slice(0, MAX_SHARED).map(([userId, level]) => ({ userId, level }));
}

/** Nível recebido por compartilhamento direto (null = não compartilhado). */
export function sharedLevel(sharedWith: ShareEntry[] | undefined, userId: unknown): ShareLevel | null {
  const entry = (sharedWith || []).find((item) => String(item.userId) === String(userId));
  if (!entry) return null;
  return entry.level === "edit" ? "edit" : "view";
}

/** Filtro de listagem: os próprios e os compartilhados com a pessoa (quem vê tudo não precisa dele). */
export function withShared(scope: Record<string, unknown>, userId: unknown): Record<string, unknown> {
  return scope.ownerId ? { $or: [{ ownerId: scope.ownerId }, { "sharedWith.userId": userId }] } : scope;
}

/** O roteiro está ligado a um projeto (ou demanda) em que a pessoa tem "Roteiro" liberado? */
async function seenThroughProject(req: Request, scriptId: Types.ObjectId) {
  const userId = req.user!._id;
  const tasks = await Task.find({ scriptId, projectId: { $exists: true } }).select("projectId ownerId assigneeIds steps.assigneeId").limit(50).lean();
  const own = tasks.length ? await Task.find({ _id: { $in: tasks.map((task) => task._id) }, ...memberOrStepFilter(userId) }).select("_id").lean() : [];
  const ownIds = new Set(own.map((task) => String(task._id)));
  const projects = await Project.find({ $and: [{ $or: [{ scriptId }, { _id: { $in: tasks.map((task) => task.projectId) } }] }, projectScope(req)] })
    .select("ownerId supervisorId memberIds memberAccess scriptId")
    .limit(50)
    .lean();
  return projects.some((project) => {
    const sections = projectSections(req, project);
    if (!sections.includes("roteiro")) return false;
    if (String(project.scriptId || "") === String(scriptId) || sections.includes("demandas")) return true;
    return tasks.some((task) => String(task.projectId) === String(project._id) && ownIds.has(String(task._id)));
  });
}

/**
 * Roteiro que a pessoa pode abrir e até onde: dono (ou quem vê todos os roteiros), compartilhado para
 * ver/editar, ou só leitura por estar num projeto dela. null = sem acesso.
 */
export async function findScript(req: Request, id: string) {
  if (!isValidObjectId(id)) return null;
  const doc = await ToolDocument.findOne({ _id: id, tool: "script" });
  if (!doc) return null;
  // Sem o módulo Roteiros, só o que compartilharam com a pessoa ou está nos projetos dela.
  const allowed = hasModule(req.user!, "roteiros");
  if (allowed && (!recordScope(req).ownerId || String(doc.ownerId) === String(req.user!._id))) return { doc, right: "owner" as ScriptRight };
  const level = sharedLevel(doc.sharedWith, req.user!._id);
  if (level) return { doc, right: level as ScriptRight };
  return (await seenThroughProject(req, doc._id)) ? { doc, right: "view" as ScriptRight } : null;
}

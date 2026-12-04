import type { Request } from "express";
import { isValidObjectId, Types } from "mongoose";
import Lead from "../models/Lead";
import Project from "../models/Project";
import Task, { type ITask } from "../models/Task";
import User from "../models/User";
import { notify } from "./notifications";
import { ownerScope, recordScope } from "./ownership";
import { projectScope } from "./projectAccess";

/** Máximo de membros por atividade. */
export const MAX_ASSIGNEES = 20;

/** Atividades de uma pessoa: as que ela é responsável ou membro. */
export function memberFilter(userId: unknown): Record<string, unknown> {
  return { $or: [{ ownerId: userId }, { assigneeIds: userId }] };
}

/** Troca o `{ ownerId }` de um escopo de dono por "responsável ou membro". */
export function withMembers(scope: Record<string, unknown>): Record<string, unknown> {
  if (!scope.ownerId) return scope;
  const { ownerId, ...rest } = scope;
  return { ...rest, ...memberFilter(ownerId) };
}

/** Listagem de atividades: quem vê tudo pode filtrar por ?ownerId= (responsável ou membro); os demais veem as suas. */
export function taskListScope(req: Request) {
  return withMembers(ownerScope(req));
}

/** Ler/alterar uma atividade: quem vê tudo acessa qualquer uma; os demais, as que são responsáveis ou membros. */
export function taskRecordScope(req: Request) {
  return withMembers(recordScope(req));
}

/** Ids válidos, sem repetir e sem o responsável (que já é dono). */
export function normalizeAssignees(value: unknown, ownerId?: unknown): Types.ObjectId[] {
  if (!Array.isArray(value)) return [];
  const owner = ownerId ? String(ownerId) : "";
  const ids = [...new Set(value.filter((id) => typeof id === "string" && isValidObjectId(id)).map(String))].filter((id) => id !== owner);
  return ids.slice(0, MAX_ASSIGNEES).map((id) => new Types.ObjectId(id));
}

/** Quem entrou agora na atividade (para avisar), sem contar quem fez a alteração. */
export function addedMembers(previous: unknown[], next: unknown[], actorId: unknown): string[] {
  const before = new Set(previous.map(String));
  const actor = String(actorId);
  return [...new Set(next.map(String))].filter((id) => !before.has(id) && id !== actor);
}

/**
 * Atividade que a pessoa pode abrir: dela (responsável/membro), ou de um projeto ou negociação
 * a que ela tem acesso (as listas do projeto e da negociação mostram as de todos).
 */
export async function findAccessibleTask(req: Request, id: string) {
  if (!isValidObjectId(id)) return null;
  const own = await Task.findOne({ _id: id, ...taskRecordScope(req) });
  if (own) return own;
  const task = await Task.findById(id);
  if (!task) return null;
  if (task.projectId && (await Project.exists({ _id: task.projectId, ...projectScope(req) }))) return task;
  if (task.leadId && (await Lead.exists({ _id: task.leadId, ...recordScope(req) }))) return task;
  return null;
}

/** Link para abrir a atividade no lugar certo (projeto ou Atividades). */
export function taskLink(task: Pick<ITask, "_id" | "projectId">) {
  return task.projectId ? `/projetos/${task.projectId}?demanda=${task._id}` : `/atividades?tarefa=${task._id}`;
}

/** Avisa os membros recém-adicionados à atividade. */
export async function notifyNewMembers(req: Request, task: ITask, previous: unknown[]) {
  const ids = addedMembers(previous, [task.ownerId, ...(task.assigneeIds || [])], req.user!._id);
  if (!ids.length) return;
  await notify(ids, {
    type: "task_member",
    title: `Você foi incluído(a) em: ${task.title}`,
    body: `Por ${req.user!.name}.`,
    link: taskLink(task),
  });
}

interface DecoratableTask {
  ownerId?: unknown;
  assigneeIds?: unknown[];
  leadId?: unknown;
  projectId?: unknown;
  comments?: unknown[];
}

/** Nomes e fotos do responsável e dos membros, nome da negociação e do projeto. */
export async function decorateTasks<T extends DecoratableTask>(tasks: T[]) {
  const userIds = [
    ...new Set(tasks.flatMap((task) => [task.ownerId, ...(task.assigneeIds || [])]).map(String).filter((id) => isValidObjectId(id))),
  ];
  const leadIds = [...new Set(tasks.map((task) => String(task.leadId || "")).filter(Boolean))];
  const projectIds = [...new Set(tasks.map((task) => String(task.projectId || "")).filter(Boolean))];
  const [users, leads, projects] = await Promise.all([
    userIds.length ? User.find({ _id: { $in: userIds } }).select("name avatarUrl").lean() : [],
    leadIds.length ? Lead.find({ _id: { $in: leadIds } }).select("name").lean() : [],
    projectIds.length ? Project.find({ _id: { $in: projectIds } }).select("name phases._id phases.name").lean() : [],
  ]);
  const people = new Map(users.map((user) => [String(user._id), { _id: String(user._id), name: user.name, avatarUrl: user.avatarUrl || "" }]));
  const leadNames = new Map(leads.map((lead) => [String(lead._id), lead.name]));
  const projectById = new Map(projects.map((project) => [String(project._id), project]));
  return tasks.map((task) => {
    const owner = people.get(String(task.ownerId));
    const project = task.projectId ? projectById.get(String(task.projectId)) : undefined;
    return {
      ...task,
      ownerName: owner?.name || "",
      ownerAvatar: owner?.avatarUrl || "",
      assignees: (task.assigneeIds || []).map((id) => people.get(String(id))).filter(Boolean),
      leadName: task.leadId ? leadNames.get(String(task.leadId)) || "" : "",
      projectName: project?.name || "",
      projectPhases: project ? (project.phases || []).map((phase) => ({ _id: String(phase._id), name: phase.name })) : undefined,
      commentsCount: (task.comments || []).length,
    };
  });
}

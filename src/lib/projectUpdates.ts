import { isValidObjectId, Types } from "mongoose";

/** Tamanho máximo do texto de uma atualização do dia. */
export const MAX_UPDATE_LENGTH = 5000;

/** Texto da atualização (vazio = inválido). */
export function updateText(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_UPDATE_LENGTH) : "";
}

/** Filtro das atualizações de um projeto; com `taskId` válido, só as daquela demanda. */
export function updatesFilter(projectId: Types.ObjectId | string, taskId?: unknown): Record<string, unknown> {
  const filter: Record<string, unknown> = { projectId: new Types.ObjectId(String(projectId)) };
  if (typeof taskId === "string" && isValidObjectId(taskId)) filter.taskId = new Types.ObjectId(taskId);
  return filter;
}

/** Só o autor ou quem administra (admin ou acesso "Todos" aos projetos) remove uma atualização. */
export function canDeleteUpdate(
  user: { _id: unknown; role?: string },
  update: { userId: unknown },
  seesAllProjects = false,
): boolean {
  return user.role === "admin" || seesAllProjects || String(update.userId) === String(user._id);
}

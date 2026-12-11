/*
 * Quem recebe os avisos das anotações (sino), em funções puras para testar:
 * - nota/parecer publicado (compartilhado) num espaço: membros do espaço, quem criou o espaço e admins;
 * - mensagem na conversa do espaço: os mesmos (quem foi mencionado recebe o aviso de menção, não os dois);
 * - demanda concluída: responsável e supervisão do projeto, admins e os membros do espaço que recebe os avisos.
 * Quem fez a ação nunca é avisado. Cada pessoa ainda pode desligar o tipo em "Lembretes e avisos".
 */

type Id = { toString(): string } | string | null | undefined;

const ids = (list: Id[]) => [...new Set(list.filter(Boolean).map(String))];

/** Sem repetir e sem quem fez a ação (nem os excluídos). */
export function recipients(list: Id[], actorId: Id, exclude: Id[] = []) {
  const skip = new Set([String(actorId), ...ids(exclude)]);
  return ids(list).filter((id) => !skip.has(id));
}

interface SpaceLike {
  memberIds?: Id[];
  createdBy?: Id;
}

/** Nota/parecer publicado no espaço ou mensagem na conversa: membros, quem criou e admins. */
export function spaceRecipients(space: SpaceLike, adminIds: Id[], actorId: Id, exclude: Id[] = []) {
  return recipients([...(space.memberIds || []), space.createdBy, ...adminIds], actorId, exclude);
}

/**
 * Mencionados que podem ver a mensagem/nota (no espaço: membros e admins).
 * `canSee` decide para cada id; os demais são ignorados (não adianta avisar quem não abre).
 */
export function mentionRecipients(mentioned: Id[], actorId: Id, canSee: (id: string) => boolean) {
  return recipients(mentioned, actorId).filter(canSee);
}

interface ProjectLike {
  ownerId?: Id;
  supervisorId?: Id;
}

/** Demanda concluída: responsável e supervisão do projeto, admins e membros do espaço de avisos. */
export function completionRecipients(project: ProjectLike, adminIds: Id[], actorId: Id, spaceMemberIds: Id[] = []) {
  return recipients([project.ownerId, project.supervisorId, ...adminIds, ...spaceMemberIds], actorId);
}

/**
 * A nota passou a ficar visível no espaço agora? (criada compartilhada, ligou o interruptor
 * ou mudou de espaço já compartilhada). Editar o texto de uma nota já publicada não avisa de novo.
 */
export function becamePublished(before: { shared?: boolean; spaceId?: Id } | null, after: { shared?: boolean; spaceId?: Id }) {
  if (!after.shared || !after.spaceId) return false;
  if (!before || !before.shared || !before.spaceId) return true;
  return String(before.spaceId) !== String(after.spaceId);
}

/** "✅ Ícaro concluiu P05.12 – Natal · Projeto X" (formato do aviso "responsável (check)"). */
export function completionMessage(actorName: string, task: { title: string; code?: string }, projectName: string) {
  const code = task.code ? `${task.code} – ` : "";
  return `✅ ${actorName || "Alguém"} concluiu ${code}${task.title}${projectName ? ` · ${projectName}` : ""}`;
}

import type { Request } from "express";
import NoteSpace from "../models/NoteSpace";
import Project from "../models/Project";
import SpaceMessage from "../models/SpaceMessage";
import type { ITask } from "../models/Task";
import { emitDemandFinished } from "./alerts/events";
import { completionMessage, completionRecipients } from "./noteActivity";
import { notify, orgAdmins } from "./notifications";
import { taskLink } from "./taskAccess";

/*
 * Demanda concluída (status/done passou para concluído):
 * 1) avisa no sino o responsável e a supervisão do projeto, os admins e os membros do espaço de avisos
 *    (cada um pode desligar "Demandas concluídas" em Lembretes e avisos);
 * 2) posta "✅ fulano concluiu código – demanda · projeto" na conversa do espaço escolhido no projeto
 *    ("Avisar conclusões no espaço"; padrão: Espaço Produção) — é o aviso padrão "responsável (check)";
 * 3) dispara o evento "Editor finalizou (check)" para os avisos personalizados (lib/alerts).
 * Nunca derruba a ação que concluiu a demanda.
 *
 * Uso nos controllers: guarde `const wasDone = task.done` antes de aplicar o corpo e, depois de salvar,
 * `if (!wasDone && task.done) await onDemandCompleted(req, task)`.
 */

/** Espaço que recebe os avisos de conclusão do projeto (null = desligado). */
export async function completionSpaceOf(project: { completionSpaceId?: unknown; completionSpaceOff?: boolean }) {
  if (project.completionSpaceOff) return null;
  if (project.completionSpaceId) {
    const chosen = await NoteSpace.findById(project.completionSpaceId).select("name memberIds createdBy").lean();
    if (chosen) return chosen;
  }
  return NoteSpace.findOne({ mode: "producao" }).select("name memberIds createdBy").lean();
}

export async function onDemandCompleted(req: Request, task: ITask) {
  try {
    if (!task.projectId || (task as { isTemplate?: boolean }).isTemplate) return;
    const project = await Project.findById(task.projectId).select("name ownerId supervisorId memberIds completionSpaceId completionSpaceOff").lean();
    if (!project) return;
    const actor = req.user!;
    const code = (task as unknown as { code?: string }).code || "";
    const text = completionMessage(actor.name, { title: task.title, code }, project.name);
    const link = taskLink(task);
    const space = await completionSpaceOf(project);
    if (space) {
      await SpaceMessage.create({ spaceId: space._id, kind: "system", text, refs: [{ type: "project", id: project._id }], meta: { taskId: task._id, projectId: project._id, link } });
    }
    const admins = await orgAdmins();
    await notify(completionRecipients(project, admins, actor._id, space?.memberIds || []), {
      type: "demand_completed",
      title: `${actor.name} concluiu: ${code ? `[${code}] ` : ""}${task.title}`,
      body: `Projeto "${project.name}"${space ? ` · avisado no ${space.name}` : ""}`,
      link,
      pref: "demandCompleted",
      // Cada pessoa recebe pelos canais/frequência da aba "Avisos" do espaço (a mensagem já está na conversa).
      space: space ? { id: space._id, category: "system", noSpacePost: true } : undefined,
    });
    // Avisos personalizados "Editor finalizou (check)" (sem repetir a mensagem no espaço que já recebeu).
    await emitDemandFinished(req, task, project as never, actor.name, space ? String(space._id) : undefined);
  } catch (error) {
    console.error("[demanda concluída]", error instanceof Error ? error.message : error);
  }
}

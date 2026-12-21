import type { Request } from "express";
import { Types, isValidObjectId } from "mongoose";
import NoteSpace from "../models/NoteSpace";
import Project from "../models/Project";
import SpaceMessage from "../models/SpaceMessage";
import User from "../models/User";
import type { ITask } from "../models/Task";
import { sendNow } from "./alerts/deliver";
import { emitDemandFinished } from "./alerts/events";
import { emailConfigured, sendMail } from "./email";
import { sanitizeFinishNotice, type FinishNotice } from "./finishNotice";
import { completionMessage, completionRecipients } from "./noteActivity";
import { notify, orgAdmins } from "./notifications";
import { orgPeopleFilter } from "./orgPeople";
import { isOrgAdmin } from "./projectAccess";
import { taskLink } from "./taskAccess";
import { currentOrgId } from "./tenant";
import { sendWhatsAppText, zapiReady } from "./zapi";

/*
 * Demanda concluída (status/done passou para concluído):
 * 1) avisa quem foi escolhido ao concluir (ou no padrão do quadro, `finishNotice`), pelos canais escolhidos;
 *    sem escolha, avisa no sino o responsável e a supervisão do projeto, os admins e os membros do espaço
 *    (cada um pode desligar "Demandas concluídas" em Lembretes e avisos);
 * 2) posta "✅ fulano concluiu código – demanda · projeto" na conversa do espaço da atividade; sem um, no
 *    espaço escolhido no projeto ("Avisar conclusões no espaço"; padrão: Espaço Produção);
 * 3) dispara o evento "Editor finalizou (check)" para os avisos personalizados (lib/alerts).
 * Atividade sem projeto só avisa quando tem um espaço escolhido.
 * Nunca derruba a ação que concluiu a demanda.
 *
 * Uso nos controllers: guarde `const wasDone = task.done` antes de aplicar o corpo e, depois de salvar,
 * `if (!wasDone && task.done) await onDemandCompleted(req, task)`.
 */

interface SpaceChoice {
  completionSpaceId?: unknown;
  completionSpaceOff?: boolean;
}

const SPACE_FIELDS = "name memberIds createdBy";

async function chosenSpace(choice: SpaceChoice) {
  return choice.completionSpaceId ? NoteSpace.findById(choice.completionSpaceId).select(SPACE_FIELDS).lean() : null;
}

/** Espaço que recebe os avisos de conclusão do projeto (null = desligado). */
export async function completionSpaceOf(project: SpaceChoice) {
  if (project.completionSpaceOff) return null;
  return (await chosenSpace(project)) || NoteSpace.findOne({ mode: "producao" }).select(SPACE_FIELDS).lean();
}

/** Espaço da atividade: o dela ou, sem escolha, o do projeto. */
export async function taskCompletionSpace(task: SpaceChoice, project: SpaceChoice | null) {
  if (task.completionSpaceOff) return null;
  return (await chosenSpace(task)) || (project ? completionSpaceOf(project) : null);
}

/** Espaços em que a pessoa pode publicar as conclusões (os dela; admins, todos). */
export function visibleSpaces(req: Request) {
  return NoteSpace.find(isOrgAdmin(req) ? {} : { memberIds: req.user!._id })
    .select("name")
    .sort({ order: 1, createdAt: 1 })
    .lean();
}

/** `completionSpace` do corpo: "" = o do projeto, "none" = não publicar, ou o id de um espaço da pessoa. */
export async function applyCompletionSpace(req: Request, task: ITask, value: unknown) {
  if (typeof value !== "string") return;
  if (value === "none" || !value) {
    task.completionSpaceOff = value === "none";
    task.completionSpaceId = undefined;
    return;
  }
  if (!isValidObjectId(value) || !(await visibleSpaces(req)).some((space) => String(space._id) === value)) return;
  task.completionSpaceOff = false;
  task.completionSpaceId = new Types.ObjectId(value);
}

/** Aviso escolhido: pessoas da empresa pelos canais marcados e contatos de fora. */
async function sendFinishNotice(req: Request, notice: FinishNotice, payload: { title: string; body: string; link: string; outside: string }) {
  if (!notice.channels.length) return;
  const orgId = currentOrgId();
  if (notice.userIds.length && orgId) {
    const people = await User.find({ $and: [{ _id: { $in: notice.userIds }, isActive: true }, await orgPeopleFilter(orgId)] })
      .select("_id")
      .lean();
    await sendNow(
      people.map((person) => ({ userId: String(person._id), channels: notice.channels })),
      { type: "demand_completed", title: payload.title, body: payload.body, link: payload.link },
    );
  }
  const jobs: Promise<unknown>[] = [];
  if (notice.emails.length && emailConfigured()) jobs.push(...notice.emails.map((to) => sendMail({ to, subject: payload.outside, text: payload.outside })));
  if (notice.phones.length && (await zapiReady())) jobs.push(...notice.phones.map((phone) => sendWhatsAppText(phone, payload.outside)));
  for (const result of await Promise.allSettled(jobs)) {
    if (result.status === "rejected") console.error("[aviso de conclusão]", result.reason instanceof Error ? result.reason.message : result.reason);
  }
}

export async function onDemandCompleted(req: Request, task: ITask) {
  try {
    if ((task as { isTemplate?: boolean }).isTemplate) return;
    const project = task.projectId
      ? await Project.findById(task.projectId).select("name ownerId supervisorId memberIds completionSpaceId completionSpaceOff finishNotice").lean()
      : null;
    if (task.projectId && !project) return;
    const space = await taskCompletionSpace(task, project);
    if (!project && !space) return;
    const actor = req.user!;
    const code = (task as unknown as { code?: string }).code || "";
    const text = completionMessage(actor.name, { title: task.title, code }, project?.name || "");
    const link = taskLink(task);
    if (space) {
      await SpaceMessage.create({
        spaceId: space._id,
        kind: "system",
        text,
        refs: project ? [{ type: "project", id: project._id }] : [],
        meta: { taskId: task._id, projectId: project?._id, link },
      });
    }
    const title = `${actor.name} concluiu: ${code ? `[${code}] ` : ""}${task.title}`;
    const body = [project ? `Projeto "${project.name}"` : "", space ? `avisado no ${space.name}` : ""].filter(Boolean).join(" · ");
    const notice = sanitizeFinishNotice(req.body?.finishNotice) || sanitizeFinishNotice(project?.finishNotice);
    if (notice) {
      await sendFinishNotice(req, notice, { title, body, link, outside: text });
    } else {
      const recipients = project
        ? completionRecipients(project, await orgAdmins(), actor._id, space?.memberIds || [])
        : completionRecipients({ ownerId: task.ownerId } as never, [], actor._id, space?.memberIds || []);
      await notify(recipients, {
        type: "demand_completed",
        title,
        body,
        link,
        pref: "demandCompleted",
        // Cada pessoa recebe pelos canais/frequência da aba "Avisos" do espaço (a mensagem já está na conversa).
        space: space ? { id: space._id, category: "system", noSpacePost: true } : undefined,
      });
    }
    // Avisos personalizados "Editor finalizou (check)" (sem repetir a mensagem no espaço que já recebeu).
    if (project) await emitDemandFinished(req, task, project as never, actor.name, space ? String(space._id) : undefined);
  } catch (error) {
    console.error("[demanda concluída]", error instanceof Error ? error.message : error);
  }
}

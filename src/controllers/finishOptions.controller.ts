import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Project from "../models/Project";
import SpaceAlertPref from "../models/SpaceAlertPref";
import User from "../models/User";
import { taskCompletionSpace, visibleSpaces } from "../lib/demandCompletion";
import { emailConfigured } from "../lib/email";
import { sanitizeFinishNotice } from "../lib/finishNotice";
import { completionRecipients } from "../lib/noteActivity";
import { orgAdmins } from "../lib/notifications";
import { orgPeopleFilter } from "../lib/orgPeople";
import { projectScope } from "../lib/projectAccess";
import { findAccessibleTask } from "../lib/taskAccess";
import { currentOrgId } from "../lib/tenant";
import { zapiReady } from "../lib/zapi";

/** GET /completion-spaces — espaços em que a pessoa pode publicar a conclusão de uma atividade. */
export async function listCompletionSpaces(req: Request, res: Response, next: NextFunction) {
  try {
    const spaces = await visibleSpaces(req);
    res.json({ data: spaces.map((space) => ({ _id: String(space._id), name: space.name })) });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /finish-options?taskId= | ?projectId= — o que dá para escolher ao concluir: pessoas (e quem tem
 * WhatsApp cadastrado), canais disponíveis, o espaço que recebe a conclusão e o padrão do quadro.
 */
export async function getFinishOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const { taskId, projectId } = req.query;
    const fields = "ownerId supervisorId memberIds completionSpaceId completionSpaceOff finishNotice";
    let task: Awaited<ReturnType<typeof findAccessibleTask>> = null;
    let project = null;
    if (typeof taskId === "string" && isValidObjectId(taskId)) {
      task = await findAccessibleTask(req, taskId);
      if (task?.projectId) project = await Project.findById(task.projectId).select(fields).lean();
    } else if (typeof projectId === "string" && isValidObjectId(projectId)) {
      project = await Project.findOne({ _id: projectId, ...projectScope(req) }).select(fields).lean();
    }
    if (!task && !project) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    const [space, spaces, whatsapp, admins] = await Promise.all([taskCompletionSpace(task || {}, project), visibleSpaces(req), zapiReady(), orgAdmins()]);
    const users = await User.find({ $and: [{ isActive: { $ne: false } }, await orgPeopleFilter(currentOrgId())] })
      .select("name avatarUrl")
      .sort({ name: 1 })
      .lean();
    const phones = new Set(
      (await SpaceAlertPref.find({ userId: { $in: users.map((user) => user._id) }, phone: { $ne: "" } }).select("userId").lean()).map((pref) => String(pref.userId)),
    );
    const known = new Set(users.map((user) => String(user._id)));
    const defaults = completionRecipients((project || { ownerId: task!.ownerId }) as never, project ? admins : [], req.user!._id, space?.memberIds || []);
    res.json({
      data: {
        people: users.map((user) => ({ _id: String(user._id), name: user.name, avatarUrl: user.avatarUrl || "", whatsapp: phones.has(String(user._id)) })),
        /** Quem recebe hoje, sem escolha nenhuma. */
        defaultIds: defaults.map(String).filter((id) => known.has(id)),
        channels: { email: emailConfigured(), whatsapp },
        spaces: spaces.map((item) => ({ _id: String(item._id), name: item.name })),
        space: space ? { _id: String(space._id), name: space.name } : null,
        notice: sanitizeFinishNotice(project?.finishNotice),
      },
    });
  } catch (error) {
    next(error);
  }
}

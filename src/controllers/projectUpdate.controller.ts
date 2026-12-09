import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Project from "../models/Project";
import ProjectUpdate from "../models/ProjectUpdate";
import Task from "../models/Task";
import { projectScope, projectSections, seesAllProjects } from "../lib/projectAccess";
import { canDeleteUpdate, updateText, updatesFilter } from "../lib/projectUpdates";

function notFound(res: Response, what = "Projeto não encontrado.") {
  res.status(404).json({ error: what });
}

async function findProject(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  const project = await Project.findOne({ _id: req.params.id, ...projectScope(req) }).select("_id ownerId supervisorId memberAccess").lean();
  // Equipe sem a seção "Atualizações" não vê nem publica atualizações.
  if (project && !projectSections(req, project).includes("atualizacoes")) return null;
  return project;
}

/** GET /projects/:id/updates?taskId= — mais recentes primeiro. */
export async function listProjectUpdates(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const docs = await ProjectUpdate.find(updatesFilter(project._id, req.query.taskId)).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ data: docs });
  } catch (error) {
    next(error);
  }
}

/** POST /projects/:id/updates { text, taskId? } */
export async function createProjectUpdate(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const body = (req.body || {}) as Record<string, unknown>;
    const text = updateText(body.text);
    if (!text) {
      res.status(400).json({ error: "Escreva a atualização." });
      return;
    }
    let taskId;
    if (body.taskId !== undefined && body.taskId !== null && body.taskId !== "") {
      // A demanda precisa ser deste projeto.
      const task =
        typeof body.taskId === "string" && isValidObjectId(body.taskId)
          ? await Task.findOne({ _id: body.taskId, projectId: project._id }).select("_id").lean()
          : null;
      if (!task) return notFound(res, "Demanda não encontrada.");
      taskId = task._id;
    }
    const update = await ProjectUpdate.create({
      projectId: project._id,
      taskId,
      userId: req.user!._id,
      userName: req.user!.name || "",
      text,
    });
    res.status(201).json({ data: update.toObject() });
  } catch (error) {
    next(error);
  }
}

/** DELETE /projects/:id/updates/:updateId — autor ou administrador. */
export async function deleteProjectUpdate(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project || !isValidObjectId(req.params.updateId)) return notFound(res);
    const update = await ProjectUpdate.findOne({ _id: req.params.updateId, projectId: project._id });
    if (!update) return notFound(res, "Atualização não encontrada.");
    if (!canDeleteUpdate(req.user!, update, seesAllProjects(req))) {
      res.status(403).json({ error: "Só quem publicou pode remover esta atualização." });
      return;
    }
    await update.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

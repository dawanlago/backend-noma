import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Task from "../models/Task";
import TaskLabel from "../models/TaskLabel";
import { seesAllProjects } from "../lib/projectAccess";
import { MAX_TASK_LABELS, isTaskLabelColor, labelKey, labelName } from "../lib/taskLabels";

function out(label: { _id: unknown; name: string; color: string; createdBy?: unknown }) {
  return { _id: String(label._id), name: label.name, color: label.color, createdBy: label.createdBy ? String(label.createdBy) : "" };
}

/** Já existe outra etiqueta com o mesmo nome (sem acento/caixa)? */
async function nameTaken(name: string, exceptId?: string) {
  const labels = await TaskLabel.find().select("name").lean();
  return labels.some((label) => String(label._id) !== exceptId && labelKey(label.name) === labelKey(name));
}

/** Renomear/apagar: quem vê todos os projetos ou quem criou a etiqueta. */
function canManage(req: Request, label: { createdBy?: unknown }) {
  return seesAllProjects(req) || (label.createdBy && String(label.createdBy) === String(req.user!._id));
}

/** GET /task-labels */
export async function listTaskLabels(_req: Request, res: Response, next: NextFunction) {
  try {
    const labels = await TaskLabel.find().sort({ name: 1 }).limit(MAX_TASK_LABELS).lean();
    res.json({ data: labels.map(out) });
  } catch (error) {
    next(error);
  }
}

/** POST /task-labels { name, color } */
export async function createTaskLabel(req: Request, res: Response, next: NextFunction) {
  try {
    const name = labelName(req.body?.name);
    if (!name) {
      res.status(400).json({ error: "Informe o nome da etiqueta." });
      return;
    }
    if ((await TaskLabel.countDocuments()) >= MAX_TASK_LABELS) {
      res.status(400).json({ error: `Limite de ${MAX_TASK_LABELS} etiquetas atingido.` });
      return;
    }
    if (await nameTaken(name)) {
      res.status(409).json({ error: `Já existe a etiqueta "${name}".` });
      return;
    }
    const color = isTaskLabelColor(req.body?.color) ? req.body.color : "tan";
    const label = await TaskLabel.create({ name, color, createdBy: req.user!._id });
    res.status(201).json({ data: out(label.toObject()) });
  } catch (error) {
    next(error);
  }
}

/** PATCH /task-labels/:id { name?, color? } */
export async function updateTaskLabel(req: Request, res: Response, next: NextFunction) {
  try {
    const label = isValidObjectId(req.params.id) ? await TaskLabel.findById(req.params.id) : null;
    if (!label) {
      res.status(404).json({ error: "Etiqueta não encontrada." });
      return;
    }
    if (!canManage(req, label)) {
      res.status(403).json({ error: "Só quem criou a etiqueta (ou quem vê todos os projetos) pode alterá-la." });
      return;
    }
    if (req.body?.name !== undefined) {
      const name = labelName(req.body.name);
      if (!name) {
        res.status(400).json({ error: "Informe o nome da etiqueta." });
        return;
      }
      if (await nameTaken(name, String(label._id))) {
        res.status(409).json({ error: `Já existe a etiqueta "${name}".` });
        return;
      }
      label.name = name;
    }
    if (isTaskLabelColor(req.body?.color)) label.color = req.body.color;
    await label.save();
    res.json({ data: out(label.toObject()) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /task-labels/:id — apaga e tira das demandas. */
export async function deleteTaskLabel(req: Request, res: Response, next: NextFunction) {
  try {
    const label = isValidObjectId(req.params.id) ? await TaskLabel.findById(req.params.id) : null;
    if (!label) {
      res.status(404).json({ error: "Etiqueta não encontrada." });
      return;
    }
    if (!canManage(req, label)) {
      res.status(403).json({ error: "Só quem criou a etiqueta (ou quem vê todos os projetos) pode apagá-la." });
      return;
    }
    await label.deleteOne();
    await Task.updateMany({ labelIds: label._id }, { $pull: { labelIds: label._id } }, { timestamps: false });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

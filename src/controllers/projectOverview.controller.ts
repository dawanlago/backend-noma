import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Project from "../models/Project";
import ProjectBoard, { type IProjectBoard } from "../models/ProjectBoard";
import Task from "../models/Task";
import { projectScope, seesAllProjects } from "../lib/projectAccess";
import { orderedIds } from "../lib/projectBoard";
import { orgFilter } from "../lib/tenant";
import { DEFAULT_OVERVIEW_COLUMNS, sanitizeManualIds, sanitizeOverviewColumns } from "../lib/overviewColumns";

/* ---------- Ordem manual das demandas na página do projeto ---------- */

/**
 * POST /projects/:id/tasks/order { ids } — ordem manual das demandas de uma coluna (etapa) da
 * página do projeto (posição = índice). Só grava demandas deste projeto; a troca de etapa continua
 * pelo PATCH da demanda (que conclui/reabre e avisa as pessoas).
 */
export async function orderProjectTasks(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const project = await Project.findOne({ _id: req.params.id, ...projectScope(req) }).select("_id").lean();
    if (!project) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const ids = orderedIds(req.body?.ids);
    if (!ids.length) {
      res.status(400).json({ error: "Informe a ordem das demandas." });
      return;
    }
    const ops = ids.map((id, position) => ({
      updateOne: {
        filter: { _id: new Types.ObjectId(id), projectId: project._id, ...orgFilter() },
        update: { $set: { boardPosition: position } },
      },
    }));
    await Task.bulkWrite(ops);
    res.json({ data: { ids } });
  } catch (error) {
    next(error);
  }
}

/* ---------- Colunas personalizáveis da visão geral ---------- */

async function boardDoc(): Promise<IProjectBoard> {
  return (await ProjectBoard.findOne()) || new ProjectBoard();
}

function columnsOut(board: IProjectBoard) {
  const saved = board.overviewColumns || [];
  if (!saved.length) return { columns: DEFAULT_OVERVIEW_COLUMNS.map((column, index) => ({ ...column, _id: `padrao-${index}` })), custom: false };
  return {
    columns: saved.map((column) => ({
      _id: String(column._id),
      name: column.name,
      kind: column.kind,
      value: column.value,
      taskIds: (column.taskIds || []).map(String),
    })),
    custom: true,
  };
}

function denied(req: Request, res: Response) {
  if (seesAllProjects(req)) return false;
  res.status(403).json({ error: "Só quem vê todos os projetos acessa a visão geral." });
  return true;
}

/** GET /projects/overview/columns — colunas da visão geral (padrão até alguém personalizar). */
export async function getOverviewColumns(req: Request, res: Response, next: NextFunction) {
  try {
    if (denied(req, res)) return;
    res.json({ data: columnsOut(await boardDoc()) });
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /projects/overview/columns { columns } — cria, renomeia, reordena e remove colunas.
 * `columns: []` volta às colunas padrão.
 */
export async function saveOverviewColumns(req: Request, res: Response, next: NextFunction) {
  try {
    if (denied(req, res)) return;
    const raw = req.body?.columns;
    if (!Array.isArray(raw)) {
      res.status(400).json({ error: "Informe as colunas." });
      return;
    }
    const columns = sanitizeOverviewColumns(raw);
    if (raw.length && !columns.length) {
      res.status(400).json({ error: "Colunas inválidas: dê um nome e uma regra para cada uma." });
      return;
    }
    const board = await boardDoc();
    board.set(
      "overviewColumns",
      columns.map((column) => ({ ...(column._id ? { _id: column._id } : {}), name: column.name, kind: column.kind, value: column.value, taskIds: column.taskIds })),
    );
    await board.save();
    res.json({ data: columnsOut(board) });
  } catch (error) {
    next(error);
  }
}

/** PUT /projects/overview/columns/:columnId/cards { ids } — demandas (na ordem) de uma coluna manual. */
export async function setOverviewColumnCards(req: Request, res: Response, next: NextFunction) {
  try {
    if (denied(req, res)) return;
    const board = await boardDoc();
    const column = (board.overviewColumns || []).find((item) => String(item._id) === req.params.columnId);
    if (!column || column.kind !== "manual") {
      res.status(404).json({ error: "Coluna manual não encontrada." });
      return;
    }
    column.set("taskIds", sanitizeManualIds(req.body?.ids));
    await board.save();
    res.json({ data: columnsOut(board) });
  } catch (error) {
    next(error);
  }
}

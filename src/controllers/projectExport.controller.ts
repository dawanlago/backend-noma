import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Project from "../models/Project";
import Task from "../models/Task";
import TaskLabel from "../models/TaskLabel";
import { DEMAND_EXPORT_COLUMNS, demandExportRow, type ExportTask } from "../lib/demandExport";
import { projectScope, projectSections } from "../lib/projectAccess";
import { stripTaskDocuments } from "../lib/projectMemberAccess";
import { decorateTasks, memberOrStepFilter } from "../lib/taskAccess";
import { withDemandLinks } from "../lib/taskFields";
import { buildXlsx } from "../lib/xlsxWriter";

/** GET /projects/:id/export — demandas do quadro em .xlsx, no modelo da importação. */
export async function exportDemands(req: Request, res: Response, next: NextFunction) {
  try {
    const project = isValidObjectId(req.params.id) ? await Project.findOne({ _id: req.params.id, ...projectScope(req) }).lean() : null;
    if (!project) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    // Mesmas regras da página do projeto: só o que a pessoa enxerga.
    const sections = projectSections(req, project);
    const own = sections.includes("demandas") ? {} : memberOrStepFilter(req.user!._id);
    const [docs, labels] = await Promise.all([
      Task.find({ projectId: project._id, hiddenFromProjectBoard: { $ne: true }, ...own }).sort({ boardPosition: 1, createdAt: 1 }).lean(),
      TaskLabel.find().select("name").lean(),
    ]);
    const order = new Map(project.phases.map((phase, index) => [String(phase._id), index]));
    const position = (phaseId: unknown) => order.get(String(phaseId || "")) ?? order.size;
    const tasks = (await decorateTasks(docs))
      .map((task) => stripTaskDocuments(withDemandLinks(task as never) as unknown as Record<string, unknown>, sections) as unknown as ExportTask)
      .sort((a, b) => position(a.phaseId) - position(b.phaseId));
    const phaseNames = new Map(project.phases.map((phase) => [String(phase._id), phase.name]));
    const labelNames = new Map(labels.map((label) => [String(label._id), label.name]));
    const file = buildXlsx("Demandas", DEMAND_EXPORT_COLUMNS, tasks.map((task) => demandExportRow(task, phaseNames, labelNames)));
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="demandas.xlsx"');
    res.setHeader("Cache-Control", "no-store");
    res.send(file);
  } catch (error) {
    next(error);
  }
}

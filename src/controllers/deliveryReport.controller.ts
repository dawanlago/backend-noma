import type { NextFunction, Request, Response } from "express";
import { deliveryRow, deliveryTotals, groupDeliveries, monthlySeries, monthsBetween, reportPeriod } from "../lib/deliveryReport";
import { daysBetween, todayBR } from "../lib/lateCharge";
import { seesAllProjects } from "../lib/projectAccess";
import { addDays, dayStart } from "../lib/timeTracking";
import Project from "../models/Project";
import Task from "../models/Task";
import User from "../models/User";

const NO_CLIENT = "Sem cliente";

/**
 * GET /projects/deliveries/report?from=&to=&client=&projectId=
 * Dashboard de entregas dos projetos (quadros arquivados também contam). Mesma regra da visão geral:
 * só quem vê todos os projetos.
 */
export async function deliveryReport(req: Request, res: Response, next: NextFunction) {
  try {
    if (!seesAllProjects(req)) {
      res.status(403).json({ error: "Só quem vê todos os projetos acessa o dashboard de entregas." });
      return;
    }
    const today = todayBR();
    const { from, to } = reportPeriod(req.query.from, req.query.to, today);
    const client = typeof req.query.client === "string" ? req.query.client.trim() : "";
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId.trim() : "";

    const projects = await Project.find({ status: { $ne: "cancelado" }, isTemplate: { $ne: true } }).select("name clientName archivedAt").sort({ name: 1 }).lean();
    const info = new Map(projects.map((item) => [String(item._id), { name: item.name, client: (item.clientName || "").trim() || NO_CLIENT, archived: Boolean(item.archivedAt) }]));
    const chosen = projects.filter((item) => (!projectId || String(item._id) === projectId) && (!client || info.get(String(item._id))!.client === client));
    const base = { projectId: { $in: chosen.map((item) => item._id) }, isTemplate: { $ne: true }, hiddenFromProjectBoard: { $ne: true } };

    const [done, open] = await Promise.all([
      Task.find({ ...base, done: true, doneAt: { $gte: dayStart(from), $lt: dayStart(addDays(to, 1)) } })
        .select("title projectId ownerId dueDate done doneAt createdAt adjustmentRounds deliveryType history.kind")
        .sort({ doneAt: -1 })
        .limit(5000)
        .lean(),
      // Em aberto e já fora do prazo hoje (quadro arquivado não cobra prazo).
      Task.find({ ...base, projectId: { $in: chosen.filter((item) => !item.archivedAt).map((item) => item._id) }, done: { $ne: true }, dueDate: { $gt: "", $lt: today } })
        .select("dueDate")
        .limit(5000)
        .lean(),
    ]);
    const owners = await User.find({ _id: { $in: [...new Set(done.map((task) => String(task.ownerId)))] } }).select("name").lean();
    const ownerName = new Map(owners.map((user) => [String(user._id), user.name]));
    const rows = done.map((task) => deliveryRow(task, info.get(String(task.projectId)), ownerName.get(String(task.ownerId)) || "Sem responsável"));

    res.json({
      data: {
        period: { from, to },
        totals: {
          ...deliveryTotals(rows),
          openLate: open.length,
          openLateDays: open.reduce((sum, task) => sum + daysBetween(task.dueDate!, today), 0),
        },
        months: monthlySeries(rows, monthsBetween(from, to)),
        byClient: groupDeliveries(rows, (row) => row.client, (row) => row.client),
        byProject: groupDeliveries(rows, (row) => row.projectId, (row) => row.project),
        byPerson: groupDeliveries(rows, (row) => row.ownerId, (row) => row.owner),
        byType: groupDeliveries(rows, (row) => row.type, (row) => row.type || "Sem tipo"),
        rows: rows.slice(0, 500),
      },
      meta: {
        clients: [...new Set([...info.values()].map((item) => item.client))].sort((a, b) => a.localeCompare(b, "pt-BR")),
        projects: projects.map((item) => ({ id: String(item._id), ...info.get(String(item._id))! })),
      },
    });
  } catch (error) {
    next(error);
  }
}

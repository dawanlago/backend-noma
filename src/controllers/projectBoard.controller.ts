import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, models, Types } from "mongoose";
import Lead from "../models/Lead";
import Project from "../models/Project";
import ProjectBoard, { type IProjectBoard } from "../models/ProjectBoard";
import ProjectCardTemplate from "../models/ProjectCardTemplate";
import ProjectUpdate from "../models/ProjectUpdate";
import Task from "../models/Task";
import ToolDocument from "../models/ToolDocument";
import { projectScope, seesAllProjects } from "../lib/projectAccess";
import {
  DEFAULT_BOARD_STAGES,
  buildTemplateTasks,
  isRecurrence,
  moveUpdate,
  orderedIds,
  overviewColumn,
  projectToTemplatePhases,
  recurrenceToProject,
  resolveStageId,
  sanitizeStages,
  sanitizeTemplatePhases,
  statusAfterMove,
  templateSummary,
  weekWindow,
  type Recurrence,
} from "../lib/projectBoard";
import { labelKey } from "../lib/taskLabels";
import TaskLabel from "../models/TaskLabel";
import { decorateTasks } from "../lib/taskAccess";
import { applyBody, briefingForLead, detail, leadScope, notifySupervisor } from "./project.controller";

/** Quadro da empresa (cria com as etapas padrão na primeira vez). */
async function loadBoard(): Promise<IProjectBoard> {
  const board = await ProjectBoard.findOne();
  if (board?.stages.length) return board;
  const created = board || new ProjectBoard();
  created.set("stages", DEFAULT_BOARD_STAGES);
  await created.save();
  return created;
}

function stagesOut(board: IProjectBoard) {
  return board.stages.map((stage) => ({ _id: String(stage._id), name: stage.name, done: stage.done }));
}

/** GET /projects/board — etapas do quadro. */
export async function getBoard(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: { stages: stagesOut(await loadBoard()) } });
  } catch (error) {
    next(error);
  }
}

/** PUT /projects/board { stages } — renomear, reordenar, incluir e remover etapas. Só quem vê todos os projetos. */
export async function saveBoard(req: Request, res: Response, next: NextFunction) {
  try {
    if (!seesAllProjects(req)) {
      res.status(403).json({ error: "Só quem vê todos os projetos pode mudar as etapas do quadro." });
      return;
    }
    const board = await loadBoard();
    const stages = sanitizeStages(req.body?.stages, board.stages);
    if (!stages) {
      res.status(400).json({ error: "Informe ao menos uma etapa." });
      return;
    }
    // Só uma etapa de entrega (a primeira marcada).
    let seenDone = false;
    for (const stage of stages) {
      if (stage.done && seenDone) stage.done = false;
      if (stage.done) seenDone = true;
    }
    const kept = new Set(stages.map((stage) => String(stage._id)));
    const removed = board.stages.map((stage) => String(stage._id)).filter((id) => !kept.has(id));
    board.set("stages", stages);
    await board.save();
    // Projetos de etapas removidas voltam para a posição padrão (primeira etapa / entregue).
    if (removed.length) await Project.updateMany({ boardStageId: { $in: removed } }, { $unset: { boardStageId: 1 } });
    res.json({ data: { stages: stagesOut(board) } });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /projects/board/stats — por projeto visível: etapa do quadro (resolvida para os projetos
 * antigos), tempo registrado (total) e nº de atualizações do dia publicadas.
 */
export async function boardStats(req: Request, res: Response, next: NextFunction) {
  try {
    const [board, projects] = await Promise.all([loadBoard(), Project.find(projectScope(req)).select("_id status boardStageId").limit(1000).lean()]);
    const ids = projects.map((project) => project._id);
    const stats: Record<string, { stageId: string; sec: number; updates: number }> = {};
    for (const project of projects) stats[String(project._id)] = { stageId: resolveStageId(project, board.stages), sec: 0, updates: 0 };
    if (ids.length) {
      const updates = await ProjectUpdate.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { projectId: { $in: ids } } },
        { $group: { _id: "$projectId", count: { $sum: 1 } } },
      ]);
      for (const row of updates) if (stats[String(row._id)]) stats[String(row._id)].updates = row.count;
      // Registro de tempo (modelo do módulo de tempo): soma das entradas; a que está rodando conta até agora.
      const TimeEntry = models.TimeEntry;
      if (TimeEntry) {
        const times = await TimeEntry.aggregate<{ _id: Types.ObjectId; sec: number }>([
          { $match: { projectId: { $in: ids } } },
          {
            $group: {
              _id: "$projectId",
              sec: {
                $sum: {
                  $cond: [
                    { $ifNull: ["$endedAt", false] },
                    { $ifNull: ["$durationSec", 0] },
                    { $divide: [{ $subtract: ["$$NOW", "$startedAt"] }, 1000] },
                  ],
                },
              },
            },
          },
        ]);
        for (const row of times) if (stats[String(row._id)]) stats[String(row._id)].sec = Math.max(0, Math.round(row.sec));
      }
    }
    res.json({ data: stats });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /projects/:id/move { stageId, orderedIds? } — muda o cartão de etapa (e o status quando entra/sai
 * da entrega). Atômico (findOneAndUpdate com $set): vários usuários movendo ao mesmo tempo não dão conflito
 * de versão; devolve o cartão já atualizado. `orderedIds` (opcional) = ordem manual da coluna de destino.
 */
export async function moveProject(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const scope = { _id: req.params.id, ...projectScope(req) };
    const current = await Project.findOne(scope).select("status boardStageId deliveredAt completedAt").lean();
    if (!current) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const board = await loadBoard();
    const target = board.stages.find((stage) => String(stage._id) === String(req.body?.stageId));
    if (!target) {
      res.status(400).json({ error: "Etapa não encontrada." });
      return;
    }
    const ids = orderedIds(req.body?.orderedIds);
    const index = ids.indexOf(String(current._id));
    const update = moveUpdate(current, target, board.stages);
    if (index >= 0) (update.$set as Record<string, unknown>).position = index;
    const saved = await Project.findOneAndUpdate(scope, update, { new: true, runValidators: true }).lean();
    if (!saved) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    if (ids.length) await writeOrder(req, ids);
    res.json({ data: boardCard(saved) });
  } catch (error) {
    next(error);
  }
}

/** Grava a ordem manual (posição = índice) só dos cartões que a pessoa enxerga. */
async function writeOrder(req: Request, ids: string[]) {
  const visible = await Project.find({ _id: { $in: ids }, ...projectScope(req) }).select("_id").lean();
  const allowed = new Set(visible.map((item) => String(item._id)));
  const ops = ids
    .map((id, position) => ({ id, position }))
    .filter((item) => allowed.has(item.id))
    .map((item) => ({ updateOne: { filter: { _id: new Types.ObjectId(item.id) }, update: { $set: { position: item.position } } } }));
  if (ops.length) await Project.bulkWrite(ops);
}

function boardCard(project: { _id: unknown; boardStageId?: unknown; status: string; position?: number; deliveredAt?: Date; completedAt?: Date; archivedAt?: Date }) {
  return {
    _id: String(project._id),
    boardStageId: project.boardStageId ? String(project.boardStageId) : "",
    status: project.status,
    position: project.position,
    deliveredAt: project.deliveredAt,
    completedAt: project.completedAt,
    archivedAt: project.archivedAt,
  };
}

/** POST /projects/board/order { ids } — ordem manual dos cartões de uma coluna (posição = índice). */
export async function orderCards(req: Request, res: Response, next: NextFunction) {
  try {
    const ids = orderedIds(req.body?.ids);
    if (!ids.length) {
      res.status(400).json({ error: "Informe a ordem dos cartões." });
      return;
    }
    await writeOrder(req, ids);
    res.json({ data: { ids } });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /projects/board/archive { ids, archived } — arquiva (ou desarquiva) cartões do quadro.
 * Só cartões que estão na etapa de entrega podem ser arquivados ("Arquivar mês" manda os do mês).
 */
export async function archiveCards(req: Request, res: Response, next: NextFunction) {
  try {
    const ids = orderedIds(req.body?.ids);
    if (!ids.length) {
      res.status(400).json({ error: "Informe os cartões." });
      return;
    }
    const archived = req.body?.archived !== false;
    const board = await loadBoard();
    const projects = await Project.find({ _id: { $in: ids }, ...projectScope(req) }).select("status boardStageId").lean();
    const done = board.stages.find((stage) => stage.done);
    const allowed = projects
      .filter((project) => !archived || (done && resolveStageId(project, board.stages) === String(done._id)))
      .map((project) => project._id);
    if (allowed.length) {
      await Project.updateMany({ _id: { $in: allowed } }, archived ? { $set: { archivedAt: new Date() } } : { $unset: { archivedAt: 1 } });
    }
    res.json({ data: { ids: allowed.map(String), archived } });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /projects/demands/overview — visão geral de todas as demandas (em aberto e entregues nos últimos
 * 14 dias) dos projetos, para admins e quem vê todos os projetos. Cada demanda vem com a coluna
 * (prazo, andamento, alteração, entregues), projeto, responsável, etiquetas, estrelas e rodadas.
 */
export async function demandOverview(req: Request, res: Response, next: NextFunction) {
  try {
    if (!seesAllProjects(req)) {
      res.status(403).json({ error: "Só quem vê todos os projetos acessa a visão geral." });
      return;
    }
    const since = new Date(Date.now() - 14 * 86400000);
    const projects = await Project.find({ status: { $ne: "cancelado" } }).select("name clientName status").lean();
    const projectById = new Map(projects.map((project) => [String(project._id), project]));
    const tasks = await Task.find({
      projectId: { $in: projects.map((project) => project._id) },
      isTemplate: { $ne: true },
      hiddenFromProjectBoard: { $ne: true },
      $or: [{ done: { $ne: true } }, { doneAt: { $gte: since } }],
    })
      .select("-comments -files -attachments -customFields -notes -history")
      .sort({ dueDate: 1, createdAt: 1 })
      .limit(2000)
      .lean();
    const labels = await TaskLabel.find().select("name color").lean();
    const changeLabels = new Set(labels.filter((label) => labelKey(label.name) === labelKey("Alteração")).map((label) => String(label._id)));
    const decorated = await decorateTasks(tasks);
    const { weekEnd, today } = weekWindow();
    const data = decorated.map(({ projectPhases, projectFinish: _finish, ...task }) => {
      const raw = task as unknown as Record<string, unknown>;
      const labelIds = ((raw.labelIds as unknown[]) || []).map(String);
      const rounds = Number(raw.changeRounds ?? raw.adjustmentRounds ?? 0) || 0;
      const inChange = labelIds.some((id) => changeLabels.has(id)) || raw.changeRequestOpen === true;
      const project = projectById.get(String(task.projectId));
      const phase = (projectPhases || []).find((item) => item._id === String(raw.phaseId || ""));
      return {
        _id: String(task._id),
        title: task.title,
        projectId: String(task.projectId),
        projectName: project?.name || "",
        clientName: project?.clientName || "",
        phaseName: phase?.name || "",
        ownerId: String(task.ownerId),
        ownerName: task.ownerName,
        ownerAvatar: task.ownerAvatar,
        assignees: task.assignees,
        dueDate: (raw.dueDate as string) || "",
        done: Boolean(raw.done),
        doneAt: raw.doneAt,
        labelIds,
        stars: Number(raw.difficulty ?? raw.complexity ?? raw.stars ?? 0) || 0,
        rounds,
        late: !raw.done && Boolean(raw.dueDate) && String(raw.dueDate) < today,
        column: overviewColumn({ done: Boolean(raw.done), dueDate: raw.dueDate as string, inChange }, weekEnd),
      };
    });
    res.json({ data, meta: { today, weekEnd, labels: labels.map((label) => ({ _id: String(label._id), name: label.name, color: label.color })) } });
  } catch (error) {
    next(error);
  }
}

/* ---------- Modelos de cartão ---------- */

function templateBody(body: Record<string, unknown>) {
  const phases = sanitizeTemplatePhases(body.phases);
  const recurrence: Recurrence = isRecurrence(body.recurrence) ? body.recurrence : "none";
  const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim().slice(0, 200) : templateSummary(phases, recurrence);
  return {
    phases,
    recurrence,
    summary,
    deliveryType: typeof body.deliveryType === "string" ? body.deliveryType.trim().slice(0, 80) : "",
    format: typeof body.format === "string" ? body.format.trim().slice(0, 80) : "",
  };
}

/** Outro modelo de cartão com o mesmo nome (sem acento/caixa): evita modelos repetidos poluindo a lista. */
export async function templateNameTaken(name: string, exceptId?: string) {
  const key = labelKey(name);
  const templates = await ProjectCardTemplate.find().select("name").lean();
  return templates.find((template) => String(template._id) !== exceptId && labelKey(template.name) === key) || null;
}

function nameConflict(res: Response, name: string) {
  res.status(409).json({ error: `Já existe um modelo chamado "${name}". Use outro nome ou renomeie o existente em “Gerenciar modelos”.` });
}

/** GET /project-card-templates */
export async function listCardTemplates(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: await ProjectCardTemplate.find().sort({ createdAt: 1 }).limit(100).lean() });
  } catch (error) {
    next(error);
  }
}

/** POST /project-card-templates */
export async function createCardTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.name !== "string" || !body.name.trim()) {
      res.status(400).json({ error: "Informe o nome do modelo." });
      return;
    }
    const name = body.name.trim().slice(0, 120);
    if (await templateNameTaken(name)) return nameConflict(res, name);
    const template = await ProjectCardTemplate.create({ name, ...templateBody(body), createdBy: req.user!._id });
    res.status(201).json({ data: template.toObject() });
  } catch (error) {
    next(error);
  }
}

/** PATCH /project-card-templates/:id (inclui `hidden`: ocultar/mostrar o modelo na lista de modelos). */
export async function updateCardTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Modelo não encontrado." });
      return;
    }
    const template = await ProjectCardTemplate.findById(req.params.id);
    if (!template) {
      res.status(404).json({ error: "Modelo não encontrado." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.name === "string" && body.name.trim()) {
      const name = body.name.trim().slice(0, 120);
      if (await templateNameTaken(name, String(template._id))) return nameConflict(res, name);
      template.name = name;
    }
    const values = templateBody({
      phases: body.phases ?? template.phases,
      recurrence: body.recurrence ?? template.recurrence,
      summary: body.summary ?? template.summary,
      deliveryType: body.deliveryType ?? template.deliveryType,
      format: body.format ?? template.format,
    });
    template.set(values);
    if (typeof body.hidden === "boolean") template.hidden = body.hidden;
    await template.save();
    res.json({ data: template.toObject() });
  } catch (error) {
    next(error);
  }
}

/** Etapas e demandas de um cartão existente no formato de modelo (projeto no alcance do usuário). */
async function projectShape(req: Request, id: string) {
  if (!isValidObjectId(id)) return null;
  const project = await Project.findOne({ _id: id, ...projectScope(req) });
  if (!project) return null;
  const tasks = await Task.find({ projectId: project._id }).select("title type notes dueDate phaseId steps.text createdAt").sort({ dueDate: 1, createdAt: 1 }).lean();
  return {
    project,
    shape: {
      name: project.name,
      // Projetos antigos: recorrente sem o campo = mensal (mesma regra do quadro).
      recurrence: (project.recurrence && project.recurrence !== "none" ? project.recurrence : project.kind === "recorrente" ? "mensal" : "none") as Recurrence,
      deliveryType: project.deliveryType || "",
      format: project.format || "",
      phases: projectToTemplatePhases(project.phases, tasks, project.startDate),
    },
  };
}

/** GET /projects/:id/template-shape — usar um cartão existente como modelo ao criar outro. */
export async function getTemplateShape(req: Request, res: Response, next: NextFunction) {
  try {
    const found = await projectShape(req, req.params.id);
    if (!found) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    res.json({ data: found.shape });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /project-card-templates/from-project/:id { name?, hideProject? } — salva o cartão como modelo
 * (etapas, demandas, descrição e etapas das demandas). `hideProject` tira o cartão original do quadro.
 */
export async function createTemplateFromProject(req: Request, res: Response, next: NextFunction) {
  try {
    const found = await projectShape(req, req.params.id);
    if (!found) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : found.project.name.slice(0, 120);
    if (await templateNameTaken(name)) return nameConflict(res, name);
    const template = await ProjectCardTemplate.create({ name, ...templateBody(found.shape), createdBy: req.user!._id });
    if (body.hideProject === true && !found.project.hiddenFromBoard) {
      found.project.hiddenFromBoard = true;
      await found.project.save();
    }
    res.status(201).json({ data: template.toObject(), hiddenFromBoard: found.project.hiddenFromBoard });
  } catch (error) {
    next(error);
  }
}

/** DELETE /project-card-templates/:id */
export async function deleteCardTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Modelo não encontrado." });
      return;
    }
    const removed = await ProjectCardTemplate.findOneAndDelete({ _id: req.params.id });
    if (!removed) {
      res.status(404).json({ error: "Modelo não encontrado." });
      return;
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/** POST /project-card-templates/bulk-delete { ids } — limpeza de modelos repetidos ("Gerenciar modelos"). */
export async function bulkDeleteCardTemplates(req: Request, res: Response, next: NextFunction) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id: unknown) => typeof id === "string" && isValidObjectId(id)).slice(0, 200) : [];
    if (!ids.length) {
      res.status(400).json({ error: "Escolha ao menos um modelo." });
      return;
    }
    const result = await ProjectCardTemplate.deleteMany({ _id: { $in: ids } });
    res.json({ data: { deleted: result.deletedCount } });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /projects/cards — "Criar cartão": projeto + etapas + demandas do modelo (atividades).
 * Corpo: dados do projeto (name, contactId, companyId, startDate, dueDate, ownerId, supervisorId...),
 * `recurrence`, `phases: [{ name, weight, demands: [{ title, type?, offsetDays? }] }]`,
 * `deliveryType`, `format`, `leadId?` (negociação ganha) e `saveAsTemplate?: { name }`.
 */
export async function createCard(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.name !== "string" || !body.name.trim()) {
      res.status(400).json({ error: "Informe o nome do cartão." });
      return;
    }
    const { phases, recurrence, deliveryType, format } = templateBody(body);
    // "Salvar como modelo" só quando pedido explicitamente; nome repetido não cria um segundo modelo.
    const save = body.saveAsTemplate && typeof body.saveAsTemplate === "object" ? (body.saveAsTemplate as { name?: unknown; summary?: unknown }) : null;
    const templateName = save ? (typeof save.name === "string" && save.name.trim() ? save.name.trim() : body.name.trim()).slice(0, 120) : "";
    if (save && (await templateNameTaken(templateName))) return nameConflict(res, templateName);
    const board = await loadBoard();
    // "Adicionar cartão" numa coluna: entra nessa etapa (senão, na primeira); sobe para o topo da coluna.
    const chosen = board.stages.find((stage) => String(stage._id) === String(body.stageId || "")) || board.stages[0];
    const project = new Project({ ownerId: req.user!._id, createdBy: req.user!._id, boardStageId: chosen?._id, position: -Date.now() / 1000 });
    if (chosen?.done) project.deliveredAt = new Date();

    // Negociação ganha: liga proposta/briefing e cliente (sem duplicar o projeto da negociação).
    if (typeof body.leadId === "string" && isValidObjectId(body.leadId)) {
      const lead = await Lead.findOne({ _id: body.leadId, ...leadScope(req) });
      if (!lead) {
        res.status(404).json({ error: "Negociação não encontrada." });
        return;
      }
      const existing = await Project.findOne({ leadId: lead._id, ...projectScope(req) }).select("_id name").lean();
      if (existing) {
        res.status(409).json({ error: `A negociação já tem o projeto "${existing.name}".`, projectId: String(existing._id) });
        return;
      }
      const proposal = await ToolDocument.findOne({ tool: "proposal", "data.leadId": String(lead._id) }).sort({ updatedAt: -1 }).select("_id").lean();
      project.leadId = lead._id;
      project.proposalId = proposal?._id;
      project.briefingId = await briefingForLead(lead._id, [lead.contactName, lead.company, lead.name]);
      project.value = lead.closedValue ?? lead.value ?? 0;
      if (lead.contactId) project.contactId = lead.contactId;
      if (lead.companyId) project.companyId = lead.companyId;
      project.clientName = lead.company || lead.contactName || "";
    }

    const shape = recurrenceToProject(recurrence);
    const { leadId: _lead, phases: _phases, recurrence: _recurrence, saveAsTemplate: _save, templateId: _templateId, ...rest } = body;
    await applyBody(req, project, {
      kind: shape.kind,
      durationUnit: shape.durationUnit,
      durationValue: shape.durationValue,
      ...rest,
      recurrence,
      deliveryType,
      format,
    });
    project.set(
      "phases",
      phases.map((phase) => ({ name: phase.name, weight: phase.weight, manualProgress: 0 })),
    );
    await project.save();

    const tasks = buildTemplateTasks(phases, project.phases, project.startDate);
    if (tasks.length) {
      await Task.insertMany(
        tasks.map((task) => ({
          ...task,
          phaseId: task.phaseId ? new Types.ObjectId(task.phaseId) : undefined,
          ownerId: project.ownerId,
          projectId: project._id,
          // Tipo de entrega e formato do cartão valem para as demandas criadas do modelo.
          deliveryType: project.deliveryType,
          format: project.format,
          leadId: project.leadId,
          // Demandas criadas a partir de um modelo nunca viram modelo sozinhas.
          isTemplate: false,
        })),
      );
    }

    let template = null;
    if (save) {
      template = await ProjectCardTemplate.create({
        name: templateName,
        ...templateBody({ phases, recurrence, deliveryType, format, summary: typeof save.summary === "string" ? save.summary : "" }),
        createdBy: req.user!._id,
      });
    }

    if (project.leadId) {
      await Lead.updateOne(
        { _id: project.leadId },
        { $push: { history: { at: new Date(), text: `Projeto "${project.name}" criado`, userName: req.user!.name } } },
        { timestamps: false },
      );
    }
    await notifySupervisor(req, project, undefined);
    res.status(201).json({ data: await detail(project), template: template ? template.toObject() : null });
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Company from "../models/Company";
import Contact from "../models/Contact";
import Lead from "../models/Lead";
import Project, { PROJECT_STATUSES, type IProject, type ProjectStatus } from "../models/Project";
import ProjectTemplate, { DEFAULT_PROJECT_PHASES, type IProjectTemplatePhase } from "../models/ProjectTemplate";
import Task, { type ITask } from "../models/Task";
import TaskLabel from "../models/TaskLabel";
import { sanitizeLabelIds } from "../lib/taskLabels";
import ProjectUpdate from "../models/ProjectUpdate";
import { applyDemandFields } from "../lib/taskFields";
import ToolDocument from "../models/ToolDocument";
import User from "../models/User";
import { notify } from "../lib/notifications";
import { removeEvent, syncTask } from "../lib/googleCalendar";
import { canManageMemberAccess, projectScope, projectSections, seesAllProjects } from "../lib/projectAccess";
import { ALL_SECTIONS, sanitizeMemberAccess, stripHiddenBody, stripProject } from "../lib/projectMemberAccess";
import { DURATION_UNITS, PROJECT_KINDS, sanitizeDuration, type DurationUnit, type ProjectKind } from "../lib/projectDuration";
import { decorateTasks, memberOrStepFilter, normalizeAssignees, notifyNewMembers } from "../lib/taskAccess";
import { saveTaskAtomic } from "../lib/taskAtomic";
import { applyDemandTransitions } from "../lib/demandHistory";
import { FINISH_STAY, finishDestination } from "../lib/demandFlow";
import { safeCover } from "../lib/projectCover";
import { withDemandLinks } from "../lib/taskFields";
import { clampPercent, countTasks, progressFromCounts, type TaskCounts } from "../lib/projectProgress";
import { isRecurrence, sanitizeComplexity } from "../lib/projectBoard";
import { currentOrgId } from "../lib/tenant";
import { TOOL_MODULES } from "../types";
import { applyCompletionSpace, onDemandCompleted } from "../lib/demandCompletion";
import { sanitizeFinishNotice } from "../lib/finishNotice";
import { demandSnapshot, emitDemandChanges } from "../lib/alerts/events";
import { orgPeopleFilter } from "../lib/orgPeople";

/** Equipe do projeto: só usuários ativos da empresa (até 30), sem repetir. */
async function validMembers(value: unknown): Promise<Types.ObjectId[]> {
  if (!Array.isArray(value)) return [];
  const ids = [...new Set(value.filter((id) => typeof id === "string" && OBJECT_ID.test(id)).map(String))].slice(0, 30);
  if (!ids.length) return [];
  const orgId = currentOrgId();
  const users = await User.find({
    _id: { $in: ids },
    isActive: { $ne: false },
    ...(orgId ? await orgPeopleFilter(orgId) : {}),
  })
    .select("_id")
    .lean();
  const valid = new Set(users.map((user) => String(user._id)));
  return ids.filter((id) => valid.has(id)).map((id) => new Types.ObjectId(id));
}

const OBJECT_ID = /^[a-f0-9]{24}$/;

function idOrUndefined(value: unknown) {
  return typeof value === "string" && OBJECT_ID.test(value) ? new Types.ObjectId(value) : undefined;
}

function dateOnly(value: unknown) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}

function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function notFound(res: Response) {
  res.status(404).json({ error: "Projeto não encontrado." });
}

/** Documentos das ferramentas que podem ser ligados a projetos e demandas. */
export const LINKABLE_TOOLS = ["proposal", "briefing", "script"] as const;
export type LinkableTool = (typeof LINKABLE_TOOLS)[number];

export function isLinkableTool(value: unknown): value is LinkableTool {
  return typeof value === "string" && (LINKABLE_TOOLS as readonly string[]).includes(value);
}

/** Documentos que o usuário pode ligar: todos (nível "todos" do módulo da ferramenta ou quem vê todos os projetos) ou só os dele. */
export function linkableDocScope(req: Request, tool: LinkableTool): Record<string, unknown> {
  const level = req.access?.levels[TOOL_MODULES[tool]] || "none";
  if (level === "all" || seesAllProjects(req)) return {};
  const mine = { ownerId: req.user!._id };
  // Roteiros compartilhados com a pessoa também podem ser ligados.
  return tool === "script" ? { $or: [mine, { "sharedWith.userId": req.user!._id }] } : mine;
}

function validationError(message: string) {
  const error = new Error(message);
  error.name = "ValidationError";
  return error;
}

/**
 * Documento a ligar (proposta, briefing ou roteiro): vazio desliga; o mesmo de antes continua;
 * um novo precisa ser da ferramenta certa e estar no alcance do usuário.
 */
export async function resolveLinkedDoc(req: Request, tool: LinkableTool, value: unknown, current?: Types.ObjectId) {
  const id = idOrUndefined(value);
  if (!id) return undefined;
  if (current && String(current) === String(id)) return current;
  const doc = await ToolDocument.findOne({ _id: id, tool, ...linkableDocScope(req, tool) }).select("_id").lean();
  if (!doc) throw validationError("Documento não encontrado ou sem acesso.");
  return doc._id;
}

/** Etapas padrão da empresa (ou as do sistema, se ninguém editou). */
async function templatePhases(): Promise<IProjectTemplatePhase[]> {
  const template = await ProjectTemplate.findOne().lean();
  return template?.phases?.length ? template.phases.map((phase) => ({ name: phase.name, weight: phase.weight })) : DEFAULT_PROJECT_PHASES;
}

function sanitizePhases(value: unknown, current?: IProject["phases"]) {
  if (!Array.isArray(value)) return null;
  const known = new Set((current || []).map((phase) => String(phase._id)));
  return value
    .filter((item) => item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" && (item as { name: string }).name.trim())
    .slice(0, 30)
    .map((item) => {
      const phase = item as Record<string, unknown>;
      const id = typeof phase._id === "string" && known.has(phase._id) ? phase._id : undefined;
      return {
        ...(id ? { _id: new Types.ObjectId(id) } : {}),
        name: String(phase.name).trim().slice(0, 80),
        weight: Math.min(1000, Math.max(0, Number(phase.weight) || 0)),
        manualProgress: Math.round(clampPercent(phase.manualProgress)),
      };
    });
}

/** Nome do cliente a partir do contato/empresa escolhidos. */
async function clientNameFor(contactId?: Types.ObjectId, companyId?: Types.ObjectId) {
  const [contact, company] = await Promise.all([
    contactId ? Contact.findById(contactId).select("name").lean() : null,
    companyId ? Company.findById(companyId).select("name").lean() : null,
  ]);
  return company?.name || contact?.name || "";
}

/** Aplica o corpo da requisição (criação e edição). */
export async function applyBody(req: Request, project: IProject, input: Record<string, unknown>) {
  // Equipe com acesso limitado não altera o que não enxerga (ex.: valor do projeto).
  const body = project.isNew ? input : stripHiddenBody(input, projectSections(req, project));
  if (typeof body.name === "string" && body.name.trim()) project.name = body.name.trim();
  if (typeof body.notes === "string") project.notes = body.notes;
  if (typeof body.status === "string" && PROJECT_STATUSES.includes(body.status as ProjectStatus)) project.status = body.status as ProjectStatus;
  if (body.startDate !== undefined) project.startDate = dateOnly(body.startDate);
  if (body.dueDate !== undefined) project.dueDate = dateOnly(body.dueDate);
  if (typeof body.kind === "string" && PROJECT_KINDS.includes(body.kind as ProjectKind)) project.kind = body.kind as ProjectKind;
  if (typeof body.durationUnit === "string" && DURATION_UNITS.includes(body.durationUnit as DurationUnit)) project.durationUnit = body.durationUnit as DurationUnit;
  if (body.durationValue !== undefined) project.durationValue = sanitizeDuration(body.durationValue, project.durationUnit);
  // Recorrência do cartão (quadro): "none" = projeto único; as demais, recorrente.
  if (isRecurrence(body.recurrence)) {
    project.recurrence = body.recurrence;
    project.kind = body.recurrence === "none" ? "unico" : "recorrente";
  }
  if (typeof body.autoRenew === "boolean") project.autoRenew = body.autoRenew;
  if (typeof body.deliveryType === "string") project.deliveryType = body.deliveryType.trim().slice(0, 80);
  if (typeof body.format === "string") project.format = body.format.trim().slice(0, 80);
  if (body.value !== undefined) project.value = Math.max(0, Math.round((Number(body.value) || 0) * 100) / 100);
  if (body.supervisorId !== undefined) project.supervisorId = idOrUndefined(body.supervisorId);
  if (Array.isArray(body.memberIds)) project.set("memberIds", await validMembers(body.memberIds));
  // O que cada pessoa da equipe vê: só responsável, supervisão e admins definem; quem sai da equipe sai da lista.
  if (Array.isArray(body.memberAccess) && canManageMemberAccess(req, project)) {
    project.set("memberAccess", sanitizeMemberAccess(body.memberAccess, project));
  } else if (project.isModified("memberIds") && project.memberAccess?.length) {
    const current = project.memberAccess.map((entry) => ({ userId: String(entry.userId), sections: [...(entry.sections || [])] }));
    project.set("memberAccess", sanitizeMemberAccess(current, project));
  }
  // Trocar o responsável: quem vê só os próprios projetos não passa o projeto para outra pessoa.
  if (body.ownerId !== undefined && seesAllProjects(req)) {
    const ownerId = idOrUndefined(body.ownerId);
    if (ownerId) project.ownerId = ownerId;
  }
  if (body.leadId !== undefined) project.leadId = idOrUndefined(body.leadId);
  if (body.proposalId !== undefined) project.proposalId = await resolveLinkedDoc(req, "proposal", body.proposalId, project.proposalId);
  if (body.briefingId !== undefined) project.briefingId = await resolveLinkedDoc(req, "briefing", body.briefingId, project.briefingId);
  if (body.scriptId !== undefined) project.scriptId = await resolveLinkedDoc(req, "script", body.scriptId, project.scriptId);
  if (typeof body.hiddenFromBoard === "boolean") project.hiddenFromBoard = body.hiddenFromBoard;
  if (body.complexity !== undefined) project.complexity = sanitizeComplexity(body.complexity);
  let clientChanged = false;
  for (const key of ["contactId", "companyId"] as const) {
    if (body[key] !== undefined) {
      project[key] = idOrUndefined(body[key]);
      clientChanged = true;
    }
  }
  if (typeof body.clientName === "string") project.clientName = body.clientName.trim();
  else if (clientChanged) project.clientName = await clientNameFor(project.contactId, project.companyId);
  const phases = sanitizePhases(body.phases, project.phases);
  if (phases) project.set("phases", phases);
  // Quem avisar ao concluir: null volta ao aviso padrão.
  if (body.finishNotice !== undefined) project.set("finishNotice", sanitizeFinishNotice(body.finishNotice) || undefined);
  if (body.cover !== undefined) project.cover = safeCover(body.cover);
  // Destino ao finalizar: "stay" ou uma etapa do quadro (etapa apagada volta a perguntar).
  if (body.finishPhaseId !== undefined || phases) {
    project.finishPhaseId = finishDestination([...project.phases], body.finishPhaseId !== undefined ? body.finishPhaseId : project.finishPhaseId);
  }
}

/** Contagem de tarefas por projeto e etapa, num único aggregate. */
async function taskCounts(projectIds: Types.ObjectId[]) {
  const rows = await Task.aggregate<{ _id: { projectId: Types.ObjectId; phaseId?: Types.ObjectId }; total: number; done: number; progress: number }>([
    // Atividades marcadas para não aparecer no CRM de projetos não contam no progresso.
    { $match: { projectId: { $in: projectIds }, hiddenFromProjectBoard: { $ne: true } } },
    {
      $group: {
        _id: { projectId: "$projectId", phaseId: "$phaseId" },
        total: { $sum: 1 },
        done: { $sum: { $cond: ["$done", 1, 0] } },
        // Demanda concluída vale 1; em aberto vale a fração de etapas marcadas.
        progress: {
          $sum: {
            $cond: [
              "$done",
              1,
              {
                $let: {
                  vars: { steps: { $ifNull: ["$steps", []] } },
                  in: {
                    $cond: [
                      { $gt: [{ $size: "$$steps" }, 0] },
                      { $divide: [{ $size: { $filter: { input: "$$steps", as: "step", cond: { $eq: ["$$step.done", true] } } } }, { $size: "$$steps" }] },
                      0,
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    },
  ]);
  const byProject = new Map<string, TaskCounts>();
  for (const row of rows) {
    const key = String(row._id.projectId);
    const counts = byProject.get(key) || new Map();
    counts.set(row._id.phaseId ? String(row._id.phaseId) : "", { total: row.total, done: row.done, progress: row.progress });
    byProject.set(key, counts);
  }
  return byProject;
}

interface LeanProject {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  supervisorId?: Types.ObjectId;
  memberIds?: Types.ObjectId[];
  status: ProjectStatus;
  dueDate: string;
  phases: { _id: Types.ObjectId; weight: number; manualProgress: number }[];
  [key: string]: unknown;
}

/** Nomes do responsável/supervisor, progresso e atraso, como o frontend espera. */
async function decorate(projects: LeanProject[], counts?: Map<string, TaskCounts>) {
  const userIds = [...new Set(projects.flatMap((project) => [project.ownerId, project.supervisorId, ...(project.memberIds || [])]).filter(Boolean).map(String))];
  const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select("name avatarUrl").lean() : [];
  const byId = new Map(users.map((user) => [String(user._id), user]));
  const taskMap = counts || (await taskCounts(projects.map((project) => project._id)));
  const now = today();
  return projects.map((project) => {
    const owner = byId.get(String(project.ownerId));
    const supervisor = project.supervisorId ? byId.get(String(project.supervisorId)) : undefined;
    const progress = progressFromCounts(project.phases || [], taskMap.get(String(project._id)) || new Map(), {
      completed: project.status === "concluido",
    });
    const active = project.status !== "concluido" && project.status !== "cancelado";
    return {
      ...project,
      ownerName: owner?.name || "",
      ownerAvatar: owner?.avatarUrl || "",
      supervisorName: supervisor?.name || "",
      supervisorAvatar: supervisor?.avatarUrl || "",
      memberIds: (project.memberIds || []).map(String),
      members: (project.memberIds || []).map((id) => {
        const member = byId.get(String(id));
        return { _id: String(id), name: member?.name || "", avatar: member?.avatarUrl || "" };
      }),
      progress,
      late: Boolean(active && project.dueDate && project.dueDate < now),
    };
  });
}

/** GET /projects?status=active|<status>&ownerId=&q= */
export async function listProjects(req: Request, res: Response, next: NextFunction) {
  try {
    const filter: Record<string, unknown> = { ...projectScope(req) };
    const status = typeof req.query.status === "string" ? req.query.status : "";
    if (status === "active") filter.status = { $in: ["planejamento", "em_andamento", "pausado"] };
    else if (PROJECT_STATUSES.includes(status as ProjectStatus)) filter.status = status;
    if (typeof req.query.ownerId === "string" && isValidObjectId(req.query.ownerId) && seesAllProjects(req)) {
      filter.$and = [{ $or: [{ ownerId: req.query.ownerId }, { supervisorId: req.query.ownerId }, { memberIds: req.query.ownerId }] }];
    }
    if (typeof req.query.leadId === "string" && isValidObjectId(req.query.leadId)) filter.leadId = req.query.leadId;
    const docs = (await Project.find(filter).sort({ dueDate: 1, createdAt: -1 }).limit(1000).lean()) as unknown as LeanProject[];
    // Equipe com acesso limitado: sem o valor/informações que não enxerga.
    const data = (await decorate(docs)).map((item) => {
      const { memberAccess: _access, ...rest } = stripProject(item as Record<string, unknown>, projectSections(req, item), req.user!._id);
      return rest;
    });
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

async function findProject(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  return Project.findOne({ _id: req.params.id, ...projectScope(req) });
}

/** Demandas com nomes/fotos do responsável e dos membros (sem o texto dos comentários). */
async function withTaskNames<T extends { ownerId?: unknown; assigneeIds?: unknown[]; comments?: unknown[] }>(tasks: T[]) {
  const data = await decorateTasks(tasks);
  return data.map(({ comments: _comments, projectPhases: _phases, projectFinish: _finish, ...rest }) => withDemandLinks(rest as typeof rest & { customFields?: { label: string; value: string }[] }));
}

/** Projeto completo: progresso, demandas e títulos dos documentos ligados. */
export async function detail(project: IProject, req?: Request) {
  // Sem as atividades marcadas "não mostrar no CRM de projetos" (colunas e progresso).
  const tasks = await Task.find({ projectId: project._id, hiddenFromProjectBoard: { $ne: true } }).sort({ done: 1, dueDate: 1, createdAt: 1 }).lean();
  const counts = new Map([[String(project._id), countTasks(tasks)]]);
  const [decorated] = await decorate([project.toObject() as unknown as LeanProject], counts);
  const scriptIds = [...new Set([project.scriptId, ...tasks.map((task) => task.scriptId)].filter(Boolean).map(String))];
  const [proposal, briefing, scripts, lead] = await Promise.all([
    project.proposalId ? ToolDocument.findOne({ _id: project.proposalId, tool: "proposal" }).select("title updatedAt").lean() : null,
    project.briefingId ? ToolDocument.findOne({ _id: project.briefingId, tool: "briefing" }).select("title updatedAt").lean() : null,
    scriptIds.length ? ToolDocument.find({ _id: { $in: scriptIds }, tool: "script" }).select("title updatedAt").lean() : [],
    project.leadId ? Lead.findById(project.leadId).select("name status").lean() : null,
  ]);
  const linked = (doc?: { _id: unknown; title: string; updatedAt: Date } | null) => (doc ? { _id: String(doc._id), title: doc.title, updatedAt: doc.updatedAt } : null);
  const scriptById = new Map(scripts.map((doc) => [String(doc._id), linked(doc)]));
  const named = await withTaskNames(tasks);
  const full = {
    ...decorated,
    tasks: named.map((task) => ({ ...task, script: task.scriptId ? scriptById.get(String(task.scriptId)) || null : null })),
    proposal: linked(proposal),
    briefing: linked(briefing),
    script: project.scriptId ? scriptById.get(String(project.scriptId)) || null : null,
    lead: lead ? { _id: String(lead._id), name: lead.name, status: lead.status } : null,
  };
  if (!req) return { ...full, access: { sections: ALL_SECTIONS, canManage: true } };
  // O que quem está logado vê (Equipe → "O que vê") e se pode mudar o acesso dos outros.
  const sections = projectSections(req, project);
  const canManage = canManageMemberAccess(req, project);
  const visible = stripProject(full as unknown as Record<string, unknown>, sections, req.user!._id) as typeof full;
  if (!canManage) delete (visible as Record<string, unknown>).memberAccess;
  return { ...visible, access: { sections, canManage } };
}

export async function getProject(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    res.json({ data: await detail(project, req) });
  } catch (error) {
    next(error);
  }
}

export async function createProject(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.name !== "string" || !body.name.trim()) {
      res.status(400).json({ error: "Informe o nome do projeto." });
      return;
    }
    const project = new Project({ ownerId: req.user!._id, createdBy: req.user!._id });
    await applyBody(req, project, body);
    if (!Array.isArray(body.phases)) project.set("phases", (await templatePhases()).map((phase) => ({ ...phase, manualProgress: 0 })));
    await project.save();
    await notifySupervisor(req, project, undefined);
    res.status(201).json({ data: await detail(project, req) });
  } catch (error) {
    next(error);
  }
}

export async function notifySupervisor(req: Request, project: IProject, previous: string | undefined) {
  const supervisor = project.supervisorId ? String(project.supervisorId) : "";
  if (!supervisor || supervisor === previous || supervisor === String(req.user!._id)) return;
  await notify([supervisor], {
    type: "project_supervisor",
    title: `Você supervisiona o projeto "${project.name}"`,
    body: `Definido por ${req.user!.name}.`,
    link: `/projetos/${project._id}`,
  });
}

export async function updateProject(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const previousSupervisor = project.supervisorId ? String(project.supervisorId) : undefined;
    const previousOwner = String(project.ownerId);
    const previousPhases = new Set(project.phases.map((phase) => String(phase._id)));
    const previousMembers = new Set((project.memberIds || []).map(String));
    await applyBody(req, project, (req.body || {}) as Record<string, unknown>);
    await project.save();
    const addedMembers = (project.memberIds || []).map(String).filter((id) => !previousMembers.has(id) && id !== String(req.user!._id));
    if (addedMembers.length) {
      await notify(addedMembers, {
        type: "project_member",
        title: `Você entrou na equipe do projeto "${project.name}"`,
        body: `Adicionado por ${req.user!.name}.`,
        link: `/projetos/${project._id}`,
      });
    }
    // Etapa removida: as demandas dela ficam sem etapa (não se perdem).
    const kept = new Set(project.phases.map((phase) => String(phase._id)));
    const removed = [...previousPhases].filter((id) => !kept.has(id));
    if (removed.length) await Task.updateMany({ projectId: project._id, phaseId: { $in: removed } }, { $unset: { phaseId: 1 } });
    await notifySupervisor(req, project, previousSupervisor);
    if (String(project.ownerId) !== previousOwner && String(project.ownerId) !== String(req.user!._id)) {
      await notify([project.ownerId], {
        type: "project_assigned",
        title: `Você é o responsável pelo projeto "${project.name}"`,
        body: `Passado por ${req.user!.name}.`,
        link: `/projetos/${project._id}`,
      });
    }
    res.json({ data: await detail(project, req) });
  } catch (error) {
    next(error);
  }
}

/** Excluir o projeto não apaga as demandas: elas continuam nas Atividades, sem projeto. */
export async function deleteProject(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res);
    const project = await Project.findOneAndDelete({ _id: req.params.id, ...projectScope(req) });
    if (!project) return notFound(res);
    await Task.updateMany({ projectId: project._id }, { $unset: { projectId: 1, phaseId: 1 } });
    await ProjectUpdate.deleteMany({ projectId: project._id });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Briefing ligado à negociação: o que tem `data.leadId`, senão o do mesmo cliente. */
export async function briefingForLead(leadId: Types.ObjectId, names: string[]) {
  const byLead = await ToolDocument.findOne({ tool: "briefing", "data.leadId": String(leadId) }).sort({ updatedAt: -1 }).select("_id").lean();
  if (byLead) return byLead._id;
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (!clean.length) return undefined;
  const byClient = await ToolDocument.findOne({
    tool: "briefing",
    "data.client.clientName": { $in: clean.map((name) => new RegExp(`^${escapeRegex(name)}$`, "i")) },
  })
    .sort({ updatedAt: -1 })
    .select("_id")
    .lean();
  return byClient?._id;
}

/** Negociação que o usuário pode abrir (pelo nível no CRM; quem vê todos os projetos também). */
export function leadScope(req: Request): Record<string, unknown> {
  const level = req.access?.levels.crm;
  if (level === "all" || seesAllProjects(req)) return {};
  return { ownerId: req.user!._id };
}

/** POST /projects/from-lead/:leadId — cria o projeto da negociação (ou devolve o que já existe). */
export async function createFromLead(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.leadId)) {
      res.status(404).json({ error: "Negociação não encontrada." });
      return;
    }
    const lead = await Lead.findOne({ _id: req.params.leadId, ...leadScope(req) });
    if (!lead) {
      res.status(404).json({ error: "Negociação não encontrada." });
      return;
    }
    const existing = await Project.findOne({ leadId: lead._id, ...projectScope(req) });
    if (existing) {
      res.json({ data: await detail(existing, req), existing: true });
      return;
    }
    const proposal = await ToolDocument.findOne({ tool: "proposal", "data.leadId": String(lead._id) }).sort({ updatedAt: -1 }).select("_id").lean();
    const briefingId = await briefingForLead(lead._id, [lead.contactName, lead.company, lead.name]);
    const project = new Project({
      ownerId: req.user!._id,
      createdBy: req.user!._id,
      name: lead.name,
      contactId: lead.contactId,
      companyId: lead.companyId,
      clientName: lead.company || lead.contactName || "",
      leadId: lead._id,
      proposalId: proposal?._id,
      briefingId,
      value: lead.closedValue ?? lead.value ?? 0,
      status: "planejamento",
      startDate: today(),
      dueDate: lead.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(lead.eventDate) ? lead.eventDate : "",
      phases: (await templatePhases()).map((phase) => ({ ...phase, manualProgress: 0 })),
    });
    // Ajustes enviados junto (ex.: responsável, supervisor, prazo).
    await applyBody(req, project, (req.body || {}) as Record<string, unknown>);
    await project.save();
    await Lead.updateOne(
      { _id: lead._id },
      { $push: { history: { at: new Date(), text: `Projeto "${project.name}" criado`, userName: req.user!.name } } },
      { timestamps: false },
    );
    await notifySupervisor(req, project, undefined);
    res.status(201).json({ data: await detail(project, req), existing: false });
  } catch (error) {
    next(error);
  }
}

/** Demanda do projeto: título, responsável, prazo, etapa, conclusão, roteiro e "modelo". */
async function applyTaskBody(req: Request, task: ITask, project: IProject, body: Record<string, unknown>) {
  if (typeof body.title === "string" && body.title.trim()) task.title = body.title.trim();
  if (typeof body.notes === "string") task.notes = body.notes;
  if (typeof body.type === "string") task.type = body.type.trim();
  if (body.dueDate !== undefined) task.dueDate = dateOnly(body.dueDate);
  if (typeof body.time === "string") task.time = /^\d{2}:\d{2}$/.test(body.time) ? body.time : "";
  if (typeof body.done === "boolean") task.done = body.done;
  if (body.phaseId !== undefined) {
    const phaseId = typeof body.phaseId === "string" ? body.phaseId : "";
    task.phaseId = project.phases.some((phase) => String(phase._id) === phaseId) ? new Types.ObjectId(phaseId) : undefined;
  }
  const ownerId = idOrUndefined(body.ownerId);
  if (ownerId) task.ownerId = ownerId;
  if (body.assigneeIds !== undefined) task.assigneeIds = normalizeAssignees(body.assigneeIds, task.ownerId);
  else if (ownerId) task.assigneeIds = task.assigneeIds.filter((id) => String(id) !== String(task.ownerId));
  if (body.scriptId !== undefined) task.scriptId = await resolveLinkedDoc(req, "script", body.scriptId, task.scriptId);
  if (typeof body.isTemplate === "boolean") task.isTemplate = body.isTemplate;
  if (body.labelIds !== undefined) {
    const known = Array.isArray(body.labelIds) && body.labelIds.length ? (await TaskLabel.find().select("_id").lean()).map((label) => String(label._id)) : [];
    task.set("labelIds", sanitizeLabelIds(body.labelIds, known).map((id) => new Types.ObjectId(id)));
  }
  applyDemandFields(task, body);
  await applyCompletionSpace(req, task, body.completionSpace);
}

/** Demanda que o usuário enxerga (num projeto do alcance dele) para servir de modelo. */
async function findSourceTask(req: Request, taskId: unknown) {
  if (typeof taskId !== "string" || !isValidObjectId(taskId)) return null;
  const source = await Task.findOne({ _id: taskId, projectId: { $exists: true } }).lean();
  if (!source?.projectId) return null;
  const visible = await Project.exists({ _id: source.projectId, ...projectScope(req) });
  return visible ? source : null;
}

/**
 * Campos copiados de uma demanda-modelo: descrição, tipo, cartão (tipo de entrega, formato,
 * links, campos adicionados, anexos) e etapas (sem o "feito"). Responsáveis só se pedido.
 */
export function copyFromTemplateTask(
  source: Pick<ITask, "notes" | "type" | "deliveryType" | "format" | "materialsUrl" | "referenceUrl" | "customFields" | "attachments" | "useStandardCard" | "ownerId" | "assigneeIds"> & {
    steps?: { text: string }[];
  },
  withPeople: boolean,
) {
  return {
    notes: source.notes || "",
    type: source.type || "",
    deliveryType: source.deliveryType || "",
    format: source.format || "",
    materialsUrl: source.materialsUrl || "",
    referenceUrl: source.referenceUrl || "",
    customFields: (source.customFields || []).map((field) => ({ label: field.label, value: field.value })),
    attachments: (source.attachments || []).map((file) => ({ name: file.name, url: file.url })),
    useStandardCard: source.useStandardCard !== false,
    steps: (source.steps || []).map((step) => ({ text: step.text, done: false })),
    ...(withPeople ? { ownerId: String(source.ownerId), assigneeIds: (source.assigneeIds || []).map(String) } : {}),
  };
}

/** GET /projects/demand-templates — demandas salvas como modelo (em projetos que o usuário vê). */
export async function listDemandTemplates(req: Request, res: Response, next: NextFunction) {
  try {
    const projects = await Project.find(projectScope(req)).select("_id name").limit(2000).lean();
    const names = new Map(projects.map((project) => [String(project._id), project.name]));
    const tasks = await Task.find({ isTemplate: true, projectId: { $in: projects.map((project) => project._id) } })
      .select("title projectId type deliveryType format steps createdAt")
      .sort({ title: 1 })
      .limit(300)
      .lean();
    res.json({
      data: tasks.map((task) => ({
        _id: String(task._id),
        title: task.title,
        projectId: String(task.projectId),
        projectName: names.get(String(task.projectId)) || "",
        deliveryType: task.deliveryType || "",
        format: task.format || "",
        stepsCount: (task.steps || []).length,
        createdAt: task.createdAt,
      })),
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /projects/demand-templates/unmark { ids } — tira demandas da lista de modelos
 * (a demanda continua no projeto; só deixa de aparecer em "Usar modelo").
 */
export async function unmarkDemandTemplates(req: Request, res: Response, next: NextFunction) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id: unknown) => typeof id === "string" && isValidObjectId(id)).slice(0, 500) : [];
    if (!ids.length) {
      res.status(400).json({ error: "Escolha ao menos um modelo." });
      return;
    }
    const projects = await Project.find(projectScope(req)).select("_id").limit(2000).lean();
    const result = await Task.updateMany(
      { _id: { $in: ids }, isTemplate: true, projectId: { $in: projects.map((project) => project._id) } },
      { $set: { isTemplate: false } },
      { timestamps: false },
    );
    res.json({ data: { updated: result.modifiedCount } });
  } catch (error) {
    next(error);
  }
}

async function notifyAssignee(req: Request, task: ITask, project: IProject) {
  if (String(task.ownerId) === String(req.user!._id)) return;
  await notify([task.ownerId], {
    type: "project_task",
    title: `Nova demanda: ${task.title}`,
    body: `Projeto "${project.name}" · por ${req.user!.name}.`,
    link: `/projetos/${project._id}`,
  });
}

/** POST /projects/:id/tasks */
export async function createProjectTask(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.title !== "string" || !body.title.trim()) {
      res.status(400).json({ error: "Informe a demanda." });
      return;
    }
    const task = new Task({ ownerId: req.user!._id, projectId: project._id, leadId: project.leadId });
    // Criar uma demanda nunca cria um modelo: "Salvar como modelo" é sempre uma ação explícita depois (PATCH).
    delete body.isTemplate;
    // "Usar modelo": parte de uma demanda existente; o corpo (título, etapa, prazo...) tem a palavra final.
    if (body.fromTaskId !== undefined) {
      const source = await findSourceTask(req, body.fromTaskId);
      if (!source) {
        res.status(404).json({ error: "Demanda modelo não encontrada." });
        return;
      }
      const copied = copyFromTemplateTask(source, body.copyPeople === true);
      await applyTaskBody(req, task, project, { ...copied, ...body });
    } else {
      await applyTaskBody(req, task, project, body);
    }
    task.isTemplate = false;
    await task.save();
    await syncTask(task);
    await notifyAssignee(req, task, project);
    await notifyNewMembers(req, task, [task.ownerId]);
    await emitDemandChanges(req, null, task);
    const [data] = await withTaskNames([task.toObject()]);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/** PATCH /projects/:id/tasks/:taskId — concluir, mudar etapa, prazo ou responsável. */
export async function updateProjectTask(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project || !isValidObjectId(req.params.taskId)) return notFound(res);
    // Equipe com "só as suas demandas" não altera as dos outros.
    const own = projectSections(req, project).includes("demandas") ? {} : memberOrStepFilter(req.user!._id);
    const task = await Task.findOne({ _id: req.params.taskId, projectId: project._id, ...own });
    if (!task) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    const previousOwner = String(task.ownerId);
    const previousMembers = [task.ownerId, ...task.assigneeIds].map(String);
    const wasDone = task.done;
    const alertBefore = demandSnapshot(task);
    const previousPhase = task.phaseId;
    await applyTaskBody(req, task, project, (req.body || {}) as Record<string, unknown>);
    // Etapa final conclui (e grava a data), sair dela reabre; registro de atividades da demanda.
    const phases = project.phases.map((phase) => ({ _id: phase._id, name: phase.name }));
    // Concluir/reabrir pela caixinha leva o cartão para a etapa final (e volta), como nas Atividades.
    applyDemandTransitions(task, phases, { done: wasDone, phaseId: previousPhase }, req.user, new Date(), {
      syncPhase: true,
      finish: req.body?.stay === true ? FINISH_STAY : project.finishPhaseId,
      explicitDone: typeof req.body?.done === "boolean",
    });
    const reassigned = String(task.ownerId) !== previousOwner;
    // O evento do Google Agenda é do responsável: troca de dono remove do antigo e cria no novo.
    if (reassigned && task.googleEventId) {
      await removeEvent(previousOwner, task.googleEventId);
      task.googleEventId = "";
    }
    // Gravação atômica ($set só dos campos alterados): etiquetas/etapas salvas ao mesmo tempo por
    // outra pessoa não geram mais "No matching document found for id ... version N".
    const saved = await saveTaskAtomic(task);
    await syncTask(saved);
    if (reassigned) await notifyAssignee(req, saved, project);
    await notifyNewMembers(req, saved, [...previousMembers, saved.ownerId]);
    if (!wasDone && saved.done) await onDemandCompleted(req, saved);
    await emitDemandChanges(req, alertBefore, saved);
    const [data] = await withTaskNames([saved.toObject()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function deleteProjectTask(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project || !isValidObjectId(req.params.taskId)) return notFound(res);
    const own = projectSections(req, project).includes("demandas") ? {} : memberOrStepFilter(req.user!._id);
    const task = await Task.findOneAndDelete({ _id: req.params.taskId, projectId: project._id, ...own });
    if (!task) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    if (task.googleEventId) await removeEvent(String(task.ownerId), task.googleEventId);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/** GET /projects/template */
export async function getProjectTemplate(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: { phases: await templatePhases() } });
  } catch (error) {
    next(error);
  }
}

/** PUT /projects/template — etapas padrão dos próximos projetos. */
export async function saveProjectTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    const phases = (sanitizePhases(req.body?.phases) || []).map((phase) => ({ name: phase.name, weight: phase.weight }));
    const template = (await ProjectTemplate.findOne()) || new ProjectTemplate();
    template.set("phases", phases);
    await template.save();
    res.json({ data: { phases: phases.length ? phases : DEFAULT_PROJECT_PHASES } });
  } catch (error) {
    next(error);
  }
}

/** GET /projects/documents/:tool — propostas, briefings e roteiros para ligar ao projeto/demanda (só título). */
export async function listLinkableDocuments(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = req.params.tool;
    if (!isLinkableTool(tool)) {
      res.status(404).json({ error: "Ferramenta não encontrada." });
      return;
    }
    const docs = await ToolDocument.find({ tool, isTemplate: { $ne: true }, ...linkableDocScope(req, tool) }).select("title updatedAt data.leadId data.client.clientName").sort({ updatedAt: -1 }).limit(300).lean();
    res.json({
      data: docs.map((doc) => {
        const data = (doc.data || {}) as { leadId?: string; client?: { clientName?: string } };
        return { _id: String(doc._id), title: doc.title, updatedAt: doc.updatedAt, leadId: data.leadId || "", clientName: data.client?.clientName || "" };
      }),
    });
  } catch (error) {
    next(error);
  }
}

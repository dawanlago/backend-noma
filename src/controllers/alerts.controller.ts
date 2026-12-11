import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, type Types } from "mongoose";
import AlertRule from "../models/AlertRule";
import Funnel from "../models/Funnel";
import NoteSpace from "../models/NoteSpace";
import Project from "../models/Project";
import SpaceAlertPref from "../models/SpaceAlertPref";
import Task from "../models/Task";
import { mergePrefs } from "../lib/alerts/prefs";
import { ruleSentence, sanitizeRule, type SanitizedRule } from "../lib/alerts/rules";
import { emailConfigured } from "../lib/email";
import { projectScope } from "../lib/projectAccess";
import { zapiReady } from "../lib/zapi";

/*
 * Aba "Avisos" do espaço: preferências da pessoa no espaço e os avisos personalizados dela.
 * Só quem participa do espaço (ou admin) mexe; cada pessoa só vê e altera o que é dela.
 */

const isOrgAdmin = (req: Request) => req.access?.role === "admin";

async function accessibleSpace(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  const filter: Record<string, unknown> = { _id: req.params.id };
  if (!isOrgAdmin(req)) filter.memberIds = req.user!._id;
  return NoteSpace.findOne(filter).select("name").lean();
}

const notFound = (res: Response) => res.status(404).json({ error: "Espaço não encontrado." });

async function currentPrefs(userId: Types.ObjectId, spaceId: Types.ObjectId) {
  const doc = await SpaceAlertPref.findOne({ userId, spaceId }).lean();
  const phone = doc?.phone || (await SpaceAlertPref.findOne({ userId, phone: { $ne: "" } }).select("phone").lean())?.phone || "";
  const prefs = mergePrefs(doc ? { enabled: doc.enabled, channels: doc.channels, frequency: doc.frequency, events: doc.events, phone } : { phone }, {});
  return prefs;
}

/** Nomes usados na frase da regra (projeto, demanda, funil, espaço). */
async function sentenceNames(rule: Pick<SanitizedRule, "projectId" | "taskId" | "funnelId">, spaceName: string) {
  const [project, task, funnel] = await Promise.all([
    rule.projectId ? Project.findById(rule.projectId).select("name").lean() : null,
    rule.taskId ? Task.findById(rule.taskId).select("title").lean() : null,
    rule.funnelId ? Funnel.findById(rule.funnelId).select("name").lean() : null,
  ]);
  return { projectName: project?.name, taskName: task?.title, funnelName: funnel?.name, spaceName };
}

/** GET /note-spaces/:id/alerts — { prefs, rules, channels: { email, whatsapp } } */
export async function getSpaceAlerts(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) return notFound(res);
    const [prefs, rules, whatsapp] = await Promise.all([
      currentPrefs(req.user!._id, space._id),
      AlertRule.find({ userId: req.user!._id, spaceId: space._id }).sort({ createdAt: 1 }).lean(),
      zapiReady().catch(() => false),
    ]);
    res.json({ data: { spaceId: String(space._id), spaceName: space.name, prefs, rules, channels: { email: emailConfigured(), whatsapp } } });
  } catch (error) {
    next(error);
  }
}

/** PUT /note-spaces/:id/alerts/prefs — salva (parcial) as preferências da pessoa no espaço. */
export async function saveSpaceAlertPrefs(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) return notFound(res);
    const userId = req.user!._id;
    const prefs = mergePrefs(await currentPrefs(userId, space._id), req.body);
    // Só os campos enviados: salvamentos seguidos (cliques rápidos) não se sobrescrevem.
    const body = (req.body || {}) as Record<string, unknown>;
    const set: Record<string, unknown> = {};
    for (const key of ["enabled", "channels", "frequency", "phone"] as const) if (body[key] !== undefined) set[key] = prefs[key];
    if (body.events && typeof body.events === "object") for (const kind of Object.keys(body.events)) if (kind in prefs.events) set[`events.${kind}`] = prefs.events[kind as keyof typeof prefs.events];
    await SpaceAlertPref.updateOne({ userId, spaceId: space._id }, { $set: set, $setOnInsert: { userId, spaceId: space._id } }, { upsert: true });
    // O WhatsApp é da pessoa: vale em todos os espaços dela.
    if (typeof req.body?.phone === "string") await SpaceAlertPref.updateMany({ userId }, { $set: { phone: prefs.phone } });
    res.json({ data: prefs });
  } catch (error) {
    next(error);
  }
}

/** Projeto/demanda/funil escolhidos existem e a pessoa enxerga? */
async function validTargets(req: Request, rule: SanitizedRule) {
  if (rule.projectId && !(await Project.exists({ _id: rule.projectId, ...projectScope(req) }))) return "Projeto não encontrado.";
  if (rule.taskId) {
    const task = await Task.findById(rule.taskId).select("projectId").lean();
    if (!task?.projectId || !(await Project.exists({ _id: task.projectId, ...projectScope(req) }))) return "Demanda não encontrada.";
  }
  if (rule.funnelId && !(await Funnel.exists({ _id: rule.funnelId }))) return "Funil não encontrado.";
  return "";
}

/** POST /note-spaces/:id/alerts/rules/preview — a frase da regra (ou o que falta escolher). */
export async function previewAlertRule(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) return notFound(res);
    const { rule, error } = sanitizeRule(req.body);
    if (!rule) {
      res.json({ data: { sentence: "", missing: error } });
      return;
    }
    res.json({ data: { sentence: ruleSentence(rule, await sentenceNames(rule, space.name)), missing: "" } });
  } catch (error) {
    next(error);
  }
}

/** POST /note-spaces/:id/alerts/rules — cria o aviso personalizado (da pessoa, neste espaço). */
export async function createAlertRule(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) return notFound(res);
    const { rule, error } = sanitizeRule(req.body);
    if (!rule) {
      res.status(400).json({ error });
      return;
    }
    const invalid = await validTargets(req, rule);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    if ((await AlertRule.countDocuments({ userId: req.user!._id, spaceId: space._id })) >= 50) {
      res.status(400).json({ error: "Limite de 50 avisos personalizados por espaço." });
      return;
    }
    const sentence = ruleSentence(rule, await sentenceNames(rule, space.name));
    const doc = await AlertRule.create({ ...rule, userId: req.user!._id, spaceId: space._id, enabled: true, sentence });
    res.status(201).json({ data: doc.toObject() });
  } catch (error) {
    next(error);
  }
}

async function ownRule(req: Request) {
  const space = await accessibleSpace(req);
  if (!space || !isValidObjectId(req.params.ruleId)) return null;
  return AlertRule.findOne({ _id: req.params.ruleId, spaceId: space._id, userId: req.user!._id });
}

/** PATCH /note-spaces/:id/alerts/rules/:ruleId { enabled } — liga/desliga. */
export async function toggleAlertRule(req: Request, res: Response, next: NextFunction) {
  try {
    const rule = await ownRule(req);
    if (!rule) {
      res.status(404).json({ error: "Aviso não encontrado." });
      return;
    }
    if (typeof req.body?.enabled === "boolean") rule.enabled = req.body.enabled;
    await rule.save();
    res.json({ data: rule.toObject() });
  } catch (error) {
    next(error);
  }
}

/** DELETE /note-spaces/:id/alerts/rules/:ruleId */
export async function deleteAlertRule(req: Request, res: Response, next: NextFunction) {
  try {
    const rule = await ownRule(req);
    if (!rule) {
      res.status(404).json({ error: "Aviso não encontrado." });
      return;
    }
    await rule.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

const hasLevel = (req: Request, module: "projetos" | "crm") => {
  const level = req.access?.levels?.[module];
  return level ? level !== "none" : isOrgAdmin(req);
};

/**
 * GET /alerts/options — o que o montador de regras oferece: projetos (com as etapas das demandas)
 * e funis (com as etapas), conforme o acesso da pessoa.
 */
export async function alertOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const projects = hasLevel(req, "projetos")
      ? await Project.find({ ...projectScope(req), status: { $nin: ["concluido", "cancelado"] } })
          .select("name phases._id phases.name")
          .sort({ updatedAt: -1 })
          .limit(300)
          .lean()
      : [];
    const funnels = hasLevel(req, "crm") ? await Funnel.find().select("name stages._id stages.name").sort({ order: 1, createdAt: 1 }).lean() : [];
    // Etapas das demandas de todos os projetos (sem repetir o nome), para "todas as demandas".
    const seen = new Set<string>();
    const phaseNames: string[] = [];
    for (const project of projects) {
      for (const phase of project.phases || []) {
        const key = phase.name.trim().toLowerCase();
        if (key && !seen.has(key)) {
          seen.add(key);
          phaseNames.push(phase.name.trim());
        }
      }
    }
    const stageNames = [...new Set(funnels.flatMap((funnel) => (funnel.stages || []).map((stage) => stage.name.trim())))];
    res.json({
      data: {
        operational: hasLevel(req, "projetos"),
        commercial: hasLevel(req, "crm"),
        projects: projects.map((project) => ({ _id: String(project._id), name: project.name, phases: (project.phases || []).map((phase) => ({ _id: String(phase._id), name: phase.name })) })),
        phaseNames,
        funnels: funnels.map((funnel) => ({ _id: String(funnel._id), name: funnel.name, stages: (funnel.stages || []).map((stage) => ({ _id: String(stage._id), name: stage.name })) })),
        stageNames,
      },
    });
  } catch (error) {
    next(error);
  }
}

/** GET /alerts/demands?q=&projectId= — busca de demanda específica (projetos que a pessoa vê). */
export async function searchAlertDemands(req: Request, res: Response, next: NextFunction) {
  try {
    if (!hasLevel(req, "projetos")) {
      res.json({ data: [] });
      return;
    }
    const projectIds = (await Project.find(projectScope(req)).select("_id name").limit(1000).lean()).map((project) => project._id);
    const filter: Record<string, unknown> = { projectId: { $in: projectIds }, isTemplate: { $ne: true } };
    if (typeof req.query.projectId === "string" && isValidObjectId(req.query.projectId)) {
      filter.projectId = projectIds.find((id) => String(id) === req.query.projectId) || null;
    }
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
    if (q) filter.title = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const tasks = await Task.find(filter).select("title projectId done").sort({ done: 1, updatedAt: -1 }).limit(20).lean();
    const names = new Map((await Project.find({ _id: { $in: tasks.map((task) => String(task.projectId)) } }).select("name").lean()).map((project) => [String(project._id), project.name]));
    res.json({ data: tasks.map((task) => ({ _id: String(task._id), title: task.title, projectId: String(task.projectId), projectName: names.get(String(task.projectId)) || "", done: task.done })) });
  } catch (error) {
    next(error);
  }
}

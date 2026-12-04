import type { NextFunction, Request, Response } from "express";
import { models, type Model } from "mongoose";
import "../models";
import Lead from "../models/Lead";
import Note from "../models/Note";
import Project from "../models/Project";
import Task from "../models/Task";
import User from "../models/User";
import {
  feedLimit,
  leadEvents,
  mergeFeed,
  noteEvents,
  projectUpdateEvents,
  taskEvents,
  timeEvents,
  type ActivityEvent,
  type FeedLead,
  type FeedNote,
  type FeedProject,
  type FeedProjectUpdate,
  type FeedTask,
  type FeedTimeEntry,
} from "../lib/activityFeed";
import { hasModule } from "../lib/permissions";
import { ownerScopeFor } from "../lib/ownership";
import { projectScope, seesAllProjects } from "../lib/projectAccess";
import { withMembers } from "../lib/taskAccess";

/** Janela do feed: eventos dos últimos dias. */
const WINDOW_DAYS = 7;
/** Teto de documentos lidos por fonte (o feed só mostra os mais recentes). */
const PER_SOURCE = 200;

/** Modelo opcional (de outro módulo que pode ainda não existir nesta versão). */
function optionalModel(name: string): Model<Record<string, unknown>> | null {
  return (models[name] as Model<Record<string, unknown>> | undefined) || null;
}

/** Uma fonte que falhar não derruba o feed inteiro. */
async function safely<T>(load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch (error) {
    console.warn("[activity] fonte ignorada:", (error as Error).message);
    return [];
  }
}

/** Início de "hoje" em Brasília (UTC-3), para as notas do dia. */
function startOfTodayBR(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  return new Date(`${day}T00:00:00-03:00`);
}

/**
 * GET /activity/feed?limit= — o que aconteceu de recente no que a pessoa pode ver:
 * demandas dos projetos acessíveis e as atividades dela (ou de todos, conforme o nível),
 * histórico das negociações do CRM, notas compartilhadas hoje, timers iniciados e
 * atualizações dos projetos.
 */
export async function getActivityFeed(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user!;
    const userId = user._id;
    const limit = feedLimit(req.query.limit);
    const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
    const canProjects = hasModule(user, "projetos");
    const canTasks = hasModule(user, "atividades") || hasModule(user, "agenda");
    const canCrm = hasModule(user, "crm");
    const canNotes = hasModule(user, "anotacoes");

    const projects: FeedProject[] = canProjects
      ? await Project.find(projectScope(req)).select("name phases._id phases.name").lean<FeedProject[]>()
      : [];
    const projectById = new Map(projects.map((project) => [String(project._id), project]));
    const projectIds = projects.map((project) => project._id);
    const allProjects = canProjects && seesAllProjects(req);

    const taskOr: Record<string, unknown>[] = [];
    if (canTasks) taskOr.push(withMembers(ownerScopeFor(req, "atividades")));
    if (projectIds.length) taskOr.push({ projectId: { $in: projectIds } });

    const TimeEntry = optionalModel("TimeEntry");
    const ProjectUpdate = optionalModel("ProjectUpdate");
    const NoteSpace = optionalModel("NoteSpace");

    const [tasks, leads, notes, entries, updates] = await Promise.all([
      safely<FeedTask>(() =>
        taskOr.length
          ? Task.find({
              $and: [{ $or: taskOr }, { $or: [{ createdAt: { $gte: since } }, { updatedAt: { $gte: since } }] }],
            })
              .select("title ownerId projectId phaseId done doneAt createdAt updatedAt")
              .sort({ updatedAt: -1 })
              .limit(PER_SOURCE)
              .lean<FeedTask[]>()
          : Promise.resolve([]),
      ),
      safely<FeedLead>(() =>
        canCrm
          ? Lead.find({ ...ownerScopeFor(req, "crm"), "history.at": { $gte: since } })
              .select("name history")
              .sort({ updatedAt: -1 })
              .limit(PER_SOURCE)
              .lean<FeedLead[]>()
          : Promise.resolve([]),
      ),
      safely<FeedNote>(async () => {
        if (!canNotes) return [];
        // Notas criadas hoje que a pessoa enxerga e que estão compartilhadas (com ela ou pelo dono).
        const visible: Record<string, unknown>[] = [
          { "shares.userId": userId },
          { ownerId: userId, "shares.0": { $exists: true } },
        ];
        // Campos novos das notas (espaços e "compartilhada com o grupo") só entram quando existem no schema.
        if (Note.schema.path("shared")) {
          visible.push({ ownerId: userId, shared: true });
          if (NoteSpace && Note.schema.path("spaceId")) {
            const spaces = await NoteSpace.find({ memberIds: userId }).select("_id").lean();
            if (spaces.length) visible.push({ shared: true, spaceId: { $in: spaces.map((space) => space._id) } });
          }
        }
        return Note.find({ createdAt: { $gte: startOfTodayBR() }, $or: visible })
          .select("title kind ownerId createdAt")
          .sort({ createdAt: -1 })
          .limit(PER_SOURCE)
          .lean<FeedNote[]>();
      }),
      safely<FeedTimeEntry>(() => {
        if (!TimeEntry) return Promise.resolve([]);
        // Os próprios timers e os dos projetos que a pessoa acompanha (quem vê todos os projetos vê todos).
        const scope = user.role === "admin" || allProjects ? {} : { $or: [{ userId }, { projectId: { $in: projectIds } }] };
        return TimeEntry.find({ ...scope, startedAt: { $gte: since } })
          .select("userId userName projectId label description startedAt")
          .sort({ startedAt: -1 })
          .limit(PER_SOURCE)
          .lean<FeedTimeEntry[]>();
      }),
      safely<FeedProjectUpdate>(() =>
        ProjectUpdate && projectIds.length
          ? ProjectUpdate.find({ projectId: { $in: projectIds }, createdAt: { $gte: since } })
              .select("projectId taskId userId userName text createdAt")
              .sort({ createdAt: -1 })
              .limit(PER_SOURCE)
              .lean<FeedProjectUpdate[]>()
          : Promise.resolve([]),
      ),
    ]);

    const userIds = [...new Set([
        ...tasks.map((task) => task.ownerId),
        ...notes.map((note) => note.ownerId),
        ...entries.map((entry) => entry.userId),
        ...updates.map((update) => update.userId),
      ].filter(Boolean).map(String))];
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select("name avatarUrl").lean() : [];
    const names = new Map(users.map((item) => [String(item._id), item.name]));
    const avatars = new Map(users.map((item) => [String(item._id), item.avatarUrl || ""]));

    const feed = mergeFeed(
      [
        taskEvents(tasks, projectById, names, since),
        leadEvents(leads, since),
        noteEvents(notes, names, since),
        timeEvents(entries, projectById, since),
        projectUpdateEvents(updates, projectById, since),
      ],
      limit,
    );

    res.json({
      data: feed.map((event: ActivityEvent) => ({
        ...event,
        at: event.at.toISOString(),
        actorAvatar: event.actorId ? avatars.get(event.actorId) || "" : "",
      })),
    });
  } catch (error) {
    next(error);
  }
}

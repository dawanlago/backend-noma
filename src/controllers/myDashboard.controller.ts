import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import { BUILTIN_ROLE_NAMES, customRolesOf, roleNameOf } from "../lib/access";
import {
  WEEKLY_CAPACITY_SEC,
  calendarDots,
  capacityPct,
  dashPeriod,
  daysSince,
  doneWithin,
  executionPct,
  goalProgress,
  monthBounds,
  openDueWithin,
  parseDashRange,
  projectOverviewCounts,
  sanitizeShortcuts,
  splitWithOthers,
  trend,
} from "../lib/myDashboard";
import { weekWindow } from "../lib/projectBoard";
import { seesAllProjects } from "../lib/projectAccess";
import { memberFilter } from "../lib/taskAccess";
import { labelKey } from "../lib/taskLabels";
import { addDays, dayKey, dayStart, entryDuration, overlapSec, rangeBounds, MAX_ENTRY_SEC } from "../lib/timeTracking";
import { entryTotal } from "../lib/lateCharge";
import { ownerScopeFor } from "../lib/ownership";
import { hasModule } from "../lib/permissions";
import FinanceEntry from "../models/FinanceEntry";
import Lead from "../models/Lead";
import MonthlyGoal from "../models/MonthlyGoal";
import Project from "../models/Project";
import Task from "../models/Task";
import TaskLabel from "../models/TaskLabel";
import TimeEntry from "../models/TimeEntry";
import User, { type IUser } from "../models/User";
import { orgPeopleFilter } from "../lib/orgPeople";

class DashError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function fail(res: Response, next: NextFunction, error: unknown) {
  if (error instanceof DashError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  next(error);
}

/**
 * Quem pode abrir o painel de outra pessoa: administrador da empresa ou quem vê o tempo/projetos
 * de todos (nível "Todos" em projetos) — a mesma regra do Registro de tempo (`seesAllTime`).
 */
export function canViewOthers(req: Pick<Request, "user" | "access">): boolean {
  return req.user!.role === "admin" || req.access?.levels.projetos === "all";
}

/** Filtro de quem está na empresa ativa (membros e administradores gerais). */
const inOrg = orgPeopleFilter;

/** Pessoa do painel: a própria, ou (para quem pode) a do ?userId=, sempre da empresa ativa. */
async function resolveTarget(req: Request): Promise<IUser> {
  const me = req.user!;
  const requested = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
  if (!requested || requested === String(me._id)) return me;
  if (!canViewOthers(req)) throw new DashError(403, "Você só pode ver o seu próprio painel.");
  if (!isValidObjectId(requested)) throw new DashError(404, "Usuário não encontrado.");
  const target = await User.findOne({ _id: requested, isActive: true, ...(await inOrg(String(req.access!.org._id))) });
  if (!target) throw new DashError(404, "Usuário não encontrado.");
  return target;
}

/** Função (nome) da pessoa na empresa ativa. */
async function roleNameIn(user: IUser, orgId: string): Promise<string> {
  if (user.isSuperAdmin) return BUILTIN_ROLE_NAMES.admin;
  const membership = (user.memberships || []).find((item) => String(item.orgId) === orgId);
  if (!membership) return BUILTIN_ROLE_NAMES.seller;
  return roleNameOf(membership, await customRolesOf([membership]));
}

/** A pessoa vê CRM no painel? Própria: com acesso ao CRM; de outra: só quem vê o CRM de todos. */
function crmVisible(req: Request, self: boolean): boolean {
  const level = req.access?.levels.crm || "none";
  if (req.user!.role === "admin") return true;
  return self ? level !== "none" : level === "all";
}

/** Lançamentos que tocam [from, to) (encerrados no máximo 24h antes do início ainda contam). */
const touching = (from: Date, to: Date) => ({
  startedAt: { $lt: to, $gte: new Date(from.getTime() - MAX_ENTRY_SEC * 1000) },
});

const ACTIVE_PROJECT = ["planejamento", "em_andamento", "pausado"];

/**
 * "Visão geral dos projetos" do painel: demandas de projeto por situação, com as mesmas regras da
 * página /projetos/visao-geral. A visão da empresa toda (`team`) só sai para quem vê todos os projetos
 * (admins e nível "Todos" em projetos) olhando o próprio painel; os demais veem só as demandas da
 * pessoa do painel (responsável ou membro). Entregues: concluídas dentro do período do painel.
 */
async function projectsOverview(req: Request, target: IUser, self: boolean, period: { from: Date; to: Date }) {
  const orgWide = self && seesAllProjects(req);
  const projectIds = await Project.find({ status: { $ne: "cancelado" } }).distinct("_id");
  const [tasks, labels] = await Promise.all([
    Task.find({
      projectId: { $in: projectIds },
      isTemplate: { $ne: true },
      hiddenFromProjectBoard: { $ne: true },
      $and: [{ $or: [{ done: { $ne: true } }, { doneAt: { $gte: period.from } }] }, ...(orgWide ? [] : [memberFilter(target._id)])],
    })
      .select("done doneAt dueDate labelIds changeRequestOpen ownerId assigneeIds")
      .limit(5000)
      .lean(),
    TaskLabel.find().select("name").lean(),
  ]);
  const { today, weekEnd } = weekWindow();
  const opts = {
    today,
    weekEnd,
    from: period.from,
    to: period.to,
    changeLabelIds: new Set(labels.filter((label) => labelKey(label.name) === labelKey("Alteração")).map((label) => String(label._id))),
  };
  const me = String(target._id);
  const mine = orgWide
    ? tasks.filter((task) => String(task.ownerId) === me || (task.assigneeIds || []).some((id) => String(id) === me))
    : tasks;
  return {
    /** Pode abrir a página da visão geral (ela é restrita a quem vê todos os projetos). */
    canOpenOverview: seesAllProjects(req),
    mine: projectOverviewCounts(mine, opts),
    team: orgWide ? projectOverviewCounts(tasks, opts) : null,
    weekEnd,
  };
}

/**
 * Resumo do mês no painel: recebido, meta e os próximos lançamentos em aberto. Só no próprio painel e
 * para quem tem o Financeiro, com o mesmo alcance (e a mesma meta) da tela Financeiro.
 */
async function financeSummary(req: Request, self: boolean, today: string) {
  if (!self || !hasModule(req.user!, "financeiro")) return null;
  const month = today.slice(0, 7);
  const scope = ownerScopeFor(req, "financeiro");
  const [received, goal, upcoming] = await Promise.all([
    FinanceEntry.find({ ...scope, type: "income", status: "received", date: { $gte: `${month}-01`, $lte: `${month}-31` } })
      .select("value interest cardFee lateCharge")
      .lean(),
    MonthlyGoal.findOne({ ownerId: req.user!._id, month, cashbox: "" }).lean(),
    FinanceEntry.find({ ...scope, status: { $in: ["pending", "planned"] }, date: { $gte: `${month}-01` } })
      .select("type description client date value interest cardFee lateCharge")
      .sort({ date: 1 })
      .limit(5)
      .lean(),
  ]);
  return {
    month,
    ...goalProgress(received.reduce((sum, entry) => sum + entryTotal(entry), 0), goal?.value || 0),
    upcoming: upcoming.map((entry) => ({
      _id: String(entry._id),
      type: entry.type,
      title: entry.client || entry.description,
      date: entry.date,
      value: entryTotal(entry),
      late: entry.date < today,
    })),
  };
}

/** Próximas tarefas: atrasadas primeiro, depois as de hoje em diante (as sem prazo ficam de fora). */
async function upcomingTasks(userId: Types.ObjectId, today: string) {
  const tasks = await Task.find({ ...memberFilter(userId), done: { $ne: true }, isTemplate: { $ne: true }, dueDate: { $gte: addDays(today, -60) } })
    .select("title type dueDate time projectId leadId")
    .sort({ dueDate: 1, time: 1 })
    .limit(200)
    .lean();
  const late = tasks.filter((task) => task.dueDate! < today);
  const next = tasks.filter((task) => task.dueDate! >= today);
  // Atrasadas ocupam no máximo metade da lista, para sobrar espaço para o que vem pela frente.
  const shown = [...late.slice(-Math.max(4, 8 - next.length)), ...next].slice(0, 8);
  return {
    late: late.length,
    items: shown.map((task) => ({
      _id: String(task._id),
      title: task.title,
      type: task.type || "",
      dueDate: task.dueDate,
      time: task.time || "",
      late: task.dueDate! < today,
      projectId: task.projectId ? String(task.projectId) : undefined,
      leadId: task.leadId ? String(task.leadId) : undefined,
    })),
  };
}

const shortcutsOf = (user: Pick<IUser, "shortcuts">, orgId: string) => (user.shortcuts || []).find((item) => String(item.orgId) === orgId)?.items.map(({ label, href }) => ({ label, href })) || null;

/** PUT /me/shortcuts { items: [{ label, href }] } — acesso rápido da pessoa nesta empresa. */
export async function saveMyShortcuts(req: Request, res: Response, next: NextFunction) {
  try {
    const orgId = req.access!.org._id;
    const items = sanitizeShortcuts(req.body?.items);
    const others = ((await User.findById(req.user!._id).select("shortcuts").lean())?.shortcuts || []).filter((item) => String(item.orgId) !== String(orgId));
    await User.updateOne({ _id: req.user!._id }, { $set: { shortcuts: [...others, { orgId, items }] } });
    res.json({ data: items });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /me/dashboard?userId=&range=week|month
 * Painel individual: perfil, indicadores do período (com o período anterior equivalente),
 * produtividade da semana, registros de tempo recentes, divisão do tempo, projetos e CRM.
 */
export async function getMyDashboard(req: Request, res: Response, next: NextFunction) {
  try {
    const now = new Date();
    const orgId = String(req.access!.org._id);
    const target = await resolveTarget(req);
    const self = String(target._id) === String(req.user!._id);
    const userId = target._id;
    const range = parseDashRange(req.query.range);
    const period = dashPeriod(range, now);
    const week = rangeBounds("week", now);
    // Média semanal: últimas 4 semanas completas (28 dias antes da semana atual).
    const avgFrom = dayStart(addDays(dayKey(week.from), -28));
    const earliest = new Date(Math.min(period.prevFrom.getTime(), avgFrom.getTime(), week.from.getTime()));
    const latest = new Date(Math.max(period.to.getTime(), week.to.getTime()));
    const fromKey = period.days[0];
    const toKey = period.days[period.days.length - 1];
    const prevFromKey = dayKey(period.prevFrom);
    const prevToKey = dayKey(new Date(period.prevTo.getTime() - 1));
    const showCrm = crmVisible(req, self);

    const memberTaskIds = await Task.distinct("projectId", { ...memberFilter(userId), projectId: { $exists: true, $ne: null } });

    const [roleName, entries, recent, tasks, projects, leads, members, overview, finance, upcoming] = await Promise.all([
      roleNameIn(target, orgId),
      TimeEntry.find({ userId, ...touching(earliest, latest) }).lean(),
      TimeEntry.find({ userId }).sort({ startedAt: -1 }).limit(8).lean(),
      // Atividades relevantes aos indicadores: concluídas no período (ou no anterior) e abertas com prazo.
      Task.find({
        ...memberFilter(userId),
        $and: [{ $or: [{ done: false }, { doneAt: { $gte: period.prevFrom } }] }],
      })
        .select("title dueDate time done doneAt projectId leadId status")
        .lean(),
      Project.find({
        $or: [{ ownerId: userId }, { supervisorId: userId }, { memberIds: userId }, { _id: { $in: memberTaskIds } }],
        status: { $ne: "cancelado" },
      })
        .select("name clientName status dueDate endDate completedAt ownerId")
        .sort({ updatedAt: -1 })
        .lean(),
      showCrm ? Lead.find({ ownerId: userId }).select("status value wonAt").lean() : Promise.resolve(null),
      canViewOthers(req)
        ? User.find({ isActive: true, ...inOrg(orgId) }).select("name avatarUrl").sort({ name: 1 }).lean()
        : Promise.resolve(null),
      projectsOverview(req, target, self, period),
      financeSummary(req, self, dayKey(now)),
      upcomingTasks(userId, dayKey(now)),
    ]);

    // Tempo
    const secIn = (from: Date, to: Date) => entries.reduce((sum, entry) => sum + overlapSec(entry, from, to, now), 0);
    const trackedSec = secIn(period.from, period.to);
    const trackedPrev = secIn(period.prevFrom, period.prevTo);
    const weekSec = secIn(week.from, week.to);
    const avgWeekSec = Math.round(secIn(avgFrom, week.from) / 4);
    const weekSeries = week.days.map((date) => ({ date, sec: secIn(dayStart(date), dayStart(addDays(date, 1))) }));

    // Divisão do tempo no período: por projeto (ou rótulo, para tempo sem projeto).
    const byKey = new Map<string, { key: string; projectId?: string; label?: string; sec: number }>();
    for (const entry of entries) {
      const sec = overlapSec(entry, period.from, period.to, now);
      if (!sec) continue;
      const key = entry.projectId ? `p:${entry.projectId}` : `l:${entry.label || ""}`;
      const item = byKey.get(key) || { key, projectId: entry.projectId ? String(entry.projectId) : undefined, label: entry.label || "", sec: 0 };
      item.sec += sec;
      byKey.set(key, item);
    }

    // Nomes de projetos e atividades citados (tempo recente, divisão e agenda).
    const projectIds = new Set<string>([
      ...[...byKey.values()].map((item) => item.projectId || "").filter(Boolean),
      ...recent.map((entry) => (entry.projectId ? String(entry.projectId) : "")).filter(Boolean),
    ]);
    const taskIds = [...new Set(recent.map((entry) => (entry.taskId ? String(entry.taskId) : "")).filter(Boolean))];
    const [namedProjects, namedTasks] = await Promise.all([
      projectIds.size ? Project.find({ _id: { $in: [...projectIds] } }).select("name").lean() : [],
      taskIds.length ? Task.find({ _id: { $in: taskIds } }).select("title").lean() : [],
    ]);
    const projectName = new Map(namedProjects.map((item) => [String(item._id), item.name]));
    const taskTitle = new Map(namedTasks.map((item) => [String(item._id), item.title]));

    const split = splitWithOthers(
      [...byKey.values()].map((item) => ({
        key: item.key,
        name: item.projectId ? projectName.get(item.projectId) || "Projeto removido" : item.label || "Sem projeto",
        sec: item.sec,
      })),
    );

    // Atividades
    const doneNow = tasks.filter((task) => doneWithin(task, period.from, period.to)).length;
    const donePrev = tasks.filter((task) => doneWithin(task, period.prevFrom, period.prevTo)).length;
    const openDue = tasks.filter((task) => openDueWithin(task, fromKey, toKey)).length;
    // Para comparar a execução: abertas hoje com prazo no trecho anterior (aproximação; o histórico de abertas não fica salvo).
    const openDuePrev = tasks.filter((task) => openDueWithin(task, prevFromKey, prevToKey)).length;
    const execution = executionPct(doneNow, openDue);
    const executionPrev = executionPct(donePrev, openDuePrev);
    const today = dayKey(now);
    const openTasks = tasks.filter((task) => !task.done);

    // Projetos
    const activeProjects = projects.filter((project) => ACTIVE_PROJECT.includes(project.status));
    const doneProjects = projects.filter((project) => project.status === "concluido");
    const openByProject = new Map<string, number>();
    for (const task of openTasks) {
      if (task.projectId) openByProject.set(String(task.projectId), (openByProject.get(String(task.projectId)) || 0) + 1);
    }

    // CRM (negociações da pessoa)
    const inRange = (date: Date | undefined, from: Date, to: Date) => Boolean(date && date >= from && date < to);
    const crm = leads
      ? (() => {
          const open = leads.filter((lead) => lead.status === "open");
          const won = leads.filter((lead) => lead.status === "won" && inRange(lead.wonAt, period.from, period.to));
          const wonPrev = leads.filter((lead) => lead.status === "won" && inRange(lead.wonAt, period.prevFrom, period.prevTo));
          const sum = (list: typeof leads) => list.reduce((total, lead) => total + (lead.value || 0), 0);
          return {
            openCount: open.length,
            openValue: sum(open),
            wonCount: won.length,
            wonValue: sum(won),
            wonCountPrev: wonPrev.length,
            wonValuePrev: sum(wonPrev),
            wonTrend: trend(sum(won), sum(wonPrev)),
          };
        })()
      : null;

    res.json({
      data: {
        range,
        period: { from: fromKey, to: toKey, prevFrom: prevFromKey, prevTo: prevToKey },
        self,
        canViewOthers: canViewOthers(req),
        members: members ? members.map((item) => ({ _id: String(item._id), name: item.name, avatarUrl: item.avatarUrl || "" })) : null,
        profile: {
          _id: String(target._id),
          name: target.name,
          email: target.email,
          avatarUrl: target.avatarUrl || "",
          roleName,
          memberSince: target.createdAt,
          daysInCompany: daysSince(target.createdAt, now),
        },
        stats: {
          projectsActive: activeProjects.length,
          projectsDone: doneProjects.length,
          avgWeekSec,
          weeklyActivityPct: capacityPct(weekSec),
          openTasks: openTasks.length,
          overdueTasks: openTasks.filter((task) => task.dueDate && task.dueDate < today).length,
        },
        kpis: {
          tasksDone: doneNow,
          tasksDonePrev: donePrev,
          tasksTrend: trend(doneNow, donePrev),
          openDue,
          executionPct: execution,
          executionPrev,
          executionTrend: execution !== null && executionPrev !== null ? trend(execution, executionPrev) : null,
          trackedSec,
          trackedPrev,
          trackedTrend: trend(trackedSec, trackedPrev),
        },
        productivity: {
          weekSec,
          capacitySec: WEEKLY_CAPACITY_SEC,
          pct: capacityPct(weekSec),
          series: weekSeries,
        },
        time: {
          recent: recent.map((entry) => ({
            _id: String(entry._id),
            projectId: entry.projectId ? String(entry.projectId) : undefined,
            taskId: entry.taskId ? String(entry.taskId) : undefined,
            // Registros com várias demandas (quando o modelo tiver `taskIds`).
            taskIds: ((entry as { taskIds?: unknown[] }).taskIds || []).map(String),
            label: entry.label || "",
            description: entry.description || "",
            startedAt: entry.startedAt,
            endedAt: entry.endedAt,
            durationSec: entryDuration(entry, now),
            running: !entry.endedAt,
            projectName: entry.projectId ? projectName.get(String(entry.projectId)) || "" : "",
            taskTitle: entry.taskId ? taskTitle.get(String(entry.taskId)) || "" : "",
          })),
          split,
        },
        projects: {
          active: activeProjects.slice(0, 8).map((project) => ({
            _id: String(project._id),
            name: project.name,
            clientName: project.clientName || "",
            status: project.status,
            dueDate: project.endDate || project.dueDate || "",
            openTasks: openByProject.get(String(project._id)) || 0,
          })),
          activeCount: activeProjects.length,
          doneCount: doneProjects.length,
        },
        projectsOverview: overview,
        finance,
        upcoming,
        /** null: ainda não personalizou (a tela mostra os sugeridos). */
        shortcuts: self ? shortcutsOf(target, orgId) : null,
        crm,
      },
    });
  } catch (error) {
    fail(res, next, error);
  }
}

/**
 * GET /me/agenda?userId=&month=AAAA-MM
 * Atividades/compromissos da pessoa (responsável ou membro) com prazo no mês, para o mini calendário.
 */
export async function getMyAgenda(req: Request, res: Response, next: NextFunction) {
  try {
    const target = await resolveTarget(req);
    const { month, first, last } = monthBounds(req.query.month);
    const tasks = await Task.find({ ...memberFilter(target._id), dueDate: { $gte: first, $lte: last } })
      .select("title type dueDate time done projectId leadId")
      .sort({ dueDate: 1, time: 1 })
      .limit(500)
      .lean();
    const projectIds = [...new Set(tasks.map((task) => (task.projectId ? String(task.projectId) : "")).filter(Boolean))];
    const projects = projectIds.length ? await Project.find({ _id: { $in: projectIds } }).select("name").lean() : [];
    const names = new Map(projects.map((item) => [String(item._id), item.name]));
    res.json({
      data: {
        month,
        days: calendarDots(tasks),
        tasks: tasks.map((task) => ({
          _id: String(task._id),
          title: task.title,
          type: task.type || "",
          dueDate: task.dueDate,
          time: task.time || "",
          done: Boolean(task.done),
          projectId: task.projectId ? String(task.projectId) : undefined,
          projectName: task.projectId ? names.get(String(task.projectId)) || "" : "",
          leadId: task.leadId ? String(task.leadId) : undefined,
        })),
      },
    });
  } catch (error) {
    fail(res, next, error);
  }
}

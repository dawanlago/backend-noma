import { Types } from "mongoose";
import AlertQueue from "../../models/AlertQueue";
import AlertRule from "../../models/AlertRule";
import Funnel from "../../models/Funnel";
import Lead from "../../models/Lead";
import Project from "../../models/Project";
import Task from "../../models/Task";
import { localParts, toInstant } from "../availability";
import { acrossOrgs, runWithOrg } from "../tenant";
import { sendNow } from "./deliver";
import { digestCutoff, digestText, groupDigest } from "./digest";
import { demandEvent, emitAlertEvent, leadEvent } from "./events";
import { DEFAULT_STALE_DAYS } from "./rules";
import type { AlertChannel, AlertEventType } from "./types";

/*
 * Rodada diária dos avisos (no agendador das 08:00 de Brasília):
 * 1) eventos com data — prazo chegando (vence hoje ou amanhã), atrasou, follow-up do dia, parada há dias —
 *    para as empresas que têm avisos personalizados desses tipos (cada acontecimento avisa uma vez só);
 * 2) resumos diário e semanal (segunda) dos avisos guardados de quem escolheu "Resumo".
 */

const DAY = 86_400_000;
const TIMED: AlertEventType[] = ["demand_due_soon", "demand_overdue", "lead_followup_today", "lead_stale"];
const LIMIT = 500;

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Eventos com data da empresa atual. */
async function scanOrg(orgId: string, now: number, types: Set<string>, staleDays: number) {
  const today = localParts(now).date;
  let emitted = 0;

  if (types.has("demand_due_soon") || types.has("demand_overdue")) {
    const range: Record<string, string> = {};
    if (types.has("demand_overdue")) range.$gte = addDays(today, -30);
    else range.$gte = today;
    range.$lte = types.has("demand_due_soon") ? addDays(today, 1) : addDays(today, -1);
    const tasks = await Task.find({ projectId: { $exists: true }, done: false, isTemplate: { $ne: true }, dueDate: { $ne: "", ...range } })
      .select("title projectId ownerId assigneeIds dueDate")
      .limit(LIMIT)
      .lean();
    const projects = new Map(
      (await Project.find({ _id: { $in: [...new Set(tasks.map((task) => String(task.projectId)))] }, archivedAt: { $exists: false } }).select("name ownerId supervisorId memberIds").lean()).map((project) => [String(project._id), project]),
    );
    for (const task of tasks) {
      const project = projects.get(String(task.projectId));
      if (!project) continue;
      const late = task.dueDate < today;
      if (late && !types.has("demand_overdue")) continue;
      if (!late && !types.has("demand_due_soon")) continue;
      const type = late ? "demand_overdue" : "demand_due_soon";
      emitted += await emitAlertEvent(orgId, demandEvent(type, task as never, project as never, { key: `${late ? "late" : "due"}:${String(task._id)}:${task.dueDate}` }));
    }
  }

  const needsLeads = types.has("lead_followup_today") || types.has("lead_stale");
  if (needsLeads) {
    const funnels = new Map((await Funnel.find().select("name").lean()).map((funnel) => [String(funnel._id), funnel]));
    if (types.has("lead_followup_today")) {
      const start = new Date(toInstant(today, "00:00"));
      const end = new Date(start.getTime() + DAY);
      const leads = await Lead.find({ status: "open", nextActionDate: { $gte: start, $lt: end } }).select("name ownerId funnelId stageId").limit(LIMIT).lean();
      for (const lead of leads) {
        emitted += await emitAlertEvent(orgId, leadEvent("lead_followup_today", lead as never, funnels.get(String(lead.funnelId)) || null, { key: `fu:${String(lead._id)}:${today}` }));
      }
    }
    if (types.has("lead_stale")) {
      const before = new Date(now - staleDays * DAY);
      const leads = await Lead.find({ status: "open", $or: [{ stageEnteredAt: { $lte: before } }, { stageEnteredAt: { $exists: false }, updatedAt: { $lte: before } }] })
        .select("name ownerId funnelId stageId stageEnteredAt updatedAt")
        .limit(LIMIT)
        .lean();
      for (const lead of leads) {
        const since = (lead.stageEnteredAt || lead.updatedAt) as Date;
        const idleDays = Math.floor((now - since.getTime()) / DAY);
        emitted += await emitAlertEvent(
          orgId,
          leadEvent("lead_stale", lead as never, funnels.get(String(lead.funnelId)) || null, { idleDays, key: `stale:${String(lead._id)}:${since.toISOString().slice(0, 10)}` }),
        );
      }
    }
  }
  return emitted;
}

/** Eventos com data de todas as empresas que têm avisos personalizados desses tipos. */
export async function scanTimedEvents(now: number) {
  const rules = await acrossOrgs(() => AlertRule.find({ enabled: true, event: { $in: TIMED } }).select("orgId event days").lean().exec());
  const byOrg = new Map<string, { types: Set<string>; stale: number }>();
  for (const rule of rules) {
    const key = String(rule.orgId);
    const entry = byOrg.get(key) || { types: new Set<string>(), stale: Infinity };
    entry.types.add(rule.event);
    if (rule.event === "lead_stale") entry.stale = Math.min(entry.stale, rule.days || DEFAULT_STALE_DAYS);
    byOrg.set(key, entry);
  }
  let emitted = 0;
  for (const [orgId, entry] of byOrg) {
    if (!Types.ObjectId.isValid(orgId)) continue;
    emitted += await runWithOrg(orgId, () => scanOrg(orgId, now, entry.types, Number.isFinite(entry.stale) ? entry.stale : DEFAULT_STALE_DAYS)).catch((error) => {
      console.error("[avisos:rodada]", error instanceof Error ? error.message : error);
      return 0;
    });
  }
  return emitted;
}

/** Resumos diário (todo dia) e semanal (segunda) dos avisos guardados. Devolve quantas pessoas receberam. */
export async function sendAlertDigests(now: number) {
  let sent = 0;
  for (const frequency of ["daily", "weekly"] as const) {
    const cutoff = new Date(digestCutoff(frequency, now));
    const items = await acrossOrgs(() => AlertQueue.find({ frequency, createdAt: { $lt: cutoff } }).sort({ createdAt: 1 }).limit(5000).lean().exec());
    const byOrg = new Map<string, typeof items>();
    items.forEach((item) => byOrg.set(String(item.orgId), [...(byOrg.get(String(item.orgId)) || []), item]));
    for (const [orgId, list] of byOrg) {
      await runWithOrg(orgId, async () => {
        for (const digest of groupDigest(list)) {
          const { title, body } = digestText(digest, frequency);
          const channels = digest.channels.filter((channel): channel is AlertChannel => ["system", "email", "whatsapp"].includes(channel));
          await sendNow([{ userId: digest.userId, channels: channels.length ? channels : ["system"] }], { type: "alert_digest", title, body, link: "/anotacoes" }).catch((error) =>
            console.error("[avisos:resumo]", error instanceof Error ? error.message : error),
          );
          sent += 1;
        }
        await AlertQueue.deleteMany({ _id: { $in: list.map((item) => item._id) } });
      });
    }
  }
  return sent;
}

/** Uma rodada: eventos com data + resumos. */
export async function runAlertTick(now = Date.now()) {
  const events = await scanTimedEvents(now).catch((error) => (console.error("[avisos:eventos]", error), 0));
  const digests = await sendAlertDigests(now).catch((error) => (console.error("[avisos:resumos]", error), 0));
  return { events, digests };
}

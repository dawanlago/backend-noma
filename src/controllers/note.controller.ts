import type { NextFunction, Request, Response } from "express";
import { notify, orgAdmins } from "../lib/notifications";
import { Types, isValidObjectId } from "mongoose";
import Contact from "../models/Contact";
import SpaceMessage from "../models/SpaceMessage";
import { becamePublished, mentionRecipients, spaceRecipients } from "../lib/noteActivity";
import { contentChanged, noteSpaceKind, notifyPageEdited } from "../lib/alerts/spaceEvents";
import { REF_TYPES, mentionedUserIds, newlyMentioned, parseRefs, plainText, relatedNotesFilter, type RefType, type RelatedIds } from "../lib/noteRefs";
import Lead from "../models/Lead";
import Note from "../models/Note";
import NoteGroup from "../models/NoteGroup";
import NoteSpace from "../models/NoteSpace";
import Project from "../models/Project";
import Task from "../models/Task";
import User from "../models/User";
import {
  canDeleteNote,
  canEditNote,
  canWriteInSpace,
  editableSpaceIds,
  memberSpaceIds,
  noteVisibilityFilter,
  sanitizeAttachments,
  sanitizeChecklist,
  sanitizeLinks,
  sanitizeReview,
  startOfTodayBR,
} from "../lib/noteSpaces";
import {
  accessibleLeadIds,
  accessibleTaskIds,
  findTaskForNote,
  historyFilter,
  leadMentions,
  mentionView,
  mentionedLeadIds,
  mentionedTaskIds,
  searchOpenLeads,
  syncChecklistWithSteps,
  type MentionView,
} from "../lib/noteMentions";
import { diffSteps, hasStepChanges, planStepSync, type SyncChecklistItem } from "../lib/noteStepSync";
import { MAX_STEPS, applyStepChange } from "../lib/taskFields";
import { orgPeopleFilter } from "../lib/orgPeople";

/*
 * Notas e pareceres. Cada nota é de quem escreveu; pode ficar num espaço (grupo de pessoas) e,
 * com o interruptor `shared` ligado, todos os membros do espaço a veem (só leitura).
 * O compartilhamento individual antigo (visualizar/editar) continua valendo.
 * Excluir, mover de grupo/espaço, ligar o compartilhamento e gerenciar quem vê: só o dono.
 */

type ShareLike = { userId: unknown; permission?: string };

const permissionOf = (value: unknown) => (value === "edit" ? "edit" : "view");

type LinksLike = { projectId?: unknown; contactId?: unknown; taskId?: unknown; leadId?: unknown; taskIds?: unknown[]; leadIds?: unknown[] };

/** Demandas vinculadas ou mencionadas nas notas. */
const taskIdsOf = (notes: { links?: LinksLike }[]) => [
  ...new Set(notes.flatMap((note) => [note.links?.taskId, ...(note.links?.taskIds || [])]).filter(Boolean).map(String)),
];

/** Negociações vinculadas ou mencionadas nas notas. */
const leadIdsOf = (notes: { links?: LinksLike }[]) => [
  ...new Set(notes.flatMap((note) => [note.links?.leadId, ...(note.links?.leadIds || [])]).filter(Boolean).map(String)),
];

/** Nomes dos registros vinculados (projeto, contato, atividade, lead) para exibir sem outra consulta. */
async function linkNames(notes: { links?: LinksLike }[]) {
  const collect = (key: keyof LinksLike) => [...new Set(notes.map((note) => note.links?.[key]).filter(Boolean).map(String))];
  const [projects, contacts, tasks, leads] = await Promise.all([
    collect("projectId").length ? Project.find({ _id: { $in: collect("projectId") } }).select("name").lean() : [],
    collect("contactId").length ? Contact.find({ _id: { $in: collect("contactId") } }).select("name").lean() : [],
    taskIdsOf(notes).length ? Task.find({ _id: { $in: taskIdsOf(notes) } }).select("title").lean() : [],
    leadIdsOf(notes).length ? Lead.find({ _id: { $in: leadIdsOf(notes) } }).select("name").lean() : [],
  ]);
  const map = new Map<string, string>();
  for (const item of [...projects, ...contacts, ...leads] as { _id: unknown; name?: string }[]) map.set(String(item._id), item.name || "");
  for (const item of tasks as { _id: unknown; title?: string }[]) map.set(String(item._id), item.title || "");
  return map;
}

export async function withNames<T extends { ownerId: unknown; shares?: ShareLike[]; links?: LinksLike }>(notes: T[]) {
  const ids = [...new Set(notes.flatMap((note) => [String(note.ownerId), ...(note.shares || []).map((share) => String(share.userId))]))];
  const [users, links] = await Promise.all([User.find({ _id: { $in: ids } }).select("name avatarUrl").lean(), linkNames(notes)]);
  const names = new Map(users.map((user) => [String(user._id), user.name]));
  const avatars = new Map(users.map((user) => [String(user._id), user.avatarUrl || ""]));
  const linkName = (id: unknown) => (id ? links.get(String(id)) || "" : undefined);
  return notes.map((note) => ({
    ...note,
    kind: (note as { kind?: string }).kind || "nota",
    shared: Boolean((note as { shared?: boolean }).shared),
    ownerName: names.get(String(note.ownerId)) || "",
    ownerAvatar: avatars.get(String(note.ownerId)) || "",
    linkNames: {
      tasks: mentionedTaskIds(note.links).map((id) => ({ _id: id, title: links.get(id) || "" })),
      leads: mentionedLeadIds(note.links).map((id) => ({ _id: id, name: links.get(id) || "" })),
      project: linkName(note.links?.projectId),
      contact: linkName(note.links?.contactId),
      task: linkName(note.links?.taskId),
      lead: linkName(note.links?.leadId),
    },
    shares: (note.shares || []).map((share) => ({
      userId: String(share.userId),
      name: names.get(String(share.userId)) || "",
      // Compartilhamentos de antes da permissão eram só leitura.
      permission: permissionOf(share.permission),
    })),
  }));
}

/**
 * Detalhe da nota: as demandas mencionadas com as etapas atuais (para quem acessa a demanda) e
 * os itens do checklist ligados a uma etapa já com o estado dela.
 */
async function withMentions<T extends { links?: LinksLike; checklist?: { done: boolean; taskId?: unknown; stepId?: unknown }[] }>(req: Request, note: T) {
  const ids = [...new Set([...mentionedTaskIds(note.links), ...(note.checklist || []).map((item) => item.taskId).filter(Boolean).map(String)])];
  const mentions: MentionView[] = [];
  const accessible = await Promise.all(ids.map((id) => findTaskForNote(req, id)));
  const missing = ids.filter((_, index) => !accessible[index]);
  const titles = missing.length ? await Task.find({ _id: { $in: missing } }).select("title done").lean() : [];
  ids.forEach((id, index) => {
    const task = accessible[index];
    if (task) mentions.push(mentionView(task.toObject() as never, true));
    else {
      const other = titles.find((item) => String(item._id) === id);
      if (other) mentions.push(mentionView(other as never, false));
    }
  });
  const leads = await leadMentions(req, mentionedLeadIds(note.links));
  return { ...note, checklist: syncChecklistWithSteps(note.checklist || [], mentions), mentions, leadMentions: leads };
}

/** Uma nota pronta para a tela de detalhe (nomes + demandas mencionadas). */
async function presentOne<T extends { ownerId: unknown; shares?: ShareLike[]; links?: LinksLike; checklist?: { done: boolean; taskId?: unknown; stepId?: unknown }[] }>(
  req: Request,
  note: T,
) {
  const [named] = await withNames([note]);
  return withMentions(req, named);
}

function notFound(res: Response, what = "Anotação") {
  res.status(404).json({ error: `${what} não encontrada.` });
}

export async function listGroups(req: Request, res: Response, next: NextFunction) {
  try {
    const data = await NoteGroup.find({ ownerId: req.user!._id }).sort({ order: 1, createdAt: 1 }).lean();
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function createGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const name = String(req.body.name || "").trim();
    if (!name) {
      res.status(400).json({ error: "Informe o nome do grupo." });
      return;
    }
    const last = await NoteGroup.findOne({ ownerId: req.user!._id }).sort({ order: -1 }).lean();
    const doc = await NoteGroup.create({ ownerId: req.user!._id, name, order: (last?.order ?? -1) + 1 });
    res.status(201).json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function updateGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await NoteGroup.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!doc) return notFound(res, "Grupo");
    if (typeof req.body.name === "string" && req.body.name.trim()) doc.name = req.body.name.trim();
    await doc.save();
    res.json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

/** Excluir um grupo não apaga as anotações: elas passam para "sem grupo". */
export async function deleteGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await NoteGroup.findOneAndDelete({ _id: req.params.id, ownerId: req.user!._id });
    if (!doc) return notFound(res, "Grupo");
    await Note.updateMany({ ownerId: req.user!._id, groupId: doc._id }, { $unset: { groupId: 1 } });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

const isOrgAdmin = (req: Request) => req.access?.role === "admin";

/**
 * Filtro de quem enxerga a nota: quem escreveu, quem recebeu compartilhamento individual
 * e, para as notas com `shared`, os membros do espaço (admins: todos os espaços).
 */
export async function visibleTo(req: Request) {
  const userId = req.user!._id;
  const spaces = isOrgAdmin(req) ? [] : await memberSpaceIds(userId);
  return noteVisibilityFilter(userId, spaces, isOrgAdmin(req));
}

/** Filtros opcionais da listagem: ?spaceId= (ou "none"), ?kind=, ?q= (título e texto). */
function listFilters(query: Request["query"]) {
  const filter: Record<string, unknown> = {};
  const spaceId = String(query.spaceId || "");
  if (spaceId === "none") filter.spaceId = { $in: [null] };
  else if (isValidObjectId(spaceId)) filter.spaceId = spaceId;
  if (query.kind === "nota") filter.kind = { $in: ["nota", null] };
  if (query.kind === "parecer") filter.kind = "parecer";
  if (query.kind === "documento") filter.kind = "documento";
  if (query.shared === "1") filter.shared = true;
  const and = historyFilter(query as Record<string, unknown>);
  const q = String(query.q || "").trim().slice(0, 100);
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    and.push({ $or: [{ title: pattern }, { content: pattern }] });
  }
  if (and.length) filter.$and = and;
  return filter;
}

/**
 * Minhas notas, as compartilhadas comigo e as dos meus espaços.
 * Filtros: ?spaceId= ?kind= ?q= ?shared=1 ?authorId= ?from= ?to= ?projectId= ?contactId= ?leadId= ?taskId=
 * ?checklist=completo|incompleto. ?sort=recent (mais novas primeiro) e ?limit= (até 200) para o mural e o histórico.
 */
export async function listNotes(req: Request, res: Response, next: NextFunction) {
  try {
    const recent = req.query.sort === "recent";
    const limit = Math.min(200, Math.max(0, Math.floor(Number(req.query.limit) || 0)));
    // O filtro de visibilidade é um $or: junta com os demais por $and para não sobrescrever.
    const { $and: extra = [], ...rest } = listFilters(req.query) as Record<string, unknown> & { $and?: Record<string, unknown>[] };
    const visible = await visibleTo(req);
    // ?before=<data ISO> pagina o mural ("Carregar mais"): só as criadas antes da última exibida.
    const before = typeof req.query.before === "string" ? new Date(req.query.before) : null;
    if (before && !Number.isNaN(before.getTime())) extra.push({ createdAt: { $lt: before } });
    let query = Note.find({ ...rest, $and: [visible, ...extra] })
      .sort(recent ? { createdAt: -1 } : { order: 1, updatedAt: -1 });
    if (recent) query = query.select("-demands");
    if (limit) query = query.limit(limit);
    const notes = await query.lean();
    res.json({ data: await withNames(notes) });
  } catch (error) {
    next(error);
  }
}

/** GET /notes/today?spaceId= — notas criadas hoje (horário de Brasília) que a pessoa vê, mais novas primeiro. */
export async function listTodayNotes(req: Request, res: Response, next: NextFunction) {
  try {
    const notes = await Note.find({ ...(await visibleTo(req)), ...listFilters({ spaceId: req.query.spaceId }), createdAt: { $gte: startOfTodayBR() } })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({ data: await withNames(notes) });
  } catch (error) {
    next(error);
  }
}

export async function getNote(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res);
    const doc = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) }).lean();
    if (!doc) return notFound(res);
    res.json({ data: await presentOne(req, doc) });
  } catch (error) {
    next(error);
  }
}

/**
 * Espaço válido para a pessoa colocar uma página: admin ou membro que "Pode editar" (quem é Só leitura
 * não cria páginas nem publica no mural do espaço). Vazio = sem espaço; null = não pode.
 */
async function allowedSpaceId(req: Request, value: unknown) {
  if (!value || !isValidObjectId(value)) return undefined;
  const space = await NoteSpace.findById(value).select("memberIds viewerIds").lean();
  if (!space || !canWriteInSpace(space, req.user!._id, isOrgAdmin(req))) return null;
  return space._id;
}

const READ_ONLY_SPACE = "Você não participa deste espaço ou tem acesso só de leitura nele.";

const NOTE_KINDS = ["nota", "parecer", "documento"] as const;
const kindOf = (value: unknown) => (NOTE_KINDS.includes(value as (typeof NOTE_KINDS)[number]) ? (value as (typeof NOTE_KINDS)[number]) : "nota");

async function ownedGroupId(req: Request, value: unknown) {
  if (!value || !isValidObjectId(value)) return undefined;
  const group = await NoteGroup.exists({ _id: value, ownerId: req.user!._id });
  return group ? group._id : undefined;
}

export async function createNote(req: Request, res: Response, next: NextFunction) {
  try {
    const groupId = await ownedGroupId(req, req.body.groupId);
    const spaceId = await allowedSpaceId(req, req.body.spaceId);
    if (spaceId === null) {
      res.status(403).json({ error: READ_ONLY_SPACE });
      return;
    }
    const kind = kindOf(req.body.kind);
    const links = sanitizeLinks(req.body.links);
    if (links.taskIds) links.taskIds = await accessibleTaskIds(req, links.taskIds);
    if (links.leadIds) links.leadIds = await accessibleLeadIds(req, links.leadIds);
    const syncSteps = req.body.syncSteps !== false;
    const doc = await Note.create({
      ownerId: req.user!._id,
      groupId,
      kind,
      spaceId,
      shared: Boolean(spaceId) && req.body.shared === true,
      checklist: sanitizeChecklist(req.body.checklist),
      syncSteps,
      review: sanitizeReview(req.body.review),
      links,
      attachments: sanitizeAttachments(req.body.attachments),
      title: String(req.body.title || (kind === "parecer" ? "Novo parecer" : kind === "documento" ? "Novo documento" : "Nova página")).trim() || "Sem título",
      content: String(req.body.content || ""),
      refs: parseRefs(String(req.body.content || "")),
      order: -Date.now(),
    });
    const stepSync = await syncNoteSteps(req, {
      before: [],
      after: doc.kind === "parecer" ? (doc.checklist as SyncChecklistItem[]) : [],
      beforeTaskIds: [],
      afterTaskIds: mentionedTaskIds(doc.links as LinksLike),
      wasEnabled: syncSteps,
      enabled: syncSteps,
    });
    await notifyNoteActivity(req, null, doc.toObject());
    res.status(201).json({ data: { ...(await presentOne(req, doc.toJSON())), stepSync } });
  } catch (error) {
    next(error);
  }
}

/**
 * PATCH /notes/:id { title?, content?, rev?, kind?, checklist?, review?, links?, attachments?, spaceId?, shared? }
 * Texto e classificação: dono ou compartilhada com "edit". Espaço e interruptor de compartilhar: só o dono.
 * Com `rev` (a revisão que o editor abriu), recusa com 409 se outra pessoa salvou o texto antes.
 */
export async function updateNote(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = String(req.user!._id);
    if (!isValidObjectId(req.params.id)) return notFound(res);
    const doc = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) }).lean();
    if (!doc) return notFound(res);
    const isOwner = String(doc.ownerId) === userId;
    const editable = isOrgAdmin(req) || !doc.shared || !doc.spaceId ? [] : await editableSpaceIds(userId);
    if (!canEditNote(doc, userId, editable, isOrgAdmin(req))) {
      res.status(403).json({ error: "Você só pode visualizar esta página." });
      return;
    }
    const body = req.body || {};
    const set: Record<string, unknown> = {};
    if (typeof body.title === "string") set.title = body.title.trim() || "Sem título";
    if (typeof body.content === "string") {
      set.content = body.content;
      set.refs = parseRefs(body.content);
    }
    const textChanged = Object.keys(set).length > 0;
    if (NOTE_KINDS.includes(body.kind)) set.kind = body.kind;
    if (body.checklist !== undefined) set.checklist = sanitizeChecklist(body.checklist);
    if (typeof body.syncSteps === "boolean") set.syncSteps = body.syncSteps;
    if (body.review !== undefined) set.review = sanitizeReview(body.review);
    if (body.links !== undefined) {
      const links = sanitizeLinks(body.links);
      // Só entra demanda que a pessoa acessa; as que já estavam (mencionadas por outra pessoa) ficam.
      if (links.taskIds) links.taskIds = await accessibleTaskIds(req, links.taskIds, mentionedTaskIds(doc.links as LinksLike));
      if (links.leadIds) links.leadIds = await accessibleLeadIds(req, links.leadIds, mentionedLeadIds(doc.links as LinksLike));
      set.links = links;
    }
    if (body.attachments !== undefined) set.attachments = sanitizeAttachments(body.attachments);
    const unset: Record<string, 1> = {};
    if (body.spaceId !== undefined || body.shared !== undefined) {
      if (!isOwner) {
        res.status(403).json({ error: "Só quem escreveu a nota muda o espaço e o compartilhamento." });
        return;
      }
      let spaceId = doc.spaceId;
      if (body.spaceId !== undefined) {
        const next = await allowedSpaceId(req, body.spaceId);
        if (next === null) {
          res.status(403).json({ error: READ_ONLY_SPACE });
          return;
        }
        spaceId = next;
        if (next) set.spaceId = next;
        else unset.spaceId = 1;
      }
      const shared = body.shared !== undefined ? body.shared === true : Boolean(doc.shared);
      // Ligar o compartilhamento publica no espaço: quem é Só leitura nele não publica.
      if (shared && !doc.shared && spaceId && body.spaceId === undefined && (await allowedSpaceId(req, spaceId)) === null) {
        res.status(403).json({ error: READ_ONLY_SPACE });
        return;
      }
      // Sem espaço não há com quem compartilhar.
      set.shared = Boolean(spaceId) && shared;
    }
    if (!Object.keys(set).length && !Object.keys(unset).length) {
      res.json({ data: await presentOne(req, doc) });
      return;
    }
    const filter: Record<string, unknown> = { _id: doc._id };
    if (textChanged && body.rev !== undefined) {
      const rev = Number(body.rev);
      // Anotações antigas não têm `rev`: valem como revisão 0.
      filter.rev = rev > 0 ? rev : { $in: [0, null] };
    }
    const update: Record<string, unknown> = { $set: set };
    if (Object.keys(unset).length) update.$unset = unset;
    // Só o texto conta revisão: mudar a classificação não derruba quem está escrevendo.
    if (textChanged) update.$inc = { rev: 1 };
    const saved = await Note.findOneAndUpdate(filter, update, { returnDocument: "after" }).lean();
    if (!saved) {
      const current = await Note.findById(doc._id).lean();
      const [data] = current ? await withNames([current]) : [null];
      res.status(409).json({ error: "Esta nota foi alterada por outra pessoa — recarregue.", data });
      return;
    }
    await notifyNoteActivity(req, doc, saved);
    // Checklist, menções ou interruptor mudaram: leva as marcações para as etapas das demandas.
    let stepSync: StepSyncReport | undefined;
    if ("checklist" in set || "links" in set || "syncSteps" in set || "kind" in set) {
      const isParecer = (k: unknown) => k === "parecer";
      stepSync = await syncNoteSteps(req, {
        before: isParecer(doc.kind) ? ((doc.checklist || []) as SyncChecklistItem[]) : [],
        after: isParecer(saved.kind) ? ((saved.checklist || []) as SyncChecklistItem[]) : [],
        beforeTaskIds: mentionedTaskIds(doc.links as LinksLike),
        afterTaskIds: mentionedTaskIds(saved.links as LinksLike),
        wasEnabled: doc.syncSteps !== false,
        enabled: saved.syncSteps !== false,
      });
    }
    res.json({ data: { ...(await presentOne(req, saved)), ...(stepSync ? { stepSync } : {}) } });
  } catch (error) {
    next(error);
  }
}

interface StepSyncReport {
  /** Demandas em que alguma etapa foi marcada, desmarcada ou criada. */
  updated: { _id: string; title: string; changed: number; created: number }[];
  /** Demandas mencionadas que a pessoa não pode alterar (ficaram como estavam). */
  skipped: { _id: string; title: string }[];
}

/**
 * Aplica o checklist do parecer nas etapas das demandas mencionadas (ver lib/noteStepSync).
 * Usa a mesma checagem de acesso das rotas de etapas (findAccessibleTask): quem não acessa a
 * demanda é pulado sem erro e aparece em `skipped`.
 */
async function syncNoteSteps(req: Request, input: Parameters<typeof planStepSync>[0]): Promise<StepSyncReport> {
  const report: StepSyncReport = { updated: [], skipped: [] };
  const plan = planStepSync(input);
  const actor = { _id: req.user!._id, name: req.user!.name };
  for (const [taskId, ops] of plan) {
    const task = await findTaskForNote(req, taskId);
    if (!task) {
      const other = await Task.findById(taskId).select("title").lean();
      if (other) report.skipped.push({ _id: taskId, title: other.title || "" });
      continue;
    }
    const diff = diffSteps(task.steps.map((step) => ({ text: step.text, done: step.done })), ops, MAX_STEPS);
    if (!hasStepChanges(diff)) continue;
    for (const update of diff.updates) applyStepChange(task.steps[update.index], { done: update.done }, actor);
    for (const create of diff.creates) {
      task.steps.push({ text: create.text, done: false });
      if (create.done) applyStepChange(task.steps[task.steps.length - 1], { done: true }, actor);
    }
    await task.save();
    report.updated.push({ _id: taskId, title: task.title, changed: diff.updates.length, created: diff.creates.length });
  }
  return report;
}

/** GET /notes/leads?q= — negociações em aberto para mencionar (alcance do CRM da pessoa). */
export async function searchNoteLeads(req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: await searchOpenLeads(req, String(req.query.q || "")) });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /notes/:id — quem escreveu exclui a sua; numa página publicada num espaço, quem administra
 * o espaço (admin da empresa ou quem criou o espaço) também exclui a de outra pessoa.
 */
export async function deleteNote(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res);
    const doc = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) })
      .select("ownerId shared spaceId")
      .lean();
    if (!doc) return notFound(res);
    const space = doc.shared && doc.spaceId ? await NoteSpace.findById(doc.spaceId).select("createdBy").lean() : null;
    if (!canDeleteNote(doc, req.user!._id, space, isOrgAdmin(req))) {
      res.status(403).json({ error: "Só quem escreveu a página ou quem administra o espaço pode excluí-la." });
      return;
    }
    await Note.deleteOne({ _id: doc._id });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/** PUT /notes/:id/group { groupId } — arrastar para outro grupo (vazio = sem grupo). */
export async function moveNote(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await Note.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!doc) return notFound(res);
    const groupId = await ownedGroupId(req, req.body.groupId);
    if (req.body.groupId && !groupId) return notFound(res, "Grupo");
    doc.groupId = groupId;
    doc.order = -Date.now();
    await doc.save();
    const [data] = await withNames([doc.toJSON()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** POST /notes/:id/share { userId, permission } — adiciona ou troca a permissão de alguém da empresa. */
export async function shareNote(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await Note.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!doc) return notFound(res);
    const userId = String(req.body.userId || "");
    const orgId = req.access!.org._id;
    const valid =
      isValidObjectId(userId) &&
      userId !== String(req.user!._id) &&
      (await User.exists({ _id: userId, ...(await orgPeopleFilter(orgId)) }));
    if (!valid) {
      res.status(400).json({ error: "Escolha um usuário válido." });
      return;
    }
    const permission = permissionOf(req.body.permission);
    const share = doc.shares.find((item) => String(item.userId) === userId);
    if (share) share.permission = permission;
    else doc.shares.push({ userId: userId as never, permission });
    doc.markModified("shares");
    await doc.save();
    // Avisa só quando a pessoa ganha acesso (não a cada troca de permissão).
    if (!share) {
      await notify([userId], {
        type: "note_shared",
        title: `${req.user!.name} compartilhou uma anotação com você`,
        body: `"${doc.title || "Sem título"}" · ${permission === "edit" ? "você pode editar" : "somente leitura"}`,
        link: `/anotacoes/${String(doc._id)}`,
      });
    }
    const [data] = await withNames([doc.toJSON()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function unshareNote(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await Note.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!doc) return notFound(res);
    doc.shares = doc.shares.filter((share) => String(share.userId) !== req.params.userId);
    await doc.save();
    const [data] = await withNames([doc.toJSON()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/* ---------- Avisos das notas (publicação no espaço e menções "@") ---------- */

interface NoteActivityLike {
  _id: unknown;
  ownerId: unknown;
  kind?: string;
  title?: string;
  content?: string;
  spaceId?: unknown;
  shared?: boolean;
  shares?: { userId: unknown }[];
  refs?: { type: string; id: unknown }[];
}

/**
 * Depois de criar/salvar: avisa o espaço quando a nota passa a ficar visível nele (membros, quem
 * criou o espaço e admins; desligável em "Notas e pareceres dos espaços") e avisa quem foi
 * mencionado com "@" e consegue abrir a nota (desligável em "Menções"). Quem escreveu não é avisado.
 */
async function notifyNoteActivity(req: Request, before: NoteActivityLike | null, after: NoteActivityLike) {
  try {
    const actor = req.user!;
    const published = becamePublished(before as never, after as never);
    const space = after.spaceId ? await NoteSpace.findById(after.spaceId).select("name memberIds createdBy").lean() : null;
    const admins = await orgAdmins();
    const what = after.kind === "parecer" ? "um parecer" : after.kind === "documento" ? "um documento" : "uma nota";
    const link = `/anotacoes/${String(after._id)}`;
    // Quem pode abrir a nota: dono, compartilhados e, se publicada no espaço, membros e admins.
    const viewers = new Set([String(after.ownerId), ...(after.shares || []).map((share) => String(share.userId))]);
    if (after.shared && space) for (const id of [...(space.memberIds || []).map(String), ...admins]) viewers.add(id);
    // Menção nova; ao publicar, também quem já estava mencionado (antes não via a nota).
    const candidates = published ? mentionedUserIds(after.refs || []) : newlyMentioned(before?.refs || [], after.refs || []);
    const mentioned = mentionRecipients(candidates, actor._id, (id) => viewers.has(id));
    if (mentioned.length) {
      await notify(mentioned, {
        type: "note_mention",
        title: `${actor.name} mencionou você em ${what}`,
        body: `"${after.title || "Sem título"}"${after.content ? ` · ${plainText(after.content, 100)}` : ""}`,
        link,
        pref: "mentions",
        // Nota publicada no espaço: respeita a aba "Avisos" do espaço (Só menções conta aqui).
        space: after.shared && space ? { id: space._id, category: noteSpaceKind(after, !published), mention: true } : undefined,
      });
    }
    // Página já publicada que mudou de texto: "Páginas editadas" (padrão: só menções).
    if (!published && space && after.shared && before?.shared && contentChanged(before, after)) await notifyPageEdited(req, after, space, mentioned);
    if (!published || !space) return;
    await notify(spaceRecipients(space, admins, actor._id, mentioned), {
      type: "note_published",
      title: `${actor.name} publicou ${what} no ${space.name}`,
      body: after.title || "Sem título",
      link,
      pref: "notesActivity",
      space: { id: space._id, category: noteSpaceKind(after), chatText: `📄 ${actor.name} publicou ${what}: ${after.title || "Sem título"}` },
    });
  } catch (error) {
    console.error("[avisos das notas]", error instanceof Error ? error.message : error);
  }
}

/* ---------- Histórico no registro (contato, empresa, projeto, negociação) ---------- */

const RELATED_TYPES = REF_TYPES.filter((type) => type !== "user") as Exclude<RefType, "user">[];

/** Registros ligados ao contato/empresa/projeto/negociação (para achar também as notas deles). */
async function relatedIds(type: Exclude<RefType, "user">, id: Types.ObjectId): Promise<RelatedIds> {
  const ids = async (query: Promise<{ _id: unknown }[]>) => (await query).map((item) => new Types.ObjectId(String(item._id)));
  if (type === "contact") {
    const [leadIds, projectIds] = await Promise.all([
      ids(Lead.find({ contactId: id }).select("_id").limit(500).lean()),
      ids(Project.find({ contactId: id }).select("_id").limit(500).lean()),
    ]);
    return { id, leadIds, projectIds };
  }
  if (type === "company") {
    const [contactIds, leadIds, projectIds] = await Promise.all([
      ids(Contact.find({ $or: [{ companyId: id }, { companyIds: id }] }).select("_id").limit(500).lean()),
      ids(Lead.find({ companyId: id }).select("_id").limit(500).lean()),
      ids(Project.find({ companyId: id }).select("_id").limit(500).lean()),
    ]);
    return { id, contactIds, leadIds, projectIds };
  }
  if (type === "project") {
    const taskIds = await ids(Task.find({ projectId: id }).select("_id").limit(3000).lean());
    return { id, taskIds };
  }
  return { id };
}

/** Como a nota se liga ao registro: vínculo direto, menção "@" no texto ou por um registro ligado. */
function relationOf(note: { links?: LinksLike; refs?: { id: unknown }[] }, id: string) {
  const links = note.links || {};
  if ([links.contactId, links.projectId, links.leadId, ...(links.leadIds || [])].some((value) => value && String(value) === id)) return "vinculo";
  if ((note.refs || []).some((ref) => String(ref.id) === id)) return "mencao";
  return "relacionado";
}

/**
 * GET /notes/related?type=contact|company|project|lead&id= — notas e pareceres (e mensagens das conversas)
 * que vinculam ou mencionam o registro, que a pessoa pode ver. Mais novos primeiro.
 */
export async function listRelatedNotes(req: Request, res: Response, next: NextFunction) {
  try {
    const type = String(req.query.type || "") as Exclude<RefType, "user">;
    const id = String(req.query.id || "");
    if (!RELATED_TYPES.includes(type) || !isValidObjectId(id)) {
      res.status(400).json({ error: "Informe o registro." });
      return;
    }
    const related = await relatedIds(type, new Types.ObjectId(id));
    const visible = await visibleTo(req);
    const notes = await Note.find({ $and: [visible, relatedNotesFilter(type, related)] })
      .select("-demands")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    // Mensagens das conversas que mencionam o registro (só dos espaços que a pessoa acessa).
    const refIds = [related.id, ...(related.contactIds || []), ...(related.projectIds || [])];
    const spaceFilter = isOrgAdmin(req) ? {} : { spaceId: { $in: await memberSpaceIds(req.user!._id) } };
    const messages = await SpaceMessage.find({ ...spaceFilter, kind: "message", "refs.id": { $in: refIds } }).sort({ createdAt: -1 }).limit(30).lean();
    const [authors, spaces] = await Promise.all([
      User.find({ _id: { $in: [...new Set(messages.map((message) => String(message.authorId)))] } }).select("name").lean(),
      NoteSpace.find({ _id: { $in: [...new Set(messages.map((message) => String(message.spaceId)))] } }).select("name").lean(),
    ]);
    const named = await withNames(notes);
    res.json({
      data: {
        notes: named.map((note) => ({ ...note, relation: relationOf(note, id), isAta: Boolean((note as { demandsExtractedAt?: Date }).demandsExtractedAt) })),
        messages: messages.map((message) => ({
          _id: String(message._id),
          spaceId: String(message.spaceId),
          spaceName: spaces.find((space) => String(space._id) === String(message.spaceId))?.name || "",
          authorName: authors.find((user) => String(user._id) === String(message.authorId))?.name || "",
          text: message.text,
          createdAt: message.createdAt,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
}

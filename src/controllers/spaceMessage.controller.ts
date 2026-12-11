import type { NextFunction, Request, Response } from "express";
import { Types, isValidObjectId } from "mongoose";
import Notification from "../models/Notification";
import NoteSpace from "../models/NoteSpace";
import Project from "../models/Project";
import SpaceMessage from "../models/SpaceMessage";
import User from "../models/User";
import { completionSpaceOf } from "../lib/demandCompletion";
import { mentionRecipients, spaceRecipients } from "../lib/noteActivity";
import { mentionedUserIds, parseRefs, plainText } from "../lib/noteRefs";
import { canWriteInSpace } from "../lib/noteSpaces";
import { notify, orgAdmins } from "../lib/notifications";
import { projectScope } from "../lib/projectAccess";

/*
 * "Conversa" de cada espaço de notas: mensagens curtas, sem título, em formato chat.
 * Quem participa do espaço (e os admins) lê e escreve. O front consulta a cada ~10 s com ?after=.
 * Avisos: menção "@usuário" avisa a pessoa direto; as demais mensagens avisam o espaço
 * (um aviso não lido por espaço — não empilha um por mensagem).
 */

const isOrgAdmin = (req: Request) => req.access?.role === "admin";
const PAGE = 50;

/** Espaço que a pessoa acessa (membro ou admin). */
async function accessibleSpace(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  const filter: Record<string, unknown> = { _id: req.params.id };
  if (!isOrgAdmin(req)) filter.memberIds = req.user!._id;
  return NoteSpace.findOne(filter).select("name memberIds viewerIds createdBy mode").lean();
}

export const spaceChatLink = (spaceId: unknown) => `/anotacoes?espaco=${String(spaceId)}&aba=conversa`;

async function present<T extends { authorId?: unknown }>(messages: T[]) {
  const ids = [...new Set(messages.map((message) => String(message.authorId || "")).filter(Boolean))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }).select("name avatarUrl").lean() : [];
  const byId = new Map(users.map((user) => [String(user._id), user]));
  return messages.map((message) => {
    const author = message.authorId ? byId.get(String(message.authorId)) : undefined;
    return { ...message, authorName: author?.name || "", authorAvatar: author?.avatarUrl || "" };
  });
}

/**
 * GET /note-spaces/:id/messages — as últimas 50 (mais antiga primeiro).
 * ?after=<ISO> só as novas (polling); ?before=<ISO> as anteriores ("Carregar mais").
 */
export async function listMessages(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) {
      res.status(404).json({ error: "Espaço não encontrado." });
      return;
    }
    const filter: Record<string, unknown> = { spaceId: space._id };
    const after = typeof req.query.after === "string" ? new Date(req.query.after) : null;
    const before = typeof req.query.before === "string" ? new Date(req.query.before) : null;
    if (after && !Number.isNaN(after.getTime())) filter.createdAt = { $gt: after };
    else if (before && !Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
    const list = await SpaceMessage.find(filter).sort({ createdAt: -1 }).limit(PAGE).lean();
    res.json({ data: await present(list.reverse()) });
  } catch (error) {
    next(error);
  }
}

/** POST /note-spaces/:id/messages { text } */
export async function postMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    if (!space) {
      res.status(404).json({ error: "Espaço não encontrado." });
      return;
    }
    // Só leitura: lê a conversa, mas não escreve.
    if (!canWriteInSpace(space, req.user!._id, isOrgAdmin(req))) {
      res.status(403).json({ error: "Você tem acesso só de leitura neste espaço." });
      return;
    }
    const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 4000) : "";
    if (!text) {
      res.status(400).json({ error: "Escreva a mensagem." });
      return;
    }
    const doc = await SpaceMessage.create({ spaceId: space._id, authorId: req.user!._id, kind: "message", text, refs: parseRefs(text) });
    await notifyMessage(req, space, doc.toObject());
    const [data] = await present([doc.toObject()]);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

async function notifyMessage(req: Request, space: { _id: unknown; name: string; memberIds?: unknown[]; createdBy?: unknown }, message: { text: string; refs: { type: string; id: unknown }[] }) {
  const actor = req.user!;
  const admins = await orgAdmins();
  const canSee = new Set([...(space.memberIds || []).map(String), ...admins]);
  const mentioned = mentionRecipients(mentionedUserIds(message.refs), actor._id, (id) => canSee.has(id));
  const link = spaceChatLink(space._id);
  const body = plainText(message.text);
  if (mentioned.length) {
    await notify(mentioned, { type: "space_mention", title: `${actor.name} mencionou você na conversa do ${space.name}`, body, link, pref: "mentions", space: { id: space._id, category: "chat", mention: true } });
  }
  const others = spaceRecipients(space as never, admins, actor._id, mentioned);
  if (!others.length) return;
  // Um aviso não lido por espaço: quem ainda não abriu o anterior não recebe outro.
  const pending = await Notification.find({ userId: { $in: others }, type: "space_message", link, readAt: { $exists: false } }).select("userId").lean();
  const skip = new Set(pending.map((item) => String(item.userId)));
  await notify(
    others.filter((id) => !skip.has(id)),
    { type: "space_message", title: `Nova mensagem no ${space.name}`, body: `${actor.name}: ${body}`, link, pref: "spaceChat", space: { id: space._id, category: "chat" } },
  );
}

/** DELETE /note-spaces/:id/messages/:messageId — quem escreveu ou admin (as automáticas, só admin). */
export async function deleteMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const space = await accessibleSpace(req);
    const message = space && isValidObjectId(req.params.messageId) ? await SpaceMessage.findOne({ _id: req.params.messageId, spaceId: space._id }) : null;
    if (!message) {
      res.status(404).json({ error: "Mensagem não encontrada." });
      return;
    }
    const mine = message.authorId && String(message.authorId) === String(req.user!._id);
    if (!mine && !isOrgAdmin(req)) {
      res.status(403).json({ error: "Só quem escreveu pode apagar a mensagem." });
      return;
    }
    await message.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/* ---------- Projeto: "Avisar conclusões no espaço" ---------- */

async function findProject(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  return Project.findOne({ _id: req.params.id, ...projectScope(req) }).select("completionSpaceId completionSpaceOff");
}

/** GET /projects/:id/completion-space — { spaceId (o efetivo), spaceName, mode: "default" | "custom" | "off" } */
export async function getCompletionSpace(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const space = await completionSpaceOf(project);
    const mode = project.completionSpaceOff ? "off" : project.completionSpaceId ? "custom" : "default";
    res.json({ data: { spaceId: space ? String(space._id) : "", spaceName: space?.name || "", mode } });
  } catch (error) {
    next(error);
  }
}

/** PUT /projects/:id/completion-space { spaceId: <id> | "" (padrão: Produção) | "none" (não avisar) } */
export async function setCompletionSpace(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) {
      res.status(404).json({ error: "Projeto não encontrado." });
      return;
    }
    const value = String(req.body?.spaceId ?? "");
    let update: Record<string, unknown>;
    if (value === "none") update = { $set: { completionSpaceOff: true }, $unset: { completionSpaceId: 1 } };
    else if (!value) update = { $set: { completionSpaceOff: false }, $unset: { completionSpaceId: 1 } };
    else {
      if (!isValidObjectId(value) || !(await NoteSpace.exists({ _id: value }))) {
        res.status(400).json({ error: "Espaço inválido." });
        return;
      }
      update = { $set: { completionSpaceOff: false, completionSpaceId: new Types.ObjectId(value) } };
    }
    // Direto no banco: não passa pelas regras de salvar o projeto inteiro.
    await Project.updateOne({ _id: project._id }, update, { timestamps: false });
    req.params.id = String(project._id);
    await getCompletionSpace(req, res, next);
  } catch (error) {
    next(error);
  }
}

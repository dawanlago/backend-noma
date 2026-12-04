import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import Note from "../models/Note";
import NoteSpace from "../models/NoteSpace";
import User from "../models/User";
import { canManageSpace, ensureDefaultSpaces, notesMembersOf } from "../lib/noteSpaces";

/*
 * Espaços de notas (grupos de pessoas). Cada empresa tem "Espaço Produção" e "Espaço Comercial",
 * criados no primeiro acesso com todos os usuários ativos que usam as anotações. Qualquer pessoa
 * com acesso às anotações cria um espaço; o nome e os membros são geridos por quem criou ou por admins.
 * A pessoa vê os espaços de que participa (admins veem todos).
 */

const isOrgAdmin = (req: Request) => req.access?.role === "admin";

async function withMembers<T extends { memberIds?: unknown[]; createdBy?: unknown }>(req: Request, spaces: T[]) {
  const ids = [...new Set(spaces.flatMap((space) => (space.memberIds || []).map(String)))];
  const users = await User.find({ _id: { $in: ids } }).select("name avatarUrl").lean();
  const byId = new Map(users.map((user) => [String(user._id), user]));
  return spaces.map((space) => {
    const memberIds = (space.memberIds || []).map(String);
    return {
      ...space,
      memberIds,
      members: memberIds.map((id) => ({ _id: id, name: byId.get(id)?.name || "", avatarUrl: byId.get(id)?.avatarUrl || "" })),
      isMember: memberIds.includes(String(req.user!._id)),
      canManage: canManageSpace(space, req.user!._id, isOrgAdmin(req)),
    };
  });
}

/** Mantém só usuários ativos da empresa atual. */
async function validMembers(req: Request, value: unknown) {
  if (!Array.isArray(value)) return [];
  const ids = [...new Set(value.map(String).filter((id) => isValidObjectId(id)))];
  if (!ids.length) return [];
  const orgId = req.access!.org._id;
  const users = await User.find({ _id: { $in: ids }, isActive: { $ne: false }, $or: [{ "memberships.orgId": orgId }, { isSuperAdmin: true }] })
    .select("_id")
    .lean();
  return users.map((user) => user._id);
}

export async function listSpaces(req: Request, res: Response, next: NextFunction) {
  try {
    await ensureDefaultSpaces(req.access!.org._id);
    const filter = isOrgAdmin(req) ? {} : { memberIds: req.user!._id };
    const spaces = await NoteSpace.find(filter).sort({ order: 1, createdAt: 1 }).lean();
    res.json({ data: await withMembers(req, spaces) });
  } catch (error) {
    next(error);
  }
}

/** POST /note-spaces { name, memberIds? } — sem membros, entra quem criou (e sempre entra quem criou). */
export async function createSpace(req: Request, res: Response, next: NextFunction) {
  try {
    const name = String(req.body?.name || "").trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: "Informe o nome do espaço." });
      return;
    }
    const members = await validMembers(req, req.body?.memberIds);
    const me = req.user!._id;
    if (!members.some((id) => String(id) === String(me))) members.unshift(me);
    const last = await NoteSpace.findOne().sort({ order: -1 }).select("order").lean();
    const doc = await NoteSpace.create({ name, memberIds: members, createdBy: me, order: (last?.order ?? 1) + 1 });
    const [data] = await withMembers(req, [doc.toJSON()]);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/** PATCH /note-spaces/:id { name?, memberIds? } — admin ou quem criou. */
export async function updateSpace(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Espaço não encontrado." });
      return;
    }
    const doc = await NoteSpace.findById(req.params.id);
    if (!doc) {
      res.status(404).json({ error: "Espaço não encontrado." });
      return;
    }
    if (!canManageSpace(doc, req.user!._id, isOrgAdmin(req))) {
      res.status(403).json({ error: "Só quem criou o espaço ou um administrador pode alterá-lo." });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    if (name) doc.name = name;
    if (Array.isArray(req.body?.memberIds)) doc.memberIds = await validMembers(req, req.body.memberIds);
    if (req.body?.resetMembers === true && doc.mode) doc.memberIds = await notesMembersOf(req.access!.org._id);
    await doc.save();
    // Espaço padrão: quem foi adicionado à mão também conta como "já considerado".
    if (doc.mode) await NoteSpace.updateOne({ _id: doc._id }, { $addToSet: { knownIds: { $each: doc.memberIds } } });
    const [data] = await withMembers(req, [doc.toJSON()]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

/** DELETE /note-spaces/:id — os espaços padrão não saem; as notas do espaço ficam sem espaço (e deixam de ser compartilhadas). */
export async function deleteSpace(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = isValidObjectId(req.params.id) ? await NoteSpace.findById(req.params.id) : null;
    if (!doc) {
      res.status(404).json({ error: "Espaço não encontrado." });
      return;
    }
    if (doc.mode) {
      res.status(400).json({ error: "Os espaços padrão não podem ser excluídos." });
      return;
    }
    if (!canManageSpace(doc, req.user!._id, isOrgAdmin(req))) {
      res.status(403).json({ error: "Só quem criou o espaço ou um administrador pode excluí-lo." });
      return;
    }
    await Note.updateMany({ spaceId: doc._id }, { $unset: { spaceId: 1 }, $set: { shared: false } });
    await doc.deleteOne();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

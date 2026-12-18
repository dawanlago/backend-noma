import type { NextFunction, Request, Response } from "express";
import { Types, isValidObjectId } from "mongoose";
import { isAllowedOrigin } from "../config/cors";
import { env } from "../config/env";
import { emailConfigured, sendMail } from "../lib/email";
import { notify } from "../lib/notifications";
import { notifySpaceMembership } from "../lib/alerts/spaceEvents";
import Note from "../models/Note";
import NoteSpace, { type INoteSpace } from "../models/NoteSpace";
import User from "../models/User";
import {
  acceptSpaceInvites,
  canManageSpace,
  canWriteInSpace,
  ensureDefaultSpaces,
  isValidInviteEmail,
  notesMembersOf,
  spaceRoleOf,
} from "../lib/noteSpaces";
import { orgPeopleFilter } from "../lib/orgPeople";

/*
 * Espaços (antigas "Anotações"): grupos de pessoas com páginas, mural e conversa.
 * Cada empresa tem "Espaço Produção" e "Espaço Comercial", criados no primeiro acesso com todos os
 * usuários ativos que usam as anotações. Qualquer pessoa com acesso cria um espaço; ele começa só com
 * quem criou (os administradores da empresa estão em todo espaço, fixos). Nome e pessoas: quem criou ou admins.
 *
 * Papéis: Administrador (admin da empresa, fixo, não muda nem sai), Pode editar, Só leitura (`viewerIds`)
 * e Convite enviado (`invites`, e-mail sem usuário na empresa; entra como Só leitura ao chegar).
 * Só leitura vê páginas compartilhadas, mural e conversa, mas não cria/edita páginas, não publica no
 * mural nem escreve na conversa (o servidor recusa com 403).
 */

const isOrgAdmin = (req: Request) => req.access?.role === "admin";

type SpaceDoc = Pick<INoteSpace, "memberIds" | "viewerIds" | "createdBy"> & { _id: unknown; invites?: { _id?: unknown; email: string; createdAt?: Date }[] };

/** Administradores da empresa (com vínculo; os administradores gerais sem vínculo não aparecem na equipe). */
async function orgAdminUsers(req: Request) {
  const orgId = req.access!.org._id;
  return User.find({ isActive: { $ne: false }, memberships: { $elemMatch: { orgId, role: "admin" } } })
    .select("name avatarUrl email")
    .lean();
}

async function withMembers<T extends SpaceDoc>(req: Request, spaces: T[]) {
  const ids = [...new Set(spaces.flatMap((space) => (space.memberIds || []).map(String)))];
  const [users, admins] = await Promise.all([User.find({ _id: { $in: ids } }).select("name avatarUrl email").lean(), orgAdminUsers(req)]);
  const byId = new Map(users.map((user) => [String(user._id), user]));
  const adminIds = new Set(admins.map((user) => String(user._id)));
  const me = req.user!._id;
  return spaces.map((space) => {
    const memberIds = (space.memberIds || []).map(String);
    const viewerIds = (space.viewerIds || []).map(String).filter((id) => memberIds.includes(id));
    const person = (id: string) => ({ _id: id, name: byId.get(id)?.name || "", avatarUrl: byId.get(id)?.avatarUrl || "", email: byId.get(id)?.email || "" });
    const { invites, ...rest } = space;
    return {
      ...rest,
      memberIds,
      viewerIds,
      members: memberIds.map(person),
      /** Lista "Pessoas": administradores (fixos) primeiro, depois os membros com o papel. */
      people: [
        ...admins.map((user) => ({ _id: String(user._id), name: user.name, avatarUrl: user.avatarUrl || "", email: user.email || "", role: "admin" as const })),
        ...memberIds.filter((id) => !adminIds.has(id)).map((id) => ({ ...person(id), role: viewerIds.includes(id) ? ("viewer" as const) : ("editor" as const) })),
      ],
      invites: (invites || []).map((invite) => ({ _id: String(invite._id || ""), email: invite.email, createdAt: invite.createdAt })),
      isMember: memberIds.includes(String(me)),
      canManage: canManageSpace(space, me, isOrgAdmin(req)),
      myRole: spaceRoleOf(space, me, isOrgAdmin(req)),
      canWrite: canWriteInSpace(space, me, isOrgAdmin(req)),
    };
  });
}

/** Mantém só usuários ativos da empresa atual. */
async function validMembers(req: Request, value: unknown) {
  if (!Array.isArray(value)) return [];
  const ids = [...new Set(value.map(String).filter((id) => isValidObjectId(id)))];
  if (!ids.length) return [];
  const orgId = req.access!.org._id;
  const users = await User.find({ _id: { $in: ids }, isActive: { $ne: false }, ...(await orgPeopleFilter(orgId)) })
    .select("_id")
    .lean();
  return users.map((user) => user._id);
}

export async function listSpaces(req: Request, res: Response, next: NextFunction) {
  try {
    await ensureDefaultSpaces(req.access!.org._id);
    // Abrir os Espaços aceita os convites pendentes para o e-mail da pessoa.
    await acceptSpaceInvites(req.user!);
    const filter = isOrgAdmin(req) ? {} : { memberIds: req.user!._id };
    const spaces = await NoteSpace.find(filter).sort({ order: 1, createdAt: 1 }).lean();
    res.json({ data: await withMembers(req, spaces) });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /note-spaces { name, memberIds? } — começa só com quem criou (os admins estão em todo espaço).
 * `memberIds` continua aceito (telas antigas); quem criou entra sempre.
 */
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
    const [data] = await withMembers(req, [doc.toJSON() as never]);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

/** Espaço que a pessoa pode gerenciar (admin ou quem criou); responde 404/403 e devolve null se não. */
async function manageable(req: Request, res: Response) {
  const doc = isValidObjectId(req.params.id) ? await NoteSpace.findById(req.params.id).select("+knownIds") : null;
  if (!doc) {
    res.status(404).json({ error: "Espaço não encontrado." });
    return null;
  }
  if (!canManageSpace(doc, req.user!._id, isOrgAdmin(req))) {
    res.status(403).json({ error: "Só quem criou o espaço ou um administrador muda as pessoas dele." });
    return null;
  }
  return doc;
}

async function respond(req: Request, res: Response, doc: { _id: unknown }, status = 200) {
  const fresh = await NoteSpace.findById(doc._id).lean();
  const [data] = await withMembers(req, [fresh as never]);
  res.status(status).json({ data });
}

/** PATCH /note-spaces/:id { name?, memberIds? } — admin ou quem criou. */
export async function updateSpace(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    if (name) doc.name = name;
    if (Array.isArray(req.body?.memberIds)) doc.memberIds = await validMembers(req, req.body.memberIds);
    if (req.body?.resetMembers === true && doc.mode) doc.memberIds = await notesMembersOf(req.access!.org._id);
    // Quem saiu do espaço deixa de ter papel nele.
    const members = new Set(doc.memberIds.map(String));
    doc.viewerIds = (doc.viewerIds || []).filter((id) => members.has(String(id)));
    await doc.save();
    // Espaço padrão: quem foi adicionado à mão também conta como "já considerado".
    if (doc.mode) await NoteSpace.updateOne({ _id: doc._id }, { $addToSet: { knownIds: { $each: doc.memberIds } } });
    await respond(req, res, doc);
  } catch (error) {
    next(error);
  }
}

const ROLES = ["editor", "viewer"] as const;
type MemberRole = (typeof ROLES)[number];

async function isOrgAdminUser(req: Request, userId: string) {
  return Boolean(await User.exists({ _id: userId, memberships: { $elemMatch: { orgId: req.access!.org._id, role: "admin" } } }));
}

/** POST /note-spaces/:id/members { userId, role? = "editor" } — "Adicionar ao espaço" (pessoa da equipe). */
export async function addMember(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    const [userId] = await validMembers(req, [req.body?.userId]);
    if (!userId) {
      res.status(400).json({ error: "Escolha uma pessoa da equipe." });
      return;
    }
    const role: MemberRole = req.body?.role === "viewer" ? "viewer" : "editor";
    const update: Record<string, unknown> = { $addToSet: { memberIds: userId, knownIds: userId } };
    if (role === "viewer") (update.$addToSet as Record<string, unknown>).viewerIds = userId;
    else update.$pull = { viewerIds: userId };
    const wasMember = (doc.memberIds || []).some((id) => String(id) === String(userId));
    await NoteSpace.updateOne({ _id: doc._id }, update);
    if (!wasMember) await notifySpaceMembership(req, doc._id, userId, "joined");
    if (String(userId) !== String(req.user!._id)) {
      await notify([String(userId)], {
        type: "space_member_added",
        title: `${req.user!.name} adicionou você ao ${doc.name}`,
        body: role === "viewer" ? "Acesso: só leitura" : "Acesso: pode editar",
        link: `/anotacoes?espaco=${String(doc._id)}`,
      });
    }
    await respond(req, res, doc);
  } catch (error) {
    next(error);
  }
}

/** PATCH /note-spaces/:id/members/:userId { role: "editor" | "viewer" } — a chave Pode editar / Só leitura. */
export async function updateMember(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    const userId = String(req.params.userId || "");
    if (!doc.memberIds.some((id) => String(id) === userId)) {
      res.status(404).json({ error: "Essa pessoa não está no espaço." });
      return;
    }
    if (await isOrgAdminUser(req, userId)) {
      res.status(400).json({ error: "O papel de administrador não pode ser alterado." });
      return;
    }
    const role = req.body?.role as MemberRole;
    if (!ROLES.includes(role)) {
      res.status(400).json({ error: "Papel inválido." });
      return;
    }
    const id = new Types.ObjectId(userId);
    await NoteSpace.updateOne({ _id: doc._id }, role === "viewer" ? { $addToSet: { viewerIds: id } } : { $pull: { viewerIds: id } });
    await respond(req, res, doc);
  } catch (error) {
    next(error);
  }
}

/** DELETE /note-spaces/:id/members/:userId — "×": qualquer pessoa, menos administrador. */
export async function removeMember(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    const userId = String(req.params.userId || "");
    if (!isValidObjectId(userId)) {
      res.status(404).json({ error: "Pessoa não encontrada." });
      return;
    }
    if (await isOrgAdminUser(req, userId)) {
      res.status(400).json({ error: "O administrador não pode ser removido do espaço." });
      return;
    }
    const id = new Types.ObjectId(userId);
    // knownIds continua com a pessoa: nos espaços padrão ela não volta sozinha.
    const wasMember = (doc.memberIds || []).some((member) => String(member) === userId);
    await NoteSpace.updateOne({ _id: doc._id }, { $pull: { memberIds: id, viewerIds: id }, $addToSet: { knownIds: id } });
    if (wasMember) await notifySpaceMembership(req, doc._id, userId, "left");
    await respond(req, res, doc);
  } catch (error) {
    next(error);
  }
}

function appUrl(req: Request) {
  const origin = req.headers.origin;
  return (origin && isAllowedOrigin(origin) ? origin : env.frontendUrl).replace(/\/+$/, "");
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);

/**
 * POST /note-spaces/:id/invites { email } — "Convidar por e-mail" (precisa de "@" e ponto).
 * E-mail de alguém da equipe: entra direto como Só leitura. Senão fica "Convite enviado" até a pessoa
 * ter usuário na empresa e abrir os Espaços (aí entra como Só leitura). O sistema não tem convite de
 * cadastro: quando o SMTP está configurado, manda um e-mail avisando do convite (falha no envio não impede).
 * Resposta: { data: espaço, meta: { added: boolean, emailSent: boolean } }.
 */
export async function inviteByEmail(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    const raw = String(req.body?.email || "").trim().toLowerCase().slice(0, 200);
    if (!isValidInviteEmail(raw)) {
      res.status(400).json({ error: "Informe um e-mail válido (com @ e ponto)." });
      return;
    }
    const orgId = req.access!.org._id;
    const existing = await User.findOne({ email: raw, isActive: { $ne: false }, "memberships.orgId": orgId }).select("_id").lean();
    if (existing) {
      const already = doc.memberIds.some((id) => String(id) === String(existing._id));
      if (!already) await NoteSpace.updateOne({ _id: doc._id }, { $addToSet: { memberIds: existing._id, viewerIds: existing._id, knownIds: existing._id } });
      await NoteSpace.updateOne({ _id: doc._id }, { $pull: { invites: { email: raw } } });
      const fresh = await NoteSpace.findById(doc._id).lean();
      const [data] = await withMembers(req, [fresh as never]);
      res.json({ data, meta: { added: !already, emailSent: false } });
      return;
    }
    if (!(doc.invites || []).some((invite) => invite.email === raw)) {
      await NoteSpace.updateOne({ _id: doc._id }, { $push: { invites: { email: raw, invitedBy: req.user!._id, createdAt: new Date() } } });
    }
    let emailSent = false;
    if (emailConfigured()) {
      const link = `${appUrl(req)}/anotacoes?espaco=${String(doc._id)}`;
      const org = req.access!.org.name || "Noma";
      try {
        await sendMail({
          to: raw,
          subject: `Convite para o ${doc.name} · Noma`,
          text: `${req.user!.name} convidou você para o ${doc.name} (${org}) no Noma, com acesso só de leitura.\n\nQuando você tiver acesso ao Noma com este e-mail, o espaço aparece em Espaços:\n${link}`,
          html: `<p><strong>${escapeHtml(req.user!.name)}</strong> convidou você para o <strong>${escapeHtml(doc.name)}</strong> (${escapeHtml(org)}) no Noma, com acesso só de leitura.</p><p>Quando você tiver acesso ao Noma com este e-mail, o espaço aparece em Espaços.</p><p><a href="${link}">Abrir Espaços</a></p>`,
        });
        emailSent = true;
      } catch (error) {
        console.error("[convite do espaço]", error instanceof Error ? error.message : error);
      }
    }
    const fresh = await NoteSpace.findById(doc._id).lean();
    const [data] = await withMembers(req, [fresh as never]);
    res.status(201).json({ data, meta: { added: false, emailSent } });
  } catch (error) {
    next(error);
  }
}

/** DELETE /note-spaces/:id/invites/:inviteId — cancela um convite pendente ("×"). */
export async function cancelInvite(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await manageable(req, res);
    if (!doc) return;
    if (!isValidObjectId(req.params.inviteId)) {
      res.status(404).json({ error: "Convite não encontrado." });
      return;
    }
    await NoteSpace.updateOne({ _id: doc._id }, { $pull: { invites: { _id: new Types.ObjectId(String(req.params.inviteId)) } } });
    await respond(req, res, doc);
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

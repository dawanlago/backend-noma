import { Types, isValidObjectId } from "mongoose";
import NoteSpace, { type NoteSpaceMode } from "../models/NoteSpace";
import User from "../models/User";
import { accessLevels, customRolesOf } from "./access";

/*
 * Espaços de notas e regras de visibilidade das notas.
 * Quem vê uma nota: quem escreveu, sempre; quem recebeu compartilhamento individual (o antigo
 * "compartilhar com alguém"); e, quando a nota está com `shared` ligado, os membros do espaço dela
 * (admins da empresa veem as compartilhadas de todos os espaços).
 * Editar: só quem escreveu ou quem recebeu compartilhamento individual com "edit".
 */

export const DEFAULT_SPACES: { mode: NoteSpaceMode; name: string; order: number }[] = [
  { mode: "producao", name: "Espaço Produção", order: 0 },
  { mode: "comercial", name: "Espaço Comercial", order: 1 },
];

type Id = Types.ObjectId | string;

interface NoteLike {
  ownerId: unknown;
  shares?: { userId: unknown; permission?: string }[];
  shared?: boolean;
  spaceId?: unknown;
}

/** Filtro do Mongo com as notas que a pessoa enxerga. */
export function noteVisibilityFilter(userId: Id, memberSpaceIds: Id[], allSpaces = false) {
  const sharedInSpace = allSpaces
    ? { shared: true, spaceId: { $exists: true, $ne: null } }
    : { shared: true, spaceId: { $in: memberSpaceIds.map((id) => new Types.ObjectId(String(id))) } };
  return { $or: [{ ownerId: userId }, { "shares.userId": userId }, sharedInSpace] };
}

/** Mesma regra do filtro, para um documento já carregado. */
export function canSeeNote(note: NoteLike, userId: Id, memberSpaceIds: Id[], allSpaces = false) {
  const me = String(userId);
  if (String(note.ownerId) === me) return true;
  if ((note.shares || []).some((share) => String(share.userId) === me)) return true;
  if (!note.shared || !note.spaceId) return false;
  return allSpaces || memberSpaceIds.some((id) => String(id) === String(note.spaceId));
}

/**
 * Quem escreveu, quem recebeu compartilhamento individual com permissão de edição e, numa página
 * compartilhada com o espaço, quem "Pode editar" nele (`editableSpaceIds`; admins: `allSpaces`).
 * Espaço e compartilhamento continuam só de quem escreveu; exclusão: ver `canDeleteNote`.
 */
export function canEditNote(note: NoteLike, userId: Id, editableSpaceIds: Id[] = [], allSpaces = false) {
  const me = String(userId);
  if (String(note.ownerId) === me) return true;
  if ((note.shares || []).some((share) => String(share.userId) === me && share.permission === "edit")) return true;
  if (!note.shared || !note.spaceId) return false;
  return allSpaces || editableSpaceIds.some((id) => String(id) === String(note.spaceId));
}

/* ---------- Pessoas do espaço: papéis e convites ---------- */

export type SpaceRole = "admin" | "editor" | "viewer";

interface SpaceMembersLike {
  memberIds?: unknown[];
  viewerIds?: unknown[];
}

/**
 * Papel da pessoa no espaço: admin da empresa = "admin" (fixo em todo espaço); membro em `viewerIds` =
 * "viewer" (Só leitura); demais membros = "editor" (Pode editar). Fora do espaço: null.
 */
export function spaceRoleOf(space: SpaceMembersLike, userId: Id, isAdmin: boolean): SpaceRole | null {
  if (isAdmin) return "admin";
  const me = String(userId);
  if (!(space.memberIds || []).some((id) => String(id) === me)) return null;
  return (space.viewerIds || []).some((id) => String(id) === me) ? "viewer" : "editor";
}

/** Cria/edita páginas, publica no mural e escreve na conversa: admin ou membro que "Pode editar". */
export function canWriteInSpace(space: SpaceMembersLike, userId: Id, isAdmin: boolean) {
  const role = spaceRoleOf(space, userId, isAdmin);
  return role === "admin" || role === "editor";
}

/** "Convidar por e-mail": precisa de "@" e de um ponto no domínio. */
export function isValidInviteEmail(value: unknown) {
  if (typeof value !== "string") return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Ids dos espaços em que a pessoa "Pode editar" (membro e não Só leitura). */
export async function editableSpaceIds(userId: Id) {
  const spaces = await NoteSpace.find({ memberIds: userId, viewerIds: { $ne: userId } }).select("_id").lean();
  return spaces.map((space) => space._id);
}

/**
 * Convites pendentes para o e-mail da pessoa (nesta empresa): ela entra nos espaços como Só leitura
 * e o convite sai da lista. Roda ao abrir os Espaços (é o "aceitar" do convite).
 */
export async function acceptSpaceInvites(user: { _id: Id; email?: string }) {
  const email = String(user.email || "").trim().toLowerCase();
  if (!email) return 0;
  const result = await NoteSpace.updateMany(
    { "invites.email": email },
    { $addToSet: { memberIds: user._id, viewerIds: user._id, knownIds: user._id }, $pull: { invites: { email } } },
  );
  return result.modifiedCount || 0;
}

/** Admin da empresa ou quem criou o espaço gerencia nome e membros. */
export function canManageSpace(space: { createdBy?: unknown }, userId: Id, isAdmin: boolean) {
  return isAdmin || (Boolean(space.createdBy) && String(space.createdBy) === String(userId));
}

/**
 * Excluir uma página: quem escreveu, sempre; numa página publicada num espaço (`shared`), também quem
 * administra o espaço (admin da empresa ou quem criou o espaço, ver `canManageSpace`).
 * `space` é o espaço da página (null quando ela não está publicada em nenhum).
 */
export function canDeleteNote(
  note: Pick<NoteLike, "ownerId" | "shared" | "spaceId">,
  userId: Id,
  space: { createdBy?: unknown } | null | undefined,
  isAdmin: boolean,
) {
  if (String(note.ownerId) === String(userId)) return true;
  if (!note.shared || !note.spaceId || !space) return false;
  return canManageSpace(space, userId, isAdmin);
}

/** Início do dia de hoje no horário de Brasília (sem horário de verão desde 2019: UTC-3). */
export function startOfTodayBR(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  return new Date(`${day}T00:00:00-03:00`);
}

const text = (value: unknown, max = 500) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Checklist do parecer: mantém os _id existentes (para o front marcar itens) e descarta vazios. */
export function sanitizeChecklist(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 100)
    .map((item) => {
      const raw = (item || {}) as Record<string, unknown>;
      const entry: { _id?: Types.ObjectId; text: string; done: boolean; taskId?: Types.ObjectId; stepId?: Types.ObjectId } = {
        text: text(raw.text, 300),
        done: raw.done === true,
      };
      if (isValidObjectId(raw._id)) entry._id = new Types.ObjectId(String(raw._id));
      // Vínculo com uma demanda (e uma etapa dela): a etapa só vale junto com a demanda.
      if (isValidObjectId(raw.taskId)) {
        entry.taskId = new Types.ObjectId(String(raw.taskId));
        if (isValidObjectId(raw.stepId)) entry.stepId = new Types.ObjectId(String(raw.stepId));
      }
      return entry;
    })
    .filter((item) => item.text);
}

const LINK_KEYS = ["projectId", "contactId", "taskId", "leadId"] as const;

/** Vínculos opcionais (ids inválidos são ignorados). */
export const MAX_MENTIONED_TASKS = 20;

export function sanitizeLinks(value: unknown) {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const links: Partial<Record<(typeof LINK_KEYS)[number], Types.ObjectId>> & { taskIds?: Types.ObjectId[]; leadIds?: Types.ObjectId[] } = {};
  for (const key of LINK_KEYS) if (isValidObjectId(raw[key])) links[key] = new Types.ObjectId(String(raw[key]));
  for (const key of ["taskIds", "leadIds"] as const) {
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    const ids = [...new Set(list.filter((id) => typeof id === "string" && isValidObjectId(id)).map(String))];
    if (ids.length) links[key] = ids.slice(0, MAX_MENTIONED_TASKS).map((id) => new Types.ObjectId(id));
  }
  return links;
}

/** Anexos: nome e/ou link (http/https). Sem nada útil, o item é descartado. */
export function sanitizeAttachments(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 50)
    .map((item) => {
      const raw = (item || {}) as Record<string, unknown>;
      let url = text(raw.url, 2000);
      if (url && !/^https?:\/\//i.test(url)) url = /^[\w-]+(\.[\w-]+)+/.test(url) ? `https://${url}` : "";
      const name = text(raw.name, 200) || url;
      return { name, url };
    })
    .filter((item) => item.name);
}

export function sanitizeReview(value: unknown) {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { result: text(raw.result, 5000), steps: text(raw.steps, 5000), nextStep: text(raw.nextStep, 5000) };
}

/** Usuários ativos da empresa que podem usar as anotações (membros padrão dos espaços). */
export async function notesMembersOf(orgId: Id) {
  // Administradores gerais sem vínculo com a empresa não entram (não aparecem na equipe).
  const users = await User.find({ isActive: { $ne: false }, "memberships.orgId": orgId })
    .select("memberships")
    .lean();
  const roles = await customRolesOf(users.flatMap((user) => user.memberships || []));
  return users
    .filter((user) => {
      const membership = (user.memberships || []).find((item) => String(item.orgId) === String(orgId));
      if (!membership) return false;
      const custom = membership.roleId ? roles.get(String(membership.roleId)) : undefined;
      return accessLevels(membership, custom).anotacoes !== "none";
    })
    .map((user) => user._id);
}

/** Quem entra num espaço padrão agora: os usuários da empresa que o espaço ainda não considerou. */
export function newcomers(candidates: Id[], known: Id[]) {
  const seen = new Set(known.map(String));
  return candidates.filter((id) => !seen.has(String(id)));
}

/**
 * Cria os espaços padrão que faltarem na empresa atual (primeiro acesso) e põe neles quem chegou
 * depois (quem um admin tirou não volta: fica em `knownIds`).
 */
export async function ensureDefaultSpaces(orgId: Id) {
  const memberIds = await notesMembersOf(orgId);
  const existing = await NoteSpace.find({ mode: { $in: DEFAULT_SPACES.map((item) => item.mode) } }).select("mode +knownIds").lean();
  for (const item of DEFAULT_SPACES) {
    const space = existing.find((entry) => entry.mode === item.mode);
    if (space) {
      const fresh = newcomers(memberIds, space.knownIds || []);
      if (fresh.length) await NoteSpace.updateOne({ _id: space._id }, { $addToSet: { memberIds: { $each: fresh }, knownIds: { $each: fresh } } });
      continue;
    }
    try {
      await NoteSpace.updateOne(
        { mode: item.mode },
        { $setOnInsert: { name: item.name, mode: item.mode, order: item.order, memberIds, knownIds: memberIds, orgId: new Types.ObjectId(String(orgId)) } },
        { upsert: true },
      );
    } catch (error) {
      // Outra requisição criou ao mesmo tempo (índice único por empresa e área).
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  }
}

/** Ids dos espaços de que a pessoa é membro. */
export async function memberSpaceIds(userId: Id) {
  const spaces = await NoteSpace.find({ memberIds: userId }).select("_id").lean();
  return spaces.map((space) => space._id);
}

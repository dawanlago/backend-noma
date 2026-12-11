import type { Request } from "express";
import NoteSpace from "../../models/NoteSpace";
import Notification from "../../models/Notification";
import User from "../../models/User";
import { spaceRecipients } from "../noteActivity";
import { plainText } from "../noteRefs";
import { notify, orgAdmins } from "../notifications";
import type { SpaceEventKind } from "./types";

/*
 * Acontecimentos do espaço que passam pelas preferências de cada pessoa (aba "Avisos"):
 * páginas novas/editadas, recados do mural e entrada/saída de pessoas. A conversa usa `space` direto
 * no notify() do controller da conversa.
 */

interface NoteLike {
  title?: string;
  kind?: string;
  mural?: boolean;
  content?: string;
}

/** Título que o mural usa ao publicar um recado (enquanto o recado for uma nota compartilhada). */
export const MURAL_TITLE = "Atualização do dia";

/** Recado do mural ou página? */
export function noteSpaceKind(note: NoteLike, edited = false): SpaceEventKind {
  if (note.mural === true || note.kind === "mural" || (note.title || "").trim() === MURAL_TITLE) return "mural";
  return edited ? "pagesEdited" : "pagesNew";
}

/** A página já publicada mudou de texto/título? (só isso conta como "Página editada"). */
export function contentChanged(before: NoteLike | null, after: NoteLike) {
  if (!before) return false;
  return (before.title || "") !== (after.title || "") || (before.content || "") !== (after.content || "");
}

interface SpaceLike {
  _id: unknown;
  name: string;
  memberIds?: unknown[];
  createdBy?: unknown;
}

/**
 * Página publicada que foi editada: avisa o espaço (padrão "Só menções", então quase ninguém recebe
 * se não pediu). Um aviso não lido por página — não empilha um por salvamento.
 */
export async function notifyPageEdited(req: Request, note: NoteLike & { _id: unknown }, space: SpaceLike, exclude: string[] = []) {
  try {
    const admins = await orgAdmins();
    const link = `/anotacoes/${String(note._id)}`;
    const people = spaceRecipients(space as never, admins, req.user!._id, exclude);
    if (!people.length) return;
    const pending = await Notification.find({ userId: { $in: people }, type: "note_edited", link, readAt: { $exists: false } }).select("userId").lean();
    const skip = new Set(pending.map((item) => String(item.userId)));
    await notify(
      people.filter((id) => !skip.has(id)),
      {
        type: "note_edited",
        title: `${req.user!.name} editou "${note.title || "Sem título"}" no ${space.name}`,
        body: note.content ? plainText(note.content, 120) : "",
        link,
        pref: "notesActivity",
        space: { id: space._id, category: noteSpaceKind(note, true), noSpacePost: true },
      },
    );
  } catch (error) {
    console.error("[avisos:página editada]", error instanceof Error ? error.message : error);
  }
}

/**
 * Entrada e saída de pessoas do espaço: avisa os outros membros (a própria pessoa já recebe o aviso
 * "adicionou você" do controller de pessoas).
 */
export async function notifySpaceMembership(req: Request, spaceId: unknown, userId: unknown, change: "joined" | "left") {
  try {
    const space = await NoteSpace.findById(spaceId).select("name memberIds createdBy").lean();
    const person = await User.findById(userId).select("name").lean();
    if (!space || !person) return;
    const admins = await orgAdmins();
    const verb = change === "joined" ? "entrou no" : "saiu do";
    const link = `/anotacoes?espaco=${String(space._id)}`;
    const title = `${person.name} ${verb} ${space.name}`;
    const others = spaceRecipients(space as never, admins, req.user!._id, [String(userId)]);
    if (others.length) {
      await notify(others, { type: "space_members", title, body: `Por ${req.user!.name}`, link, space: { id: space._id, category: "members", chatText: `👥 ${title}` } });
    }
  } catch (error) {
    console.error("[avisos:pessoas]", error instanceof Error ? error.message : error);
  }
}

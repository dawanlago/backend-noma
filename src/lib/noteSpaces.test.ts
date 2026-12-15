import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import {
  canDeleteNote,
  canEditNote,
  canManageSpace,
  canSeeNote,
  canWriteInSpace,
  isValidInviteEmail,
  newcomers,
  spaceRoleOf,
  noteVisibilityFilter,
  sanitizeAttachments,
  sanitizeChecklist,
  sanitizeLinks,
  startOfTodayBR,
} from "./noteSpaces";

const author = new Types.ObjectId();
const member = new Types.ObjectId();
const outsider = new Types.ObjectId();
const space = new Types.ObjectId();
const otherSpace = new Types.ObjectId();

describe("visibilidade das notas", () => {
  const privateNote = { ownerId: author, shared: false, spaceId: space, shares: [] };
  const sharedNote = { ownerId: author, shared: true, spaceId: space, shares: [] };

  it("quem escreveu sempre vê", () => {
    expect(canSeeNote(privateNote, author, [])).toBe(true);
  });

  it("membros do espaço só veem quando está compartilhada", () => {
    expect(canSeeNote(privateNote, member, [space])).toBe(false);
    expect(canSeeNote(sharedNote, member, [space])).toBe(true);
    expect(canSeeNote(sharedNote, member, [otherSpace])).toBe(false);
  });

  it("compartilhada sem espaço não aparece para ninguém além do autor", () => {
    expect(canSeeNote({ ownerId: author, shared: true, shares: [] }, member, [space], true)).toBe(false);
  });

  it("admins veem as compartilhadas de qualquer espaço, mas não as privadas", () => {
    expect(canSeeNote(sharedNote, outsider, [], true)).toBe(true);
    expect(canSeeNote(privateNote, outsider, [], true)).toBe(false);
  });

  it("o compartilhamento individual antigo continua valendo", () => {
    const note = { ownerId: author, shared: false, shares: [{ userId: outsider, permission: "view" }] };
    expect(canSeeNote(note, outsider, [])).toBe(true);
    expect(canEditNote(note, outsider)).toBe(false);
    expect(canEditNote({ ...note, shares: [{ userId: outsider, permission: "edit" }] }, outsider)).toBe(true);
  });

  it("membros do espaço não editam a nota de outra pessoa", () => {
    expect(canEditNote(sharedNote, member)).toBe(false);
    expect(canEditNote(sharedNote, author)).toBe(true);
  });

  it("o filtro do Mongo segue a mesma regra", () => {
    const filter = noteVisibilityFilter(member, [space]);
    expect(filter.$or).toHaveLength(3);
    expect(filter.$or[0]).toEqual({ ownerId: member });
    expect(filter.$or[1]).toEqual({ "shares.userId": member });
    expect(String((filter.$or[2] as { spaceId: { $in: Types.ObjectId[] } }).spaceId.$in[0])).toBe(String(space));
    expect(noteVisibilityFilter(member, [], true).$or[2]).toEqual({ shared: true, spaceId: { $exists: true, $ne: null } });
  });
});

describe("espaços", () => {
  it("admin ou quem criou gerencia", () => {
    expect(canManageSpace({ createdBy: author }, author, false)).toBe(true);
    expect(canManageSpace({ createdBy: author }, member, false)).toBe(false);
    expect(canManageSpace({}, member, true)).toBe(true);
    expect(canManageSpace({}, member, false)).toBe(false);
  });
});

describe("membros dos espaços padrão", () => {
  it("só entra quem o espaço ainda não considerou (quem foi tirado não volta)", () => {
    expect(newcomers([author, member, outsider], [author, member])).toEqual([outsider]);
    expect(newcomers([author], [String(author)])).toEqual([]);
  });
});

describe("início do dia", () => {
  it("usa a meia-noite de Brasília", () => {
    // 02:00 UTC do dia 4 ainda é dia 3 em Brasília.
    expect(startOfTodayBR(new Date("2026-12-04T02:00:00Z")).toISOString()).toBe("2026-12-03T03:00:00.000Z");
    expect(startOfTodayBR(new Date("2026-12-03T15:00:00Z")).toISOString()).toBe("2026-12-03T03:00:00.000Z");
  });
});

describe("campos da nota", () => {
  it("checklist descarta vazios e mantém ids válidos", () => {
    const id = new Types.ObjectId();
    const list = sanitizeChecklist([{ _id: String(id), text: " Áudio limpo ", done: true }, { text: "  " }, { _id: "x", text: "Legendas" }]);
    expect(list).toHaveLength(2);
    expect(String(list[0]._id)).toBe(String(id));
    expect(list[0]).toMatchObject({ text: "Áudio limpo", done: true });
    expect(list[1]._id).toBeUndefined();
    expect(list[1].done).toBe(false);
    expect(sanitizeChecklist("nada")).toEqual([]);
  });

  it("vínculos ignoram ids inválidos e chaves desconhecidas", () => {
    const projectId = new Types.ObjectId();
    const links = sanitizeLinks({ projectId: String(projectId), contactId: "abc", foo: String(projectId) });
    expect(Object.keys(links)).toEqual(["projectId"]);
  });

  it("anexos aceitam nome, link ou os dois", () => {
    expect(sanitizeAttachments([{ name: "roteiro.pdf" }, { url: "drive.google.com/x" }, { url: "javascript:alert(1)" }, {}])).toEqual([
      { name: "roteiro.pdf", url: "" },
      { name: "https://drive.google.com/x", url: "https://drive.google.com/x" },
    ]);
  });
});

describe("papéis no espaço", () => {
  const viewer = new Types.ObjectId();
  const roomy = { memberIds: [member, viewer], viewerIds: [viewer] };

  it("admin da empresa é administrador em todo espaço", () => {
    expect(spaceRoleOf(roomy, outsider, true)).toBe("admin");
    expect(canWriteInSpace(roomy, outsider, true)).toBe(true);
  });

  it("membros antigos (sem viewerIds) continuam podendo editar", () => {
    expect(spaceRoleOf({ memberIds: [member] }, member, false)).toBe("editor");
    expect(canWriteInSpace({ memberIds: [member] }, member, false)).toBe(true);
  });

  it("Só leitura não escreve; quem está fora não tem papel", () => {
    expect(spaceRoleOf(roomy, viewer, false)).toBe("viewer");
    expect(canWriteInSpace(roomy, viewer, false)).toBe(false);
    expect(spaceRoleOf(roomy, outsider, false)).toBeNull();
    expect(canWriteInSpace(roomy, outsider, false)).toBe(false);
  });

  it("quem pode editar no espaço edita as páginas compartilhadas dele", () => {
    const shared = { ownerId: author, shared: true, spaceId: space, shares: [] };
    const privateNote = { ...shared, shared: false };
    expect(canEditNote(shared, member, [space])).toBe(true);
    expect(canEditNote(shared, member, [otherSpace])).toBe(false);
    expect(canEditNote(privateNote, member, [space])).toBe(false);
    expect(canEditNote(shared, outsider, [], true)).toBe(true);
  });
});

describe("convite por e-mail", () => {
  it("precisa de @ e ponto", () => {
    expect(isValidInviteEmail("ana@noma.com")).toBe(true);
    expect(isValidInviteEmail(" ana@noma.com.br ")).toBe(true);
    expect(isValidInviteEmail("ana@noma")).toBe(false);
    expect(isValidInviteEmail("ana.noma.com")).toBe(false);
    expect(isValidInviteEmail("ana @noma.com")).toBe(false);
    expect(isValidInviteEmail(undefined)).toBe(false);
  });
});

describe("excluir página", () => {
  const published = { ownerId: author, shared: true, spaceId: space };
  it("quem escreveu exclui a sua, publicada ou não", () => {
    expect(canDeleteNote(published, author, { createdBy: member }, false)).toBe(true);
    expect(canDeleteNote({ ownerId: author }, author, null, false)).toBe(true);
  });
  it("admin da empresa e quem criou o espaço excluem a de outra pessoa publicada no espaço", () => {
    expect(canDeleteNote(published, outsider, { createdBy: member }, true)).toBe(true);
    expect(canDeleteNote(published, member, { createdBy: member }, false)).toBe(true);
  });
  it("membro comum não exclui a de outra pessoa", () => {
    expect(canDeleteNote(published, outsider, { createdBy: member }, false)).toBe(false);
    expect(canDeleteNote(published, outsider, {}, false)).toBe(false);
  });
  it("página não publicada no espaço continua só de quem escreveu", () => {
    expect(canDeleteNote({ ownerId: author, shared: false, spaceId: space }, member, { createdBy: member }, true)).toBe(false);
    expect(canDeleteNote({ ownerId: author, shared: true }, member, null, true)).toBe(false);
  });
});

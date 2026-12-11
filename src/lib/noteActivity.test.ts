import { describe, expect, it } from "vitest";
import { becamePublished, completionMessage, completionRecipients, mentionRecipients, recipients, spaceRecipients } from "./noteActivity";
import { mentionedUserIds, newlyMentioned, parseRefs, plainText, relatedNotesFilter } from "./noteRefs";
import { Types } from "mongoose";

const A = "64b000000000000000000001";
const B = "64b000000000000000000002";
const C = "64b000000000000000000003";
const D = "64b000000000000000000004";

describe("recipients", () => {
  it("dedupes and never includes the author", () => {
    expect(recipients([A, B, B, null, undefined, A], A)).toEqual([B]);
  });
  it("drops excluded ids", () => {
    expect(recipients([A, B, C], D, [B])).toEqual([A, C]);
  });
});

describe("spaceRecipients", () => {
  it("members + creator + admins, minus the author", () => {
    expect(spaceRecipients({ memberIds: [A, B], createdBy: C }, [D, A], A).sort()).toEqual([B, C, D].sort());
  });
  it("excludes people already notified by mention", () => {
    expect(spaceRecipients({ memberIds: [A, B, C] }, [], A, [B])).toEqual([C]);
  });
  it("handles ObjectIds", () => {
    expect(spaceRecipients({ memberIds: [new Types.ObjectId(A), new Types.ObjectId(B)] }, [], new Types.ObjectId(A))).toEqual([B]);
  });
});

describe("mentionRecipients", () => {
  it("only mentioned users who can see, never the author", () => {
    const visible = new Set([A, B]);
    expect(mentionRecipients([A, B, C], A, (id) => visible.has(id))).toEqual([B]);
  });
});

describe("completionRecipients", () => {
  it("owner, supervisor, admins and space members, minus who completed", () => {
    expect(completionRecipients({ ownerId: A, supervisorId: B }, [C], B, [D, A]).sort()).toEqual([A, C, D].sort());
  });
  it("works without supervisor", () => {
    expect(completionRecipients({ ownerId: A }, [], A)).toEqual([]);
  });
});

describe("becamePublished", () => {
  it("new shared note in a space", () => {
    expect(becamePublished(null, { shared: true, spaceId: A })).toBe(true);
  });
  it("private note is not published", () => {
    expect(becamePublished(null, { shared: false, spaceId: A })).toBe(false);
    expect(becamePublished(null, { shared: true })).toBe(false);
  });
  it("turning sharing on publishes; editing a published note does not", () => {
    expect(becamePublished({ shared: false, spaceId: A }, { shared: true, spaceId: A })).toBe(true);
    expect(becamePublished({ shared: true, spaceId: A }, { shared: true, spaceId: A })).toBe(false);
  });
  it("moving a shared note to another space publishes there", () => {
    expect(becamePublished({ shared: true, spaceId: A }, { shared: true, spaceId: B })).toBe(true);
  });
});

describe("completionMessage", () => {
  it("formats with and without code", () => {
    expect(completionMessage("Lai", { title: "Natal — ACN", code: "P02.12" }, "Projeto X")).toBe("✅ Lai concluiu P02.12 – Natal — ACN · Projeto X");
    expect(completionMessage("Lai", { title: "Natal" }, "")).toBe("✅ Lai concluiu Natal");
  });
});

describe("parseRefs", () => {
  it("reads @mentions written as markdown links", () => {
    const text = `Reunião com [@Maria](/contatos/${A}) da [@Acme](/empresas/${B}) sobre [@Natal](/projetos/${C}). Fala [@Lai](/usuarios/${D}) e [@Maria](/contatos/${A})`;
    const refs = parseRefs(text).map((ref) => `${ref.type}:${ref.id}`);
    expect(refs).toEqual([`contact:${A}`, `company:${B}`, `project:${C}`, `user:${D}`]);
  });
  it("accepts crm links and query strings, ignores other links", () => {
    const refs = parseRefs(`[x](/crm/${A}?aba=1) [y](https://site.com/contatos/${B}) [z](/outra/${C})`);
    expect(refs.map((ref) => ref.type)).toEqual(["lead"]);
  });
  it("users mentioned and newly mentioned", () => {
    const before = parseRefs(`[@a](/usuarios/${A})`);
    const after = parseRefs(`[@a](/usuarios/${A}) [@b](/usuarios/${B}) [@c](/contatos/${C})`);
    expect(mentionedUserIds(after)).toEqual([A, B]);
    expect(newlyMentioned(before, after)).toEqual([B]);
  });
  it("plainText strips link markup", () => {
    expect(plainText(`Oi [@Lai](/usuarios/${A}), **ok**`)).toBe("Oi @Lai, ok");
  });
});

describe("relatedNotesFilter", () => {
  it("contact: direct link, mention and related leads/projects", () => {
    const id = new Types.ObjectId(A);
    const lead = new Types.ObjectId(B);
    const filter = relatedNotesFilter("contact", { id, leadIds: [lead] });
    expect(filter.$or).toContainEqual({ "refs.id": id });
    expect(filter.$or).toContainEqual({ "links.contactId": { $in: [id] } });
    expect(filter.$or).toContainEqual({ "links.leadIds": { $in: [lead] } });
  });
  it("project: link and demands", () => {
    const id = new Types.ObjectId(A);
    const task = new Types.ObjectId(B);
    const filter = relatedNotesFilter("project", { id, taskIds: [task] });
    expect(filter.$or).toContainEqual({ "links.projectId": { $in: [id] } });
    expect(filter.$or).toContainEqual({ "links.taskIds": { $in: [task] } });
  });
});

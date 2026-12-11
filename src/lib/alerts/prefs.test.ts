import { describe, expect, it } from "vitest";
import { defaultPrefs, mergePrefs, spaceDecision, splitByFrequency } from "./prefs";
import { canSeeEvent } from "./deliver";
import { contentChanged, noteSpaceKind } from "./spaceEvents";

describe("mergePrefs", () => {
  it("starts from the defaults and ignores invalid values", () => {
    const prefs = mergePrefs(null, { frequency: "hourly", channels: ["email", "fax", "system"], events: { chat: "mentions", mural: "x" } });
    expect(prefs.frequency).toBe("instant");
    expect(prefs.channels).toEqual(["system", "email"]);
    expect(prefs.events.chat).toBe("mentions");
    expect(prefs.events.mural).toBe("all");
    expect(prefs.events.pagesEdited).toBe("mentions");
  });

  it("keeps what was saved when the body is partial", () => {
    const saved = mergePrefs(null, { enabled: false, frequency: "daily", phone: "(11) 99999-0000" });
    const next = mergePrefs(saved, { channels: ["whatsapp"] });
    expect(next).toMatchObject({ enabled: false, frequency: "daily", channels: ["whatsapp"], phone: "(11) 99999-0000" });
  });

  it("allows clearing every channel", () => {
    expect(mergePrefs(defaultPrefs(), { channels: [] }).channels).toEqual([]);
  });
});

describe("spaceDecision", () => {
  const base = defaultPrefs();

  it("off = nothing arrives, not even mentions or automatic notices", () => {
    const off = { ...base, enabled: false };
    expect(spaceDecision(off, "chat", true).deliver).toBe(false);
    expect(spaceDecision(off, "system").deliver).toBe(false);
  });

  it("applies Tudo / Só menções / Nada per event type", () => {
    const prefs = { ...base, events: { ...base.events, chat: "mentions" as const, members: "none" as const } };
    expect(spaceDecision(prefs, "pagesNew").deliver).toBe(true);
    expect(spaceDecision(prefs, "chat").deliver).toBe(false);
    expect(spaceDecision(prefs, "chat", true).deliver).toBe(true);
    expect(spaceDecision(prefs, "members", true).deliver).toBe(false);
  });

  it("automatic notices only look at the switch", () => {
    const prefs = { ...base, events: { pagesNew: "none" as const, pagesEdited: "none" as const, mural: "none" as const, chat: "none" as const, members: "none" as const } };
    expect(spaceDecision(prefs, "system").deliver).toBe(true);
  });

  it("no channel selected = nothing", () => {
    expect(spaceDecision({ ...base, channels: [] }, "pagesNew").deliver).toBe(false);
  });

  it("missing prefs use the defaults (system, instant)", () => {
    expect(spaceDecision(null, "mural")).toEqual({ deliver: true, channels: ["system"], frequency: "instant" });
    expect(spaceDecision(null, "pagesEdited").deliver).toBe(false);
  });
});

describe("splitByFrequency", () => {
  it("instant sends everything now", () => {
    expect(splitByFrequency({ deliver: true, channels: ["system", "email"], frequency: "instant" })).toEqual({ now: ["system", "email"], later: [] });
  });

  it("digest keeps the space chat immediate and queues the rest", () => {
    expect(splitByFrequency({ deliver: true, channels: ["system", "space", "whatsapp"], frequency: "daily" })).toEqual({ now: ["space"], later: ["system", "whatsapp"] });
  });
});

describe("canSeeEvent", () => {
  const event = { area: "operacional" as const, ownerIds: ["u1"] };
  it("respects Todos / Só os meus / Sem acesso", () => {
    expect(canSeeEvent({ projetos: "all" }, "u2", event)).toBe(true);
    expect(canSeeEvent({ projetos: "own" }, "u1", event)).toBe(true);
    expect(canSeeEvent({ projetos: "own" }, "u2", event)).toBe(false);
    expect(canSeeEvent({ projetos: "none" }, "u1", event)).toBe(false);
    expect(canSeeEvent({ crm: "all", projetos: "none" }, "u1", { area: "comercial", ownerIds: [] })).toBe(true);
    expect(canSeeEvent(null, "u1", event)).toBe(false);
  });
});

describe("noteSpaceKind / contentChanged", () => {
  it("tells mural posts from pages", () => {
    expect(noteSpaceKind({ title: "Atualização do dia" })).toBe("mural");
    expect(noteSpaceKind({ title: "Roteiro", mural: true })).toBe("mural");
    expect(noteSpaceKind({ title: "Roteiro" })).toBe("pagesNew");
    expect(noteSpaceKind({ title: "Roteiro" }, true)).toBe("pagesEdited");
  });

  it("only text or title changes count as an edit", () => {
    expect(contentChanged({ title: "A", content: "x" }, { title: "A", content: "x" })).toBe(false);
    expect(contentChanged({ title: "A", content: "x" }, { title: "A", content: "y" })).toBe(true);
    expect(contentChanged(null, { title: "A" })).toBe(false);
  });
});

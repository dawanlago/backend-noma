import { describe, expect, it } from "vitest";
import { toInstant } from "../availability";
import { digestCutoff, digestText, groupDigest } from "./digest";

// 2026-12-07 é segunda-feira.
describe("digestCutoff", () => {
  it("daily: today's 08:00 after it, yesterday's before it", () => {
    expect(digestCutoff("daily", toInstant("2026-12-09", "08:00"))).toBe(toInstant("2026-12-09", "08:00"));
    expect(digestCutoff("daily", toInstant("2026-12-09", "07:59"))).toBe(toInstant("2026-12-08", "08:00"));
  });

  it("weekly: the last Monday 08:00", () => {
    expect(digestCutoff("weekly", toInstant("2026-12-07", "08:00"))).toBe(toInstant("2026-12-07", "08:00"));
    expect(digestCutoff("weekly", toInstant("2026-12-10", "09:00"))).toBe(toInstant("2026-12-07", "08:00"));
    expect(digestCutoff("weekly", toInstant("2026-12-07", "07:00"))).toBe(toInstant("2026-11-30", "08:00"));
  });
});

describe("groupDigest", () => {
  const at = (h: string) => new Date(toInstant("2026-12-08", h));
  const items = [
    { userId: "u1", spaceName: "Produção", title: "B", createdAt: at("10:00"), channels: ["system"] },
    { userId: "u1", spaceName: "Comercial", title: "C", createdAt: at("11:00"), channels: ["email"] },
    { userId: "u1", spaceName: "Produção", title: "A", createdAt: at("09:00"), channels: ["system"] },
    { userId: "u2", spaceName: "Produção", title: "D", createdAt: at("09:30") },
  ];

  it("groups per person, then per space (alphabetical), oldest first", () => {
    const [first, second] = groupDigest(items);
    expect(first.userId).toBe("u1");
    expect(first.total).toBe(3);
    expect(first.channels.sort()).toEqual(["email", "system"]);
    expect(first.groups.map((group) => group.spaceName)).toEqual(["Comercial", "Produção"]);
    expect(first.groups[1].items.map((item) => item.title)).toEqual(["A", "B"]);
    expect(second).toMatchObject({ userId: "u2", total: 1, channels: ["system"] });
  });

  it("builds a readable summary and truncates long groups", () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ userId: "u", spaceName: "Produção", title: `Aviso ${index + 1}`, createdAt: at("09:00") }));
    const { title, body } = digestText(groupDigest(many)[0], "daily");
    expect(title).toBe("Resumo do dia dos espaços: 12 avisos");
    expect(body.split("\n")[0]).toBe("Produção (12)");
    expect(body).toContain("• e mais 2");
    expect(digestText(groupDigest([many[0]])[0], "weekly").title).toBe("Resumo da semana dos espaços: 1 aviso");
  });
});

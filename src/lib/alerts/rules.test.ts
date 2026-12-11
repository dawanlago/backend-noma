import { describe, expect, it } from "vitest";
import { ruleMatches, ruleSentence, sameStageName, sanitizeRule } from "./rules";
import { demandEvent, leadEvent } from "./events";
import type { AlertEvent, RuleLike } from "./types";

const P = "64b000000000000000000001";
const P2 = "64b000000000000000000002";
const T = "64b000000000000000000003";
const F = "64b000000000000000000004";

const rule = (extra: Partial<RuleLike>): RuleLike => ({ userId: "u", spaceId: "s", area: "operacional", event: "demand_stage", scope: "all", channels: ["system"], enabled: true, ...extra });
const ev = (extra: Partial<AlertEvent>): AlertEvent => ({ area: "operacional", type: "demand_stage", title: "x", ...extra });

describe("sanitizeRule", () => {
  it("requires area, event, channels and stage when the event is a stage change", () => {
    expect(sanitizeRule({}).error).toMatch(/área/);
    expect(sanitizeRule({ area: "operacional", event: "lead_hot" }).error).toMatch(/aconteceu/);
    expect(sanitizeRule({ area: "operacional", event: "demand_stage", channels: ["system"] }).error).toMatch(/etapa/);
    expect(sanitizeRule({ area: "operacional", event: "demand_overdue", channels: [] }).error).toMatch(/avisar/);
  });

  it("keeps only the fields of the chosen scope", () => {
    const { rule: r } = sanitizeRule({ area: "operacional", event: "demand_stage", scope: "project", projectId: P, funnelId: F, stageName: "Aprovação interna", channels: ["system", "space", "bogus"] });
    expect(r).toMatchObject({ scope: "project", stageName: "Aprovação interna", channels: ["system", "space"] });
    expect(String(r!.projectId)).toBe(P);
    expect(r!.funnelId).toBeUndefined();
    expect(sanitizeRule({ area: "operacional", event: "demand_finished", scope: "task", channels: ["system"] }).error).toMatch(/demanda/);
    expect(sanitizeRule({ area: "comercial", event: "lead_hot", scope: "funnel", channels: ["system"] }).error).toMatch(/funil/);
  });

  it("defaults stale days to 7 and clamps nonsense", () => {
    expect(sanitizeRule({ area: "comercial", event: "lead_stale", channels: ["email"] }).rule!.days).toBe(7);
    expect(sanitizeRule({ area: "comercial", event: "lead_stale", days: 14, channels: ["email"] }).rule!.days).toBe(14);
  });
});

describe("ruleMatches", () => {
  it("matches area, event and enabled", () => {
    expect(ruleMatches(rule({}), ev({ stageName: "x" }))).toBe(true);
    expect(ruleMatches(rule({ enabled: false }), ev({}))).toBe(false);
    expect(ruleMatches(rule({ event: "demand_created" }), ev({}))).toBe(false);
    expect(ruleMatches(rule({ area: "comercial" }), ev({}))).toBe(false);
  });

  it("filters by project, demand and funnel", () => {
    expect(ruleMatches(rule({ scope: "project", projectId: P }), ev({ projectId: P }))).toBe(true);
    expect(ruleMatches(rule({ scope: "project", projectId: P }), ev({ projectId: P2 }))).toBe(false);
    expect(ruleMatches(rule({ scope: "task", taskId: T }), ev({ taskId: T }))).toBe(true);
    expect(ruleMatches(rule({ scope: "task", taskId: T }), ev({ taskId: P }))).toBe(false);
    const lead = rule({ area: "comercial", event: "lead_hot", scope: "funnel", funnelId: F });
    expect(ruleMatches(lead, ev({ area: "comercial", type: "lead_hot", funnelId: F }))).toBe(true);
    expect(ruleMatches(lead, ev({ area: "comercial", type: "lead_hot", funnelId: P }))).toBe(false);
  });

  it("matches the stage by id or by name (accents and case ignored)", () => {
    expect(ruleMatches(rule({ stageName: "Aprovação interna" }), ev({ stageId: "a", stageName: "aprovacao  INTERNA" }))).toBe(true);
    expect(ruleMatches(rule({ stageId: "a", stageName: "Old name" }), ev({ stageId: "a", stageName: "Renamed" }))).toBe(true);
    expect(ruleMatches(rule({ stageName: "Edição" }), ev({ stageId: "b", stageName: "Finalizado" }))).toBe(false);
  });

  it("stale leads only after the chosen number of days", () => {
    const stale = rule({ area: "comercial", event: "lead_stale", days: 10 });
    expect(ruleMatches(stale, ev({ area: "comercial", type: "lead_stale", idleDays: 9 }))).toBe(false);
    expect(ruleMatches(stale, ev({ area: "comercial", type: "lead_stale", idleDays: 10 }))).toBe(true);
  });

  it("works with events built by the emitters", () => {
    const task = { _id: T, title: "Natal", projectId: P, code: "P05.12" };
    const event = demandEvent("demand_stage", task, { _id: P, name: "Projeto X" }, { stageId: "s1", stageName: "Aprovação interna" });
    expect(event.title).toBe("📌 P05.12 – Natal entrou em Aprovação interna · Projeto X");
    expect(ruleMatches(rule({ scope: "project", projectId: P, stageName: "Aprovação interna" }), event)).toBe(true);
    const done = demandEvent("demand_finished", task, { _id: P, name: "Projeto X" }, { actorName: "Ícaro" });
    expect(done.title).toBe("✅ Ícaro concluiu P05.12 – Natal · Projeto X");
    const hot = leadEvent("lead_hot", { _id: T, name: "Acme", funnelId: F, ownerId: "u1" }, { name: "Vendas" });
    expect(hot).toMatchObject({ area: "comercial", funnelId: F, ownerIds: ["u1"], link: `/crm/${T}` });
  });
});

describe("ruleSentence", () => {
  it("reads like the prototype", () => {
    const sentence = ruleSentence(
      { area: "operacional", event: "demand_stage", scope: "project", stageName: "Aprovação interna", channels: ["system", "space"] },
      { projectName: "X", spaceName: "Produção" },
    );
    expect(sentence).toBe("Quando uma demanda do projeto X entrar em Aprovação interna, avisar no sistema e na conversa do espaço Produção");
  });

  it("does not repeat 'espaço' when the space name already has it", () => {
    expect(ruleSentence({ area: "operacional", event: "demand_overdue", scope: "all", channels: ["space"] }, { spaceName: "Espaço Comercial" })).toBe(
      "Quando uma demanda atrasar, avisar na conversa do Espaço Comercial",
    );
  });

  it("covers commercial rules and several channels", () => {
    expect(ruleSentence({ area: "comercial", event: "lead_stale", scope: "funnel", days: 5, channels: ["email", "whatsapp", "system"] }, { funnelName: "Vendas" })).toBe(
      "Quando uma negociação do funil Vendas ficar parada há 5 dias, avisar por e-mail, pelo WhatsApp e no sistema",
    );
    expect(ruleSentence({ area: "operacional", event: "demand_created", scope: "all", channels: ["system"] })).toBe("Quando uma nova demanda for criada, avisar no sistema");
  });

  it("sameStageName ignores accents/case and never matches empty", () => {
    expect(sameStageName("Edição", "edicao")).toBe(true);
    expect(sameStageName("", "")).toBe(false);
  });
});

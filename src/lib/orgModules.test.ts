import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { requireModule } from "../middlewares/auth";
import { MODULES } from "../types";
import { defaultAccess } from "./access";
import { maskLevelsByOrg, orgEnabledModules, PERSONAL_DEFAULT_MODULES, sanitizeOrgKind, sanitizeOrgModules } from "./orgModules";

describe("módulos por conta (empresa x pessoa física)", () => {
  it("empresa (e contas antigas, sem tipo) têm todos os módulos", () => {
    expect(orgEnabledModules({ kind: "empresa", modules: ["crm"] })).toEqual([...MODULES]);
    expect(orgEnabledModules({})).toEqual([...MODULES]);
    expect(orgEnabledModules(null)).toEqual([...MODULES]);
    expect(sanitizeOrgKind(undefined)).toBe("empresa");
    expect(sanitizeOrgKind("qualquer")).toBe("empresa");
  });

  it("pessoa física usa só os módulos escolhidos, sempre com configurações", () => {
    expect(orgEnabledModules({ kind: "pessoal", modules: ["financeiro", "agenda"] })).toEqual(["agenda", "financeiro", "configuracoes"]);
    expect(orgEnabledModules({ kind: "pessoal" })).toEqual(sanitizeOrgModules(PERSONAL_DEFAULT_MODULES));
    expect(PERSONAL_DEFAULT_MODULES).not.toContain("crm");
  });

  it("sanitizeOrgModules descarta chaves inválidas e usa a sugestão quando não vem lista", () => {
    expect(sanitizeOrgModules(["crm", "inexistente", "crm"])).toEqual(["crm", "configuracoes"]);
    expect(sanitizeOrgModules(undefined)).toEqual(sanitizeOrgModules(PERSONAL_DEFAULT_MODULES));
    expect(sanitizeOrgModules([])).toEqual(["configuracoes"]);
  });

  it("corta o acesso aos módulos desligados, inclusive do admin, e mantém o nível nos demais", () => {
    const masked = maskLevelsByOrg(defaultAccess("admin"), { kind: "pessoal", modules: ["financeiro"] });
    expect(masked.financeiro).toBe("all");
    expect(masked.configuracoes).toBe("all");
    expect(masked.crm).toBe("none");
    const seller = maskLevelsByOrg(defaultAccess("seller"), { kind: "pessoal", modules: ["financeiro", "agenda"] });
    expect(seller.agenda).toBe("own");
    expect(seller.financeiro).toBe("none");
    expect(maskLevelsByOrg(defaultAccess("seller"), { kind: "empresa" })).toEqual(defaultAccess("seller"));
  });

  it("requireModule nega módulo desligado na conta mesmo para admin", () => {
    const levels = maskLevelsByOrg(defaultAccess("admin"), { kind: "pessoal", modules: ["agenda"] });
    const run = (module: "crm" | "agenda") => {
      const req = { user: { role: "admin" }, access: { levels } } as unknown as Request;
      const status = vi.fn().mockReturnThis();
      const res = { status, json: vi.fn() } as unknown as Response;
      const next = vi.fn() as unknown as NextFunction;
      requireModule(module)(req, res, next);
      return { status, next };
    };
    expect(run("crm").status).toHaveBeenCalledWith(403);
    expect(run("crm").next).not.toHaveBeenCalled();
    expect(run("agenda").next).toHaveBeenCalled();
  });
});

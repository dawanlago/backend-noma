import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { membershipFrom } from "../controllers/user.controller";
import { MODULES } from "../types";
import { accessLevels, accessOverrides, defaultAccess, roleAccess, roleNameOf, type CustomRoleInfo } from "./access";

const orgId = String(new Types.ObjectId());
const financeOnly = Object.fromEntries(MODULES.map((key) => [key, key === "financeiro" ? "all" : "none"]));
const financeiro: CustomRoleInfo & { orgId: string } = { _id: new Types.ObjectId(), orgId, name: "Financeiro", base: "seller", access: financeOnly };
const roles = new Map([[String(financeiro._id), financeiro]]);

describe("funções personalizadas", () => {
  it("vínculos antigos (sem função personalizada) mantêm exatamente o mesmo acesso", () => {
    const saved = { crm: "all", financeiro: "own" } as const;
    expect(accessLevels({ role: "seller", access: saved }, null)).toEqual(accessLevels({ role: "seller", access: saved }));
    expect(accessLevels({ role: "manager", access: {} })).toEqual(defaultAccess("manager"));
    expect(roleNameOf({ role: "manager", roleId: null }, roles)).toBe("Gestor");
  });

  it("sem ajustes por pessoa, vale o padrão da função", () => {
    const levels = accessLevels({ role: "seller", access: {} }, financeiro);
    expect(levels.financeiro).toBe("all");
    expect(levels.crm).toBe("none");
    expect(MODULES.filter((key) => levels[key] !== "none")).toEqual(["financeiro"]);
    expect(roleNameOf({ role: "seller", roleId: financeiro._id as Types.ObjectId }, roles)).toBe("Financeiro");
  });

  it("ajustes salvos no vínculo sobrepõem o padrão da função", () => {
    const levels = accessLevels({ role: "seller", access: { agenda: "own" } }, financeiro);
    expect(levels).toMatchObject({ financeiro: "all", agenda: "own", crm: "none" });
  });

  it("função com base que não é admin nunca dá acesso de admin; base admin vê tudo", () => {
    expect(roleAccess("seller", { access: Object.fromEntries(MODULES.map((key) => [key, "all"])) }).configuracoes).toBe("all");
    expect(new Set(Object.values(accessLevels({ role: "admin", access: { crm: "none" } }, financeiro)))).toEqual(new Set(["all"]));
  });

  it("função apagada/desconhecida volta ao padrão do papel", () => {
    expect(roleNameOf({ role: "seller", roleId: new Types.ObjectId() }, roles)).toBe("Vendedor");
    expect(accessLevels({ role: "seller", access: {} }, undefined)).toEqual(defaultAccess("seller"));
  });

  it("accessOverrides guarda só o que difere do padrão", () => {
    const defaults = roleAccess("seller", financeiro);
    expect(accessOverrides({ ...defaults, agenda: "own" }, defaults)).toEqual({ agenda: "own" });
    expect(accessOverrides(defaults, defaults)).toEqual({});
  });
});

describe("vínculo enviado pelo formulário de usuários", () => {
  it("roleId define o papel pela base da função e salva só os ajustes", () => {
    const access = { ...roleAccess("seller", financeiro), agenda: "own" };
    const result = membershipFrom({ roleId: String(financeiro._id), role: "admin", access }, orgId, [financeiro]);
    expect(result.role).toBe("seller");
    expect(String(result.roleId)).toBe(String(financeiro._id));
    expect(result.access).toEqual({ agenda: "own" });
  });

  it("função de outra empresa é ignorada", () => {
    const result = membershipFrom({ roleId: String(financeiro._id), role: "manager" }, String(new Types.ObjectId()), [financeiro]);
    expect(result.role).toBe("manager");
    expect(result.roleId).toBeNull();
    expect(result.access).toEqual(defaultAccess("manager"));
  });

  it("formato antigo (só role/access) continua igual, sem função personalizada", () => {
    const result = membershipFrom({ role: "seller", access: { crm: "all" } }, orgId, [financeiro]);
    expect(result.roleId).toBeNull();
    expect(result.access).toEqual({ ...defaultAccess("seller"), crm: "all" });
  });

  it("sem roleId nem role no corpo, mantém a função e os ajustes atuais", () => {
    const current = { role: "seller" as const, roleId: financeiro._id as Types.ObjectId, access: { agenda: "own" as const } };
    const result = membershipFrom({}, orgId, [financeiro], current);
    expect(String(result.roleId)).toBe(String(financeiro._id));
    expect(result.access).toEqual({ agenda: "own" });
  });
});

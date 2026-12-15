import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { TtlCache, invalidateAuthCache, orgCache, userCache } from "./authCache";
import { deploymentKey } from "./bootstrap";

describe("TtlCache", () => {
  it("devolve uma cópia nova a cada leitura, com ObjectId de verdade", () => {
    const cache = new TtlCache(1000);
    const id = new Types.ObjectId();
    cache.set("u", { _id: id, memberships: [{ orgId: id, role: "admin" }] }, 0);
    const first = cache.get<{ _id: Types.ObjectId; memberships: { role: string }[] }>("u", 10)!;
    first.memberships[0].role = "seller";
    const second = cache.get<{ _id: Types.ObjectId; memberships: { role: string }[] }>("u", 10)!;
    expect(second.memberships[0].role).toBe("admin");
    expect(second._id).toBeInstanceOf(Types.ObjectId);
    expect(String(second._id)).toBe(String(id));
  });

  it("expira depois do ttl", () => {
    const cache = new TtlCache(1000);
    cache.set("k", { a: 1 }, 0);
    expect(cache.get("k", 999)).toEqual({ a: 1 });
    expect(cache.get("k", 1000)).toBeUndefined();
  });

  it("invalidateAuthCache limpa usuário e empresas", () => {
    userCache.set("u", { a: 1 });
    orgCache.set("orgs:active", [{ b: 2 }]);
    invalidateAuthCache();
    expect(userCache.get("u")).toBeUndefined();
    expect(orgCache.get("orgs:active")).toBeUndefined();
  });
});

describe("deploymentKey", () => {
  it("usa o id do deploy da Vercel e fica vazio fora dela", () => {
    expect(deploymentKey({ VERCEL_DEPLOYMENT_ID: "dpl_1", VERCEL_GIT_COMMIT_SHA: "abc" } as NodeJS.ProcessEnv)).toBe("dpl_1");
    expect(deploymentKey({ VERCEL_GIT_COMMIT_SHA: "abc" } as NodeJS.ProcessEnv)).toBe("abc");
    expect(deploymentKey({} as NodeJS.ProcessEnv)).toBe("");
  });
});

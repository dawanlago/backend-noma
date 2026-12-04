import type { Request } from "express";
import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { projectScope, seesAllProjects } from "./projectAccess";

const userId = new Types.ObjectId();
const req = (level?: string, role = "seller") =>
  ({ user: { _id: userId, role }, access: level ? { levels: { projetos: level } } : undefined }) as unknown as Request;

describe("projetos: alcance", () => {
  it("'Só os meus' inclui responsável, supervisão e equipe", () => {
    expect(projectScope(req("own"))).toEqual({ $or: [{ ownerId: userId }, { supervisorId: userId }, { memberIds: userId }] });
  });

  it("'Todos' vê tudo; sem acesso não vê nada", () => {
    expect(projectScope(req("all"))).toEqual({});
    expect(seesAllProjects(req("all"))).toBe(true);
    expect(projectScope(req("none"))).toEqual({ _id: null });
  });
});

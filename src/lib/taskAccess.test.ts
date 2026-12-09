import type { Request } from "express";
import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { addedMembers, memberFilter, memberOrStepFilter, normalizeAssignees, taskListScope, taskRecordScope, withMembers } from "./taskAccess";

const adminId = new Types.ObjectId();
const sellerId = new Types.ObjectId();
const otherId = new Types.ObjectId();

function request(role: string, userId: Types.ObjectId, query: Record<string, unknown> = {}) {
  return { user: { _id: userId, role }, query } as unknown as Request;
}

describe("escopo das atividades com membros", () => {
  it("usuário comum vê as atividades em que é responsável ou membro", () => {
    expect(taskListScope(request("seller", sellerId))).toEqual({ $or: [{ ownerId: sellerId }, { assigneeIds: sellerId }, { "steps.assigneeId": sellerId }] });
    expect(taskRecordScope(request("seller", sellerId))).toEqual({ $or: [{ ownerId: sellerId }, { assigneeIds: sellerId }, { "steps.assigneeId": sellerId }] });
  });

  it("usuário comum não consegue ver as de outra pessoa pelo filtro", () => {
    expect(taskListScope(request("seller", sellerId, { ownerId: String(otherId) }))).toEqual(memberOrStepFilter(sellerId));
  });

  it("admin vê tudo e o filtro por pessoa inclui onde ela é membro", () => {
    expect(taskListScope(request("admin", adminId))).toEqual({});
    expect(taskRecordScope(request("admin", adminId))).toEqual({});
    expect(taskListScope(request("admin", adminId, { ownerId: String(sellerId) }))).toEqual(memberOrStepFilter(String(sellerId)));
  });

  it("withMembers preserva o resto do escopo", () => {
    expect(withMembers({ ownerId: sellerId, done: false })).toEqual({ done: false, $or: [{ ownerId: sellerId }, { assigneeIds: sellerId }] });
    expect(withMembers({ done: true })).toEqual({ done: true });
  });
});

describe("normalizeAssignees", () => {
  it("ignora ids inválidos, repetidos e o próprio responsável", () => {
    const result = normalizeAssignees([String(sellerId), String(sellerId), "x", 3, String(adminId), { $ne: null }], adminId);
    expect(result.map(String)).toEqual([String(sellerId)]);
  });

  it("aceita só listas e limita a quantidade", () => {
    expect(normalizeAssignees("abc")).toEqual([]);
    const many = Array.from({ length: 30 }, () => String(new Types.ObjectId()));
    expect(normalizeAssignees(many)).toHaveLength(20);
  });
});

describe("addedMembers", () => {
  it("avisa só quem entrou agora, sem quem fez a alteração", () => {
    expect(addedMembers([sellerId], [sellerId, otherId, adminId], adminId)).toEqual([String(otherId)]);
    expect(addedMembers([sellerId, otherId], [otherId], adminId)).toEqual([]);
  });
});

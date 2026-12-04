import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { MAX_UPDATE_LENGTH, canDeleteUpdate, updateText, updatesFilter } from "./projectUpdates";

const author = new Types.ObjectId();
const other = new Types.ObjectId();
const projectId = new Types.ObjectId();
const taskId = new Types.ObjectId();

describe("atualizações do dia", () => {
  it("texto obrigatório, aparado e limitado", () => {
    expect(updateText("  Corte base finalizado. ")).toBe("Corte base finalizado.");
    expect(updateText("   ")).toBe("");
    expect(updateText({ $gt: "" })).toBe("");
    expect(updateText("x".repeat(MAX_UPDATE_LENGTH + 10))).toHaveLength(MAX_UPDATE_LENGTH);
  });

  it("filtro por projeto e, opcionalmente, por demanda válida", () => {
    expect(updatesFilter(projectId)).toEqual({ projectId });
    expect(updatesFilter(String(projectId), String(taskId))).toEqual({ projectId, taskId });
    expect(updatesFilter(projectId, { $ne: null })).toEqual({ projectId });
    expect(updatesFilter(projectId, "abc")).toEqual({ projectId });
  });

  it("só o autor ou quem administra remove", () => {
    expect(canDeleteUpdate({ _id: author, role: "seller" }, { userId: String(author) })).toBe(true);
    expect(canDeleteUpdate({ _id: other, role: "seller" }, { userId: author })).toBe(false);
    expect(canDeleteUpdate({ _id: other, role: "admin" }, { userId: author })).toBe(true);
    expect(canDeleteUpdate({ _id: other, role: "seller" }, { userId: author }, true)).toBe(true);
  });
});

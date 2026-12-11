import { describe, expect, it } from "vitest";
import mongoose, { Schema, Types } from "mongoose";
import { buildAtomicUpdate, compactUpdate, isEmptyUpdate, syncStatusFields } from "./taskAtomic";

// Documento Mongoose de verdade (sem banco): o que o controller altera vira $set/$unset.
const StepSchema = new Schema({ text: String, done: Boolean });
const Doc = mongoose.model(
  "TaskAtomicTest",
  new Schema({ title: String, done: Boolean, status: String, doneAt: Date, labelIds: [Schema.Types.ObjectId], steps: [StepSchema], phaseId: Schema.Types.ObjectId }),
);

function loaded() {
  const doc = Doc.hydrate({
    _id: new Types.ObjectId(),
    __v: 6,
    title: "P06.12 - Bate bola",
    done: false,
    status: "todo",
    labelIds: [],
    steps: [{ _id: new Types.ObjectId(), text: "Corte", done: false }],
    phaseId: new Types.ObjectId(),
  });
  return doc;
}

describe("gravação atômica da demanda", () => {
  it("etiquetas viram um $set do array inteiro, sem a versão (__v)", () => {
    const doc = loaded();
    const label = new Types.ObjectId();
    doc.set("labelIds", [label]);
    const update = buildAtomicUpdate(doc);
    expect(Object.keys(update.$set)).toEqual(["labelIds"]);
    expect((update.$set.labelIds as unknown[]).map(String)).toEqual([String(label)]);
    expect(update.$set).not.toHaveProperty("__v");
    expect(compactUpdate(update)).not.toHaveProperty("$unset");
  });

  it("alterar uma etapa grava a lista de etapas; campo removido vira $unset", () => {
    const doc = loaded();
    doc.steps[0].done = true;
    doc.phaseId = undefined;
    const update = buildAtomicUpdate(doc);
    expect(update.$set.steps).toEqual([expect.objectContaining({ text: "Corte", done: true })]);
    expect(update.$unset).toEqual({ phaseId: 1 });
  });

  it("nada alterado = atualização vazia", () => {
    expect(isEmptyUpdate(buildAtomicUpdate(loaded()))).toBe(true);
  });

  it("concluir sincroniza status e data de finalização", () => {
    const doc = loaded();
    doc.done = true;
    const now = new Date("2026-12-10T12:00:00Z");
    syncStatusFields(doc as never, now);
    expect(doc.status).toBe("done");
    expect(doc.doneAt).toEqual(now);
    const update = buildAtomicUpdate(doc);
    expect(update.$set).toMatchObject({ done: true, status: "done", doneAt: now });
  });

  it("reabrir limpa a data de finalização", () => {
    const doc = Doc.hydrate({ _id: new Types.ObjectId(), done: true, status: "done", doneAt: new Date() });
    doc.done = false;
    syncStatusFields(doc as never);
    expect(doc.status).toBe("todo");
    expect(buildAtomicUpdate(doc).$unset).toEqual({ doneAt: 1 });
  });
});

import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { brDayBoundary, canTickFromNote, historyFilter, leadMentionView, mentionView, mentionedLeadIds, mentionedTaskIds, syncChecklistWithSteps } from "./noteMentions";
import { sanitizeLinks } from "./noteSpaces";
import { MAX_MENTIONED_TASKS, sanitizeChecklist, sanitizeLinks } from "./noteSpaces";

const taskId = new Types.ObjectId();
const stepA = new Types.ObjectId();
const stepB = new Types.ObjectId();
const task = {
  _id: taskId,
  title: "Corte do vídeo",
  done: false,
  dueDate: "2026-12-10",
  steps: [
    { _id: stepA, text: "Decupagem", done: true },
    { _id: stepB, text: "Montagem", done: false },
  ],
};

describe("demandas mencionadas no parecer", () => {
  it("guarda só ids válidos, sem repetir e com limite", () => {
    const id = String(taskId);
    expect(sanitizeLinks({ taskIds: [id, id, "abc", { $ne: null }] }).taskIds?.map(String)).toEqual([id]);
    const many = Array.from({ length: MAX_MENTIONED_TASKS + 5 }, () => String(new Types.ObjectId()));
    expect(sanitizeLinks({ taskIds: many }).taskIds).toHaveLength(MAX_MENTIONED_TASKS);
    expect(sanitizeLinks({ taskIds: "x" }).taskIds).toBeUndefined();
    expect(mentionedTaskIds({ taskIds: [taskId, taskId, "nope"] })).toEqual([String(taskId)]);
  });

  it("item do checklist só leva a etapa junto com a demanda", () => {
    const [linked, orphan] = sanitizeChecklist([
      { text: "Montagem", taskId: String(taskId), stepId: String(stepB) },
      { text: "Solto", stepId: String(stepB) },
    ]);
    expect(String(linked.taskId)).toBe(String(taskId));
    expect(String(linked.stepId)).toBe(String(stepB));
    expect(orphan.taskId).toBeUndefined();
    expect(orphan.stepId).toBeUndefined();
  });

  it("quem acessa a demanda vê as etapas; quem não acessa vê só o título", () => {
    const open = mentionView(task, true);
    expect(open.steps).toEqual([
      { _id: String(stepA), text: "Decupagem", done: true },
      { _id: String(stepB), text: "Montagem", done: false },
    ]);
    const hidden = mentionView(task, false);
    expect(hidden.title).toBe("Corte do vídeo");
    expect(hidden.steps).toEqual([]);
    expect(hidden.dueDate).toBe("");
  });

  it("marcar etapas pelo parecer exige editar o parecer e acessar a demanda", () => {
    expect(canTickFromNote(true, { accessible: true })).toBe(true);
    expect(canTickFromNote(false, { accessible: true })).toBe(false);
    expect(canTickFromNote(true, { accessible: false })).toBe(false);
  });

  it("itens ligados a etapas acompanham o estado atual da demanda", () => {
    const mentions = [mentionView(task, true)];
    const checklist = [
      { text: "Decupagem", done: false, taskId, stepId: stepA },
      { text: "Montagem", done: true, taskId, stepId: stepB },
      { text: "Demanda inteira", done: true, taskId },
      { text: "Livre", done: true },
    ];
    expect(syncChecklistWithSteps(checklist, mentions).map((item) => item.done)).toEqual([true, false, false, true]);
    // Sem acesso à demanda, o item fica como foi salvo.
    expect(syncChecklistWithSteps(checklist, [mentionView(task, false)]).map((item) => item.done)).toEqual([false, true, true, true]);
  });
});

describe("filtros do histórico de pareceres", () => {
  it("autor, vínculos e demanda (vínculo, menção ou item do checklist)", () => {
    const authorId = new Types.ObjectId();
    const projectId = new Types.ObjectId();
    const filter = historyFilter({ authorId: String(authorId), projectId: String(projectId), taskId: String(taskId), leadId: "abc" });
    expect(filter).toEqual([
      { ownerId: authorId },
      { "links.projectId": projectId },
      { $or: [{ "links.taskId": taskId }, { "links.taskIds": taskId }, { "checklist.taskId": taskId }] },
    ]);
  });

  it("negociação: vinculada ou mencionada", () => {
    const leadId = new Types.ObjectId();
    expect(historyFilter({ leadId: String(leadId) })).toEqual([{ $or: [{ "links.leadId": leadId }, { "links.leadIds": leadId }] }]);
  });

  it("ignora ids inválidos e operadores", () => {
    expect(historyFilter({ authorId: { $ne: null }, projectId: "x", from: "ontem" })).toEqual([]);
  });

  it("período em dias do horário de Brasília (fim inclusivo)", () => {
    expect(brDayBoundary("2026-12-04")?.toISOString()).toBe("2026-12-04T03:00:00.000Z");
    expect(brDayBoundary("2026-12-04", true)?.toISOString()).toBe("2026-12-05T03:00:00.000Z");
    const [range] = historyFilter({ from: "2026-12-01", to: "2026-12-04" });
    expect(range).toEqual({ createdAt: { $gte: new Date("2026-12-01T03:00:00.000Z"), $lt: new Date("2026-12-05T03:00:00.000Z") } });
    expect(historyFilter({ to: "2026-12-04" })).toEqual([{ createdAt: { $lt: new Date("2026-12-05T03:00:00.000Z") } }]);
  });

  it("status do checklist", () => {
    expect(historyFilter({ checklist: "completo" })).toEqual([{ "checklist.0": { $exists: true } }, { checklist: { $not: { $elemMatch: { done: false } } } }]);
    expect(historyFilter({ checklist: "incompleto" })).toEqual([{ checklist: { $elemMatch: { done: false } } }]);
    expect(historyFilter({ checklist: "outro" })).toEqual([]);
  });
});

describe("negociações mencionadas", () => {
  const leadId = new Types.ObjectId();

  it("links.leadIds: só ids válidos, sem repetir", () => {
    const links = sanitizeLinks({ leadIds: [String(leadId), String(leadId), "x", 3] });
    expect(links.leadIds).toEqual([leadId]);
    expect(mentionedLeadIds({ leadIds: [leadId, String(leadId), "nope"] })).toEqual([String(leadId)]);
  });

  it("quem não acessa a negociação vê só o nome", () => {
    const lead = { _id: leadId, name: "Clínica Sol", status: "open", value: 12000 };
    expect(leadMentionView(lead, "Proposta", true)).toEqual({ _id: String(leadId), name: "Clínica Sol", stageName: "Proposta", status: "open", value: 12000, accessible: true });
    expect(leadMentionView(lead, "Proposta", false)).toEqual({ _id: String(leadId), name: "Clínica Sol", stageName: "", status: "", value: 0, accessible: false });
  });
});

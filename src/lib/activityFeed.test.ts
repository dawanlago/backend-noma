import { describe, expect, it } from "vitest";
import {
  feedLimit,
  leadEvents,
  mergeFeed,
  noteEvents,
  projectUpdateEvents,
  taskEvents,
  timeEvents,
  type FeedProject,
} from "./activityFeed";

const since = new Date("2026-12-01T00:00:00Z");
const project: FeedProject = { _id: "p1", name: "Clipe Verão", phases: [{ _id: "ph2", name: "Aprovação" }] };
const projects = new Map([["p1", project]]);
const names = new Map([["u1", "Edu Dias"]]);

describe("taskEvents", () => {
  it("criada, concluída e movida para a etapa do projeto", () => {
    const events = taskEvents(
      [
        { _id: "t1", title: "Corte final", ownerId: "u1", projectId: "p1", phaseId: "ph2", done: false, createdAt: new Date("2026-12-02T10:00:00Z"), updatedAt: new Date("2026-12-03T09:00:00Z") },
        { _id: "t2", title: "Ligar cliente", ownerId: "u1", done: true, createdAt: new Date("2026-11-20T10:00:00Z"), doneAt: new Date("2026-12-03T08:00:00Z"), updatedAt: new Date("2026-12-03T08:00:00Z") },
      ],
      projects,
      names,
      since,
    );
    expect(events.map((e) => e.kind).sort()).toEqual(["task_created", "task_done", "task_moved"]);
    const moved = events.find((e) => e.kind === "task_moved")!;
    expect(moved.text).toBe('Edu moveu "Corte final" para Aprovação');
    expect(moved.module).toBe("Projetos");
    expect(moved.link).toBe("/projetos/p1?demanda=t1");
    const done = events.find((e) => e.kind === "task_done")!;
    expect(done.module).toBe("Atividades");
    expect(done.link).toBe("/atividades?tarefa=t2");
  });

  it("ignora o que é anterior à janela e a edição logo após criar", () => {
    const events = taskEvents(
      [{ _id: "t3", title: "Velha", ownerId: "u1", projectId: "p1", phaseId: "ph2", createdAt: new Date("2026-11-01T10:00:00Z"), updatedAt: new Date("2026-11-01T10:00:10Z") }],
      projects,
      names,
      since,
    );
    expect(events).toEqual([]);
  });
});

describe("outras fontes", () => {
  it("histórico do lead dentro da janela", () => {
    const events = leadEvents(
      [{ _id: "l1", name: "Acme", history: [{ at: new Date("2026-11-01"), text: "antigo", userName: "Ana" }, { at: new Date("2026-12-02"), text: 'Movida para "Proposta" (Vendas)', userName: "Ana" }] }],
      since,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ module: "CRM", actorName: "Ana", link: "/crm/l1", text: 'Lead "Acme": Movida para "Proposta" (Vendas)' });
  });

  it("notas, timers e atualizações de projeto", () => {
    expect(noteEvents([{ _id: "n1", title: "Sem título", ownerId: "u1", createdAt: new Date("2026-12-03") }], names, since)[0].text).toBe("Nota do dia publicada");
    expect(noteEvents([{ _id: "n2", title: "Material", kind: "parecer", ownerId: "u1", createdAt: new Date("2026-12-03") }], names, since)[0]).toMatchObject({ text: 'Parecer "Material" publicado', actorName: "Edu Dias" });
    expect(timeEvents([{ _id: "e1", userId: "u1", userName: "Edu Dias", projectId: "p1", startedAt: new Date("2026-12-03") }], projects, since)[0].text).toBe("Edu iniciou o timer em Clipe Verão");
    // Atualização de um projeto que a pessoa não acessa fica de fora.
    expect(projectUpdateEvents([{ _id: "u", projectId: "p9", text: "x", createdAt: new Date("2026-12-03") }], projects, since)).toEqual([]);
    expect(projectUpdateEvents([{ _id: "u", projectId: "p1", userName: "Bia", text: "Render ok", createdAt: new Date("2026-12-03") }], projects, since)[0].text).toBe("Atualização em Clipe Verão: Render ok");
  });
});

describe("mergeFeed", () => {
  it("junta, remove repetidos, ordena do mais recente e corta", () => {
    const base = { kind: "lead" as const, module: "CRM" as const, text: "", actorName: "" };
    const feed = mergeFeed(
      [
        [{ ...base, id: "a", at: new Date("2026-12-01") }, { ...base, id: "b", at: new Date("2026-12-03") }],
        [{ ...base, id: "a", at: new Date("2026-12-01") }, { ...base, id: "c", at: new Date("2026-12-02") }],
      ],
      2,
    );
    expect(feed.map((e) => e.id)).toEqual(["b", "c"]);
  });

  it("limite saneado", () => {
    expect(feedLimit(undefined)).toBe(20);
    expect(feedLimit("4")).toBe(4);
    expect(feedLimit("500")).toBe(100);
    expect(feedLimit("-1")).toBe(20);
  });
});

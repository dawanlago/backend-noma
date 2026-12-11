import { beforeEach, describe, expect, it, vi } from "vitest";

// Google e banco simulados: nada sai da máquina.
const mocks = vi.hoisted(() => ({
  calendarRequest: vi.fn(),
  accessToken: vi.fn(async () => "token"),
  tasks: [] as Record<string, unknown>[],
  updates: [] as { filter: unknown; update: unknown; options: unknown }[],
  state: { syncToken: "", lastPulledAt: undefined as Date | undefined, lastError: "", save: vi.fn(async () => undefined) },
}));

vi.mock("../config/env", () => ({
  env: { google: { clientId: "id", clientSecret: "secret", redirectUri: "https://api.exemplo.com/api/google/callback" }, frontendUrl: "https://app.exemplo.com" },
}));
vi.mock("./googleCalendar", async (original) => ({
  ...(await original<typeof import("./googleCalendar")>()),
  accessToken: mocks.accessToken,
  calendarRequest: mocks.calendarRequest,
}));
vi.mock("../models/Task", () => {
  const chain = (result: unknown) => ({ select: () => chain(result), lean: () => chain(result), exec: async () => result });
  return {
    default: {
      find: (filter: { googleEventId: { $in: string[] } }) => chain(mocks.tasks.filter((task) => filter.googleEventId.$in.includes(task.googleEventId as string))),
      updateOne: (filter: unknown, update: unknown, options: unknown) => {
        mocks.updates.push({ filter, update, options });
        return { exec: async () => ({}) };
      },
    },
  };
});
vi.mock("../models/GoogleCalendarSync", () => ({
  default: Object.assign(
    function GoogleCalendarSync() {
      return mocks.state;
    },
    { findOne: async () => mocks.state, deleteOne: async () => ({}) },
  ),
}));

import { eventBody } from "./googleCalendar";
import { eventToTaskChange, htmlToText, localDateTime, notesFromDescription, pullChanges, webhookUrl, type GoogleEvent } from "./googleCalendarSync";

const baseTask = {
  title: "Reunião com cliente",
  notes: "Levar proposta",
  dueDate: "2026-12-12",
  time: "10:00",
  duration: 60,
  googleEtag: '"etag-1"',
  updatedAt: new Date("2026-12-10T12:00:00Z"),
};

/** Como o Google devolve o evento que o Noma criou a partir da atividade. */
function eventFromTask(task: typeof baseTask, extra: Partial<GoogleEvent> = {}): GoogleEvent {
  const body = eventBody({ ...task, done: false }, { id: "lead1", name: "ACME" });
  return {
    id: "evt1",
    etag: task.googleEtag,
    status: "confirmed",
    summary: body.summary,
    description: body.description,
    updated: "2026-12-10T12:00:05Z",
    start: { dateTime: `${body.start.dateTime}-03:00`, timeZone: "America/Sao_Paulo" },
    end: { dateTime: `${body.end.dateTime}-03:00`, timeZone: "America/Sao_Paulo" },
    ...extra,
  };
}

describe("localDateTime", () => {
  it("converte para o horário de Brasília", () => {
    expect(localDateTime("2026-12-12T13:30:00Z")).toEqual({ date: "2026-12-12", time: "10:30" });
    expect(localDateTime("2026-12-12T01:00:00Z")).toEqual({ date: "2026-12-11", time: "22:00" });
    expect(localDateTime("2026-12-12T10:00:00-03:00")).toEqual({ date: "2026-12-12", time: "10:00" });
  });
  it("valor inválido devolve null", () => {
    expect(localDateTime("ontem")).toBeNull();
  });
});

describe("notesFromDescription", () => {
  it("tira o rodapé do Noma e o link da negociação", () => {
    const description = "Levar proposta\n\nNegociação: ACME\nhttps://app.exemplo.com/crm/lead1\n\nCriado pelo Noma.";
    expect(notesFromDescription(description)).toBe("Levar proposta");
  });
  it("aceita descrição em HTML (editada pelo site do Google)", () => {
    expect(htmlToText("Linha 1<br>Linha &amp; 2")).toBe("Linha 1\nLinha & 2");
    expect(notesFromDescription("Nova pauta<br><br>Criado pelo Noma.")).toBe("Nova pauta");
  });
  it("sem descrição = sem anotações", () => {
    expect(notesFromDescription(undefined)).toBe("");
  });
});

describe("eventToTaskChange", () => {
  it("o evento exatamente como o Noma enviou não muda nada (sem laço)", () => {
    // Etag novo (ex.: o Google mexeu em algo interno), mas os campos são os mesmos: só atualiza o etag.
    expect(eventToTaskChange(eventFromTask(baseTask, { etag: '"etag-2"' }), baseTask)).toEqual({
      action: "update",
      set: { googleEtag: '"etag-2"' },
      changed: [],
    });
  });

  it("mesmo etag da nossa última escrita é ignorado", () => {
    const event = eventFromTask(baseTask, { start: { dateTime: "2026-12-12T15:00:00-03:00" } });
    expect(eventToTaskChange(event, baseTask)).toEqual({ action: "skip", reason: "own-change" });
  });

  it("aplica novo horário, data e duração feitos no Google", () => {
    const event = eventFromTask(baseTask, {
      etag: '"etag-9"',
      start: { dateTime: "2026-12-13T14:30:00-03:00" },
      end: { dateTime: "2026-12-13T15:00:00-03:00" },
    });
    const change = eventToTaskChange(event, baseTask);
    expect(change).toEqual({
      action: "update",
      set: { dueDate: "2026-12-13", time: "14:30", duration: 30, googleEtag: '"etag-9"' },
      changed: ["dueDate", "time", "duration"],
    });
  });

  it("aplica título (sem o ✓) e descrição", () => {
    const event = eventFromTask(baseTask, { etag: '"etag-3"', summary: "✓ Reunião remarcada", description: "Pauta nova\n\nCriado pelo Noma." });
    const change = eventToTaskChange(event, baseTask);
    expect(change.action).toBe("update");
    if (change.action === "update") {
      expect(change.set).toMatchObject({ title: "Reunião remarcada", notes: "Pauta nova" });
      expect(change.changed).toEqual(["title", "notes"]);
    }
  });

  it("se a atividade mudou no Noma depois do evento, vale a do Noma", () => {
    const event = eventFromTask(baseTask, { etag: '"etag-4"', updated: "2026-12-10T11:00:00Z", start: { dateTime: "2026-12-20T09:00:00-03:00" } });
    expect(eventToTaskChange(event, baseTask)).toEqual({ action: "skip", reason: "noma-newer" });
  });

  it("evento apagado no Google desvincula a atividade", () => {
    expect(eventToTaskChange({ id: "evt1", status: "cancelled" }, baseTask)).toEqual({ action: "detach" });
  });

  it("evento de dia inteiro só muda a data (mantém a hora)", () => {
    const event = eventFromTask(baseTask, { etag: '"etag-5"', start: { date: "2026-12-15" }, end: { date: "2026-12-16" } });
    const change = eventToTaskChange(event, baseTask);
    expect(change).toEqual({ action: "update", set: { dueDate: "2026-12-15", googleEtag: '"etag-5"' }, changed: ["dueDate"] });
  });
});

describe("pullChanges", () => {
  beforeEach(() => {
    mocks.calendarRequest.mockReset();
    mocks.updates.length = 0;
    mocks.state.syncToken = "old-token";
    mocks.state.lastError = "";
    mocks.tasks = [{ _id: "t1", googleEventId: "evt1", ...baseTask }];
  });

  const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

  it("token vencido (410) refaz a leitura completa, aplica a mudança e guarda o novo token", async () => {
    mocks.calendarRequest
      .mockResolvedValueOnce(json(410, {}))
      .mockResolvedValueOnce(
        json(200, { items: [eventFromTask(baseTask, { etag: '"etag-7"', start: { dateTime: "2026-12-12T16:00:00-03:00" }, end: { dateTime: "2026-12-12T17:00:00-03:00" } })], nextPageToken: "p2" }),
      )
      .mockResolvedValueOnce(json(200, { items: [{ id: "evento-de-outra-pessoa", etag: "x", status: "confirmed" }], nextSyncToken: "new-token" }));

    const result = await pullChanges("u1");

    expect(result).toMatchObject({ status: "ok", events: 2, updated: 1, detached: 0 });
    expect(String(mocks.calendarRequest.mock.calls[0][2])).toContain("syncToken=old-token");
    expect(String(mocks.calendarRequest.mock.calls[1][2])).not.toContain("syncToken");
    expect(String(mocks.calendarRequest.mock.calls[2][2])).toContain("pageToken=p2");
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0].update).toEqual({ $set: { time: "16:00", googleEtag: '"etag-7"' }, $unset: { remindedAt: 1 } });
    expect(mocks.state.syncToken).toBe("new-token");
  });

  it("nossa própria alteração voltando do Google não grava nada", async () => {
    mocks.calendarRequest.mockResolvedValueOnce(json(200, { items: [eventFromTask(baseTask)], nextSyncToken: "t2" }));
    const result = await pullChanges("u1");
    expect(result).toMatchObject({ status: "ok", updated: 0 });
    expect(mocks.updates).toHaveLength(0);
    expect(mocks.state.syncToken).toBe("t2");
  });

  it("evento apagado marca a atividade como desvinculada", async () => {
    mocks.calendarRequest.mockResolvedValueOnce(json(200, { items: [{ id: "evt1", status: "cancelled" }], nextSyncToken: "t3" }));
    const result = await pullChanges("u1");
    expect(result.detached).toBe(1);
    expect(mocks.updates[0].update).toEqual({ $set: { googleEventId: "", googleEtag: "", googleDetached: true } });
  });

  it("erro do Google não perde o token anterior", async () => {
    mocks.calendarRequest.mockResolvedValueOnce(json(500, {}));
    const result = await pullChanges("u1");
    expect(result.status).toBe("error");
    expect(mocks.state.syncToken).toBe("old-token");
    expect(mocks.state.lastError).toContain("500");
  });
});

describe("webhookUrl", () => {
  it("deriva do endereço de retorno do OAuth", () => {
    expect(webhookUrl()).toBe("https://api.exemplo.com/api/google/webhook");
  });
});

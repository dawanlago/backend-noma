import { beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";

const findArea = vi.fn();
const findScript = vi.fn();
const findDelivery = vi.fn();

vi.mock("../models/ClientArea", () => ({
  ClientArea: { findOne: (...args: unknown[]) => findArea(...args), updateOne: vi.fn() },
  ClientScript: { findOne: (...args: unknown[]) => findScript(...args), find: vi.fn(async () => []) },
  ClientDelivery: { findOne: (...args: unknown[]) => findDelivery(...args) },
  ClientRecording: { findOne: vi.fn() },
  ClientMeeting: { findOne: vi.fn() },
  ClientMessage: { create: vi.fn() },
}));
vi.mock("../lib/clientAreaData", () => ({
  buildSnapshot: vi.fn(),
  logActivity: vi.fn(),
  moveTaskToStep: vi.fn(),
  notifyTeam: vi.fn(),
  recordingScripts: vi.fn(() => []),
  scriptRef: vi.fn(),
  shortDate: (value: string) => value,
}));

const { publicArea, approvePublicScript, addPublicDeliveryComment, requestPublicDeliveryChanges } = await import("./clientArea.controller");
const { newAreaToken } = await import("../lib/clientArea");
const { currentOrgId } = await import("../lib/tenant");

function mockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    locals: {} as Record<string, unknown>,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    setHeader(key: string, value: string) {
      this.headers[key] = value;
    },
  };
  return res;
}

const req = (params: Record<string, string>, body: unknown = {}, method = "GET") => ({ params, body, method, headers: {}, ip: `10.0.0.${Math.floor(Math.random() * 250)}` }) as never;

describe("área do cliente: acesso pelo token", () => {
  beforeEach(() => {
    findArea.mockReset();
    findScript.mockReset();
    findDelivery.mockReset();
  });

  it("token fora do formato responde 404 sem consultar o banco", async () => {
    const res = mockRes();
    const next = vi.fn();
    await publicArea(req({ token: "abc" }), res as never, next);
    expect(res.statusCode).toBe(404);
    expect(findArea).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("só abre link ativo e roda dentro da empresa da área", async () => {
    const token = newAreaToken();
    findArea.mockResolvedValueOnce(null);
    const closed = mockRes();
    await publicArea(req({ token }), closed as never, vi.fn());
    expect(findArea).toHaveBeenCalledWith({ token, isActive: true });
    expect(closed.statusCode).toBe(404);

    const orgId = new Types.ObjectId();
    findArea.mockResolvedValueOnce({ _id: new Types.ObjectId(), orgId });
    const open = mockRes();
    let org: string | undefined;
    await publicArea(req({ token }), open as never, () => {
      org = currentOrgId();
    });
    expect(org).toBe(String(orgId));
  });

  it("limita acessos repetidos (429)", async () => {
    const token = newAreaToken();
    findArea.mockResolvedValue(null);
    const fixed = { params: { token }, body: {}, method: "POST", headers: {}, ip: "10.9.9.9" } as never;
    let last = mockRes();
    for (let i = 0; i < 31; i += 1) {
      last = mockRes();
      await publicArea(fixed, last as never, vi.fn());
    }
    expect(last.statusCode).toBe(429);
  });

  it("ações procuram o item sempre dentro da área do token", async () => {
    const areaId = new Types.ObjectId();
    const scriptId = new Types.ObjectId();
    findScript.mockResolvedValueOnce(null);
    const res = mockRes();
    res.locals.clientArea = { _id: areaId, name: "Clínica" };
    await approvePublicScript(req({ id: String(scriptId) }, {}, "POST"), res as never, vi.fn());
    expect(findScript).toHaveBeenCalledWith({ _id: String(scriptId), areaId });
    expect(res.statusCode).toBe(404);
  });

  it("roteiro em elaboração não pode ser aprovado", async () => {
    const save = vi.fn();
    findScript.mockResolvedValueOnce({ status: "elaboracao", save });
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await approvePublicScript(req({ id: String(new Types.ObjectId()) }, {}, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(409);
    expect(save).not.toHaveBeenCalled();
  });

  it("entrega: ajustes sem comentário são recusados e entrega fechada não aceita comentário", async () => {
    const area = { _id: new Types.ObjectId(), name: "Clínica" };
    findDelivery.mockResolvedValueOnce({ status: "revisar", comments: [], save: vi.fn() });
    const noComments = mockRes();
    noComments.locals.clientArea = area;
    await requestPublicDeliveryChanges(req({ id: String(new Types.ObjectId()) }, {}, "POST"), noComments as never, vi.fn());
    expect(noComments.statusCode).toBe(409);

    const save = vi.fn();
    findDelivery.mockResolvedValueOnce({ status: "aprovado", comments: [], save });
    const locked = mockRes();
    locked.locals.clientArea = area;
    await addPublicDeliveryComment(req({ id: String(new Types.ObjectId()) }, { seconds: 3, text: "Oi" }, "POST"), locked as never, vi.fn());
    expect(locked.statusCode).toBe(409);
    expect(save).not.toHaveBeenCalled();
  });
});

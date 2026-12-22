import { beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";

const findArea = vi.fn();
const findScript = vi.fn();
const findDelivery = vi.fn();
const newerDelivery = vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
const findApproval = vi.fn();
const cardStageNow = vi.fn();
const decideCard = vi.fn();

vi.mock("../models/ClientArea", () => ({
  ClientApproval: { findOne: (...args: unknown[]) => findApproval(...args) },
  ClientArea: { findOne: (...args: unknown[]) => findArea(...args), updateOne: vi.fn() },
  ClientScript: { findOne: (...args: unknown[]) => findScript(...args), find: vi.fn(async () => []) },
  ClientDelivery: { findOne: (...args: unknown[]) => findDelivery(...args), exists: (...args: unknown[]) => newerDelivery(...args) },
  ClientRecording: { findOne: vi.fn() },
  ClientMeeting: { findOne: vi.fn() },
  ClientMessage: { create: vi.fn() },
}));
vi.mock("../lib/clientAreaData", () => ({
  buildSnapshot: vi.fn(),
  logActivity: vi.fn(),
  cardStageNow: (...args: unknown[]) => cardStageNow(...args),
  decideCard: (...args: unknown[]) => decideCard(...args),
  notifyTeam: vi.fn(),
  recordingScripts: vi.fn(() => []),
  scriptRef: vi.fn(),
  shortDate: (value: string) => value,
}));

const { publicArea, approvePublicScript, addPublicDeliveryComment, requestPublicDeliveryChanges, approvePublicApproval, requestPublicApprovalChanges, approvePublicDelivery } =
  await import("./clientArea.controller");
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

describe("área do cliente: aprovações pelo cartão", () => {
  beforeEach(() => {
    findApproval.mockReset();
    findDelivery.mockReset();
    cardStageNow.mockReset();
    decideCard.mockReset();
  });

  it("material é procurado só dentro da área do token", async () => {
    const areaId = new Types.ObjectId();
    const id = new Types.ObjectId();
    findApproval.mockResolvedValueOnce(null);
    const res = mockRes();
    res.locals.clientArea = { _id: areaId, name: "Clínica" };
    await approvePublicApproval(req({ id: String(id) }, {}, "POST"), res as never, vi.fn());
    expect(findApproval).toHaveBeenCalledWith({ _id: String(id), areaId });
    expect(res.statusCode).toBe(404);
    expect(decideCard).not.toHaveBeenCalled();
  });

  it("aprovar move o cartão para a próxima etapa a partir da etapa de antes da decisão", async () => {
    const taskId = new Types.ObjectId();
    const save = vi.fn();
    const approval = { status: "aguardando", kind: "imagem", title: "Capa", taskId, save } as Record<string, unknown>;
    findApproval.mockResolvedValueOnce(approval);
    cardStageNow.mockResolvedValueOnce("stage-revisao");
    decideCard.mockResolvedValueOnce({ stage: { name: "Entregue" } });
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await approvePublicApproval(req({ id: String(new Types.ObjectId()) }, {}, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(200);
    expect(approval.status).toBe("aprovado");
    expect(save).toHaveBeenCalled();
    expect(decideCard).toHaveBeenCalledWith(expect.anything(), taskId, "stage-revisao", "approve", expect.any(String));
    // A etapa de origem é lida antes de gravar a decisão.
    expect(cardStageNow.mock.invocationCallOrder[0]).toBeLessThan(save.mock.invocationCallOrder[0]!);
  });

  it("pedir ajustes exige comentário e volta o cartão com o texto", async () => {
    const empty = mockRes();
    empty.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await requestPublicApprovalChanges(req({ id: String(new Types.ObjectId()) }, { text: "  " }, "POST"), empty as never, vi.fn());
    expect(empty.statusCode).toBe(400);
    expect(findApproval).not.toHaveBeenCalled();

    const taskId = new Types.ObjectId();
    const approval = { status: "aguardando", kind: "material", title: "Logo", taskId, save: vi.fn() } as Record<string, unknown>;
    findApproval.mockResolvedValueOnce(approval);
    cardStageNow.mockResolvedValueOnce("stage-2");
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await requestPublicApprovalChanges(req({ id: String(new Types.ObjectId()) }, { text: "Trocar a cor" }, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(200);
    expect(approval.status).toBe("ajustes");
    expect(approval.clientComment).toBe("Trocar a cor");
    expect(decideCard).toHaveBeenCalledWith(expect.anything(), taskId, "stage-2", "changes", expect.stringContaining("Trocar a cor"), { label: "Ajuste do cliente" });
  });

  it("item já decidido não aceita nova decisão", async () => {
    const save = vi.fn();
    findApproval.mockResolvedValueOnce({ status: "aprovado", save });
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await approvePublicApproval(req({ id: String(new Types.ObjectId()) }, {}, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(409);
    expect(save).not.toHaveBeenCalled();
    expect(decideCard).not.toHaveBeenCalled();
  });

  it("aprovar a entrega avança o cartão (aprovado → próxima etapa)", async () => {
    const taskId = new Types.ObjectId();
    findDelivery.mockResolvedValueOnce({ status: "revisar", comments: [], taskId, title: "Vídeo 1", version: 1, save: vi.fn() });
    cardStageNow.mockResolvedValueOnce("stage-revisao");
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await approvePublicDelivery(req({ id: String(new Types.ObjectId()) }, {}, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(200);
    expect(decideCard).toHaveBeenCalledWith(expect.anything(), taskId, "stage-revisao", "approve", expect.any(String));
  });

  it("versão anterior não aceita aprovação quando já existe uma mais nova", async () => {
    const save = vi.fn();
    findDelivery.mockResolvedValueOnce({ status: "revisar", comments: [], taskId: new Types.ObjectId(), title: "Vídeo 1", version: 1, save });
    newerDelivery.mockResolvedValueOnce({ _id: new Types.ObjectId() });
    const res = mockRes();
    res.locals.clientArea = { _id: new Types.ObjectId(), name: "Clínica" };
    await approvePublicDelivery(req({ id: String(new Types.ObjectId()) }, {}, "POST"), res as never, vi.fn());
    expect(res.statusCode).toBe(409);
    expect(save).not.toHaveBeenCalled();
  });
});

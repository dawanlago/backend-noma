import { describe, expect, it, vi } from "vitest";
import {
  authorizationUrl,
  buildContaAzulEvent,
  ContaAzulClient,
  ContaAzulError,
  contaAzulConfig,
  dueDateWindows,
  exchangeCode,
  mapContaAzulItem,
  paymentMethodOf,
  planSync,
  type TokenSet,
} from "./contaAzul";

const config = { clientId: "cid", clientSecret: "secret", redirectUri: "https://api.exemplo.com/api/contaazul/callback" };

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function memoryStore(initial: TokenSet | null) {
  const saved: TokenSet[] = [];
  let current = initial;
  return {
    saved,
    load: async () => current,
    save: async (tokens: TokenSet) => {
      current = tokens;
      saved.push(tokens);
    },
  };
}

describe("Conta Azul: configuração e OAuth", () => {
  it("só fica configurada com client id, secret e redirect", () => {
    expect(contaAzulConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(contaAzulConfig({ CONTAAZUL_CLIENT_ID: "a", CONTAAZUL_CLIENT_SECRET: "b", CONTAAZUL_REDIRECT_URI: "https://x/cb" } as never)).toEqual({
      clientId: "a",
      clientSecret: "b",
      redirectUri: "https://x/cb",
    });
  });

  it("monta a URL de autorização com escopo, state e redirect", () => {
    const url = authorizationUrl(config, "STATE");
    expect(url.startsWith("https://login.contaazul.com/#/oauth/authorize?")).toBe(true);
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("cid");
    expect(params.get("redirect_uri")).toBe(config.redirectUri);
    expect(params.get("state")).toBe("STATE");
    expect(params.get("scope")).toBe("openid profile aws.cognito.signin.user.admin");
  });

  it("troca o code por tokens com Basic auth e form-urlencoded", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { access_token: "A1", refresh_token: "R1", expires_in: 3600 }));
    const tokens = await exchangeCode(config, "CODE", fetchMock, 1_000);
    expect(tokens).toEqual({ accessToken: "A1", refreshToken: "R1", expiresAt: 1_000 + 3_600_000 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api-v2.contaazul.com/oauth/token");
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("cid:secret").toString("base64")}`);
    const body = new URLSearchParams(String(init!.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("CODE");
    expect(body.get("redirect_uri")).toBe(config.redirectUri);
  });

  it("erro do token vira ContaAzulError que pede reconexão (invalid_grant)", async () => {
    const fetchMock = vi.fn(async () => json(400, { error: "invalid_grant", error_subtype: "access_revoked", error_description: "revogado" }));
    const error = await exchangeCode(config, "X", fetchMock).catch((err) => err);
    expect(error).toBeInstanceOf(ContaAzulError);
    expect(error.needsReconnect).toBe(true);
    expect(error.subtype).toBe("access_revoked");
  });
});

describe("Conta Azul: cliente da API", () => {
  it("renova o token expirado antes da chamada e guarda o refresh token novo (rotação)", async () => {
    const store = memoryStore({ accessToken: "OLD", refreshToken: "R1", expiresAt: 0 });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/oauth/token")) {
        expect(new URLSearchParams(String(init!.body)).get("refresh_token")).toBe("R1");
        return json(200, { access_token: "NEW", refresh_token: "R2", expires_in: 3600 });
      }
      expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer NEW");
      return json(200, { ok: true });
    });
    const client = new ContaAzulClient(config, store, fetchMock, () => 10_000);
    await client.request("GET", "/v1/financeiro/categorias");
    expect(store.saved).toEqual([{ accessToken: "NEW", refreshToken: "R2", expiresAt: 10_000 + 3_600_000 }]);
  });

  it("ao receber 401, renova uma vez e repete a chamada", async () => {
    const store = memoryStore({ accessToken: "A", refreshToken: "R1", expiresAt: Number.MAX_SAFE_INTEGER });
    let apiCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/oauth/token")) return json(200, { access_token: "B", refresh_token: "R2", expires_in: 3600 });
      apiCalls += 1;
      return apiCalls === 1 ? json(401, { error: "invalid_token" }) : json(200, { itens: [] });
    });
    const client = new ContaAzulClient(config, store, fetchMock, () => 0);
    await expect(client.request("GET", "/v1/x")).resolves.toEqual({ itens: [] });
    expect(apiCalls).toBe(2);
    expect(store.saved[0].refreshToken).toBe("R2");
  });

  it("respeita o Retry-After do 429", async () => {
    const store = memoryStore({ accessToken: "A", refreshToken: "R", expiresAt: Number.MAX_SAFE_INTEGER });
    const waits: number[] = [];
    let calls = 0;
    const fetchMock = vi.fn(async () => (++calls === 1 ? json(429, { error: "too_many_requests" }, { "Retry-After": "2" }) : json(200, { ok: 1 })));
    const client = new ContaAzulClient(config, store, fetchMock, () => 0, async (ms) => waits.push(ms));
    await client.request("GET", "/v1/x");
    expect(waits).toEqual([2000]);
  });

  it("sem conexão, avisa que precisa conectar", async () => {
    const client = new ContaAzulClient(config, memoryStore(null), vi.fn());
    const error = await client.request("GET", "/v1/x").catch((err) => err);
    expect(error).toBeInstanceOf(ContaAzulError);
    expect(error.needsReconnect).toBe(true);
  });

  it("lê todas as páginas da listagem", async () => {
    const store = memoryStore({ accessToken: "A", refreshToken: "R", expiresAt: Number.MAX_SAFE_INTEGER });
    const pages: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const page = new URL(url).searchParams.get("pagina")!;
      pages.push(page);
      return json(200, { itens: page === "1" ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }], itens_totais: 3 });
    });
    const client = new ContaAzulClient(config, store, fetchMock, () => 0);
    const items = await client.listAll("/v1/financeiro/contas-a-receber", { data_vencimento_de: "2026-01-01" }, 2);
    expect(items).toHaveLength(3);
    expect(pages).toEqual(["1", "2"]);
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("data_vencimento_de")).toBe("2026-01-01");
  });
});

describe("Conta Azul: mapeamento e dedupe", () => {
  it("converte conta a receber recebida, em aberto e parcial", () => {
    const base = { id: "p1", descricao: "Mensalidade", data_vencimento: "2026-11-10", total: 1500, categorias: [{ nome: "Serviços" }], cliente: { nome: "ACME" } };
    expect(mapContaAzulItem({ ...base, pago: 1500, nao_pago: 0, status: "RECEBIDO" }, "receber")).toMatchObject({
      externalId: "p1",
      type: "income",
      status: "received",
      paidAt: "2026-11-10",
      client: "ACME",
      category: "Serviços",
      value: 1500,
    });
    const open = mapContaAzulItem({ ...base, pago: 0, nao_pago: 1500, status: "EM_ABERTO" }, "receber");
    expect(open?.status).toBe("pending");
    expect(open?.paidAt).toBeUndefined();
    const partial = mapContaAzulItem({ ...base, pago: 500, nao_pago: 1000, status: "RECEBIDO_PARCIAL" }, "receber");
    expect(partial?.status).toBe("pending");
    expect(partial?.notes).toMatch(/parcialmente/);
  });

  it("conta a pagar vira despesa com fornecedor; ignora perdidas, canceladas e sem valor", () => {
    expect(
      mapContaAzulItem({ id: "d1", descricao: "Aluguel", data_vencimento: "2026-12-05", total: 2000, pago: 0, nao_pago: 2000, status: "ATRASADO", fornecedor: { nome: "Imobiliária" } }, "pagar"),
    ).toMatchObject({ type: "expense", status: "planned", client: "Imobiliária" });
    expect(mapContaAzulItem({ id: "x", data_vencimento: "2026-12-05", total: 10, status: "PERDIDO" }, "receber")).toBeNull();
    expect(mapContaAzulItem({ id: "x", data_vencimento: "2026-12-05", total: 10, status: "CANCELADO" }, "pagar")).toBeNull();
    expect(mapContaAzulItem({ id: "x", data_vencimento: "2026-12-05", total: 0 }, "pagar")).toBeNull();
  });

  it("dedupe por id externo: cria o novo, atualiza o alterado e ignora repetidos", () => {
    const mk = (id: string, updated: string) => mapContaAzulItem({ id, data_vencimento: "2026-01-01", total: 10, data_alteracao: updated }, "receber")!;
    const plan = planSync(
      [mk("a", "2026-12-01T10:00:00"), mk("b", "2026-12-02T10:00:00"), mk("c", "2026-11-01T10:00:00"), mk("a", "2026-12-01T10:00:00")],
      [
        { _id: "eb", externalId: "b", externalUpdatedAt: "2026-12-01T00:00:00" },
        { _id: "ec", externalId: "c", externalUpdatedAt: "2026-11-01T10:00:00" },
      ],
    );
    expect(plan.create.map((item) => item.externalId)).toEqual(["a"]);
    expect(plan.update.map((item) => item.id)).toEqual(["eb"]);
    expect(plan.unchanged).toBe(1);
  });

  it("divide o período em janelas de até 365 dias", () => {
    const windows = dueDateWindows("2026-12-11", 365, 365);
    expect(windows[0].from).toBe("2025-12-11");
    expect(windows.at(-1)!.to).toBe("2027-12-11");
    for (const window of windows) {
      const days = (Date.parse(window.to) - Date.parse(window.from)) / 86400_000;
      expect(days).toBeLessThanOrEqual(364);
    }
  });

  it("monta o evento financeiro para envio", () => {
    const body = buildContaAzulEvent(
      { _id: "e1", type: "expense", description: "Software", value: 100, interest: 5, date: "2026-12-20", payment: "Cartão de crédito" },
      { account: "acc", category: "cat", person: "p" },
    );
    expect(body).toMatchObject({ valor: 105, id_fornecedor: "p", conta_financeira: "acc", referencia_externa: "noma:e1", rateio: [{ id_categoria: "cat", valor: 105 }] });
    expect(body.condicao_pagamento.parcelas[0]).toMatchObject({ data_vencimento: "2026-12-20", detalhe_valor: { valor_bruto: 105 }, metodo_pagamento: "CARTAO_CREDITO" });
    expect(paymentMethodOf("Pix")).toBe("PIX_PAGAMENTO_INSTANTANEO");
    expect(paymentMethodOf("Cartão de débito")).toBe("CARTAO_DEBITO");
  });
});

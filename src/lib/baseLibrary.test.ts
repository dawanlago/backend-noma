import { describe, expect, it } from "vitest";
import { detectLink, looksLikePassword, monthlyTotal, normalizeTags, normalizeUrl, sanitizeReference, sanitizeWorkTool } from "./baseLibrary";

const ID = "64b7f0c2a1b2c3d4e5f60718";

describe("base: ferramentas de uso", () => {
  it("exige o nome e normaliza link, custo e data", () => {
    expect(sanitizeWorkTool({}).error).toBe("Informe o nome da ferramenta.");
    const result = sanitizeWorkTool({
      name: "  Adobe CC ",
      url: "adobe.com",
      monthlyCost: "289.9",
      renewalDate: "2027-01-10",
      userIds: [ID, ID, "x"],
      links: [{ label: "Fatura", url: "drive.google.com/x" }, { label: "vazio", url: "" }],
    });
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({
      name: "Adobe CC",
      url: "https://adobe.com/",
      monthlyCost: 289.9,
      renewalDate: "2027-01-10",
      userIds: [ID],
      status: "active",
      links: [{ label: "Fatura", url: "https://drive.google.com/x" }],
    });
  });

  it("recusa custo negativo, status e data inválidos", () => {
    expect(sanitizeWorkTool({ name: "X", monthlyCost: -1 }).error).toBe("Custo mensal inválido.");
    expect(sanitizeWorkTool({ name: "X", status: "paused" }).error).toBe("Status inválido.");
    expect(sanitizeWorkTool({ name: "X", renewalDate: "10/01/2027" }).error).toBe("Data de renovação inválida.");
    expect(sanitizeWorkTool({ name: "X", url: "javascript:alert(1)" }).error).toBe("Link da ferramenta inválido.");
  });

  it("não aceita senha no login nem nas observações", () => {
    expect(looksLikePassword("senha: 1234")).toBe(true);
    expect(looksLikePassword("conta da Lai (lai@noma.com)")).toBe(false);
    expect(sanitizeWorkTool({ name: "X", account: "lai@noma.com senha=abc" }).error).toMatch(/Não guarde senhas/);
    expect(sanitizeWorkTool({ name: "X", notes: "Password: abc" }).error).toMatch(/Não guarde senhas/);
  });

  it("edição parcial só mexe no que veio", () => {
    expect(sanitizeWorkTool({ status: "cancelled" }, true).data).toEqual({ status: "cancelled" });
    expect(sanitizeWorkTool({ name: "" }, true).error).toBe("Informe o nome da ferramenta.");
    expect(sanitizeWorkTool({ renewalDate: null }, true).data).toEqual({ renewalDate: "" });
  });

  it("guarda para que serve e a ferramenta ainda não assinada, sem somar no custo", () => {
    const result = sanitizeWorkTool({ name: "Frame.io", status: "wishlist", purpose: "  Revisão de vídeo ", monthlyCost: 75 });
    expect(result.data).toMatchObject({ status: "wishlist", purpose: "Revisão de vídeo", monthlyCost: 75 });
    expect(monthlyTotal([{ status: "wishlist", monthlyCost: 75 }, { monthlyCost: 10 }])).toBe(10);
  });

  it("soma só as ferramentas ativas", () => {
    expect(monthlyTotal([{ status: "active", monthlyCost: 10.1 }, { status: "cancelled", monthlyCost: 99 }, { status: "active", monthlyCost: 0.2 }])).toBe(10.3);
    expect(monthlyTotal([])).toBe(0);
  });
});

describe("base: banco de referências", () => {
  it("reconhece YouTube e monta a miniatura", () => {
    const thumb = "https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
    expect(detectLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")).toEqual({ provider: "youtube", thumbnail: thumb });
    expect(detectLink("youtu.be/dQw4w9WgXcQ")).toEqual({ provider: "youtube", thumbnail: thumb });
    expect(detectLink("https://youtube.com/shorts/dQw4w9WgXcQ")).toEqual({ provider: "youtube", thumbnail: thumb });
    expect(detectLink("https://youtube.com/@canal").thumbnail).toBe("");
  });

  it("reconhece Instagram, Vimeo, TikTok, Drive e outros", () => {
    expect(detectLink("https://www.instagram.com/reel/abc/").provider).toBe("instagram");
    expect(detectLink("https://vimeo.com/123456").provider).toBe("vimeo");
    expect(detectLink("https://www.tiktok.com/@x/video/1").provider).toBe("tiktok");
    expect(detectLink("https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view")).toEqual({
      provider: "drive",
      thumbnail: "https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMn&sz=w640",
    });
    expect(detectLink("https://behance.net/x").provider).toBe("other");
    expect(detectLink("")).toEqual({ provider: "", thumbnail: "" });
  });

  it("valida título, tipo, link/imagem e vínculos", () => {
    expect(sanitizeReference({ url: "https://x.com" }).error).toBe("Informe o título da referência.");
    expect(sanitizeReference({ title: "A", type: "gif", url: "https://x.com" }).error).toBe("Tipo de referência inválido.");
    expect(sanitizeReference({ title: "A", type: "video" }).error).toBe("Informe um link ou envie uma imagem.");
    // Roteiro pode ficar só com as observações.
    expect(sanitizeReference({ title: "A", type: "script", notes: "texto" }).error).toBeUndefined();
    expect(sanitizeReference({ title: "A", url: "https://x.com", clientId: "abc" }).error).toBe("Cliente inválido.");
    const ok = sanitizeReference({ title: "Reels", url: "https://youtu.be/dQw4w9WgXcQ", tags: ["#Luz", "luz", " Cor "], clientId: ID, projectId: "" });
    expect(ok.data).toMatchObject({ type: "video", provider: "youtube", tags: ["Luz", "Cor"], clientId: ID, projectId: null });
  });

  it("normaliza links e etiquetas", () => {
    expect(normalizeUrl("ftp://x")).toBe("");
    expect(normalizeUrl("site.com/a")).toBe("https://site.com/a");
    expect(normalizeTags("a, b,  A ,ação, acao")).toEqual(["a", "b", "ação"]);
  });
});

import { describe, expect, it } from "vitest";
import { clientIp, createRateLimiter, isScriptToken, linkMatches, newScriptToken, publicScriptData } from "./scriptShare";

describe("link público do roteiro", () => {
  it("gera tokens aleatórios no formato aceito", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newScriptToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toHaveLength(24);
      expect(isScriptToken(token)).toBe(true);
    }
  });

  it("recusa tokens fora do formato", () => {
    expect(isScriptToken("curto")).toBe(false);
    expect(isScriptToken("a".repeat(65))).toBe(false);
    expect(isScriptToken("abc$%^&*()abc$%^&*()")).toBe(false);
    expect(isScriptToken({ $ne: null })).toBe(false);
    expect(isScriptToken(undefined)).toBe(false);
  });

  it("só abre com o link ativo e o token atual (desativar ou gerar outro invalida o antigo)", () => {
    const token = newScriptToken();
    expect(linkMatches({ token, isActive: true }, token)).toBe(true);
    expect(linkMatches({ token, isActive: false }, token)).toBe(false);
    expect(linkMatches({ token: newScriptToken(), isActive: true }, token)).toBe(false);
    expect(linkMatches(null, token)).toBe(false);
  });

  it("expõe só o conteúdo, sem vínculos internos", () => {
    const result = publicScriptData(
      {
        title: "Reels 1",
        client: "ACME",
        briefingId: "a".repeat(24),
        contactId: "b".repeat(24),
        projectId: "c".repeat(24),
        taskId: "d".repeat(24),
        format: "9:16",
        notes: "Interno",
        scenes: [
          {
            id: "s1",
            description: "Abre",
            audio: "Oi",
            duration: "5s",
            notes: "Lente 35mm",
            images: [
              { id: "i1", url: "https://res.cloudinary.com/x.jpg", caption: "Ref" },
              { id: "i2", url: "javascript:alert(1)", caption: "" },
            ],
          },
          null,
        ],
      },
      { title: "Fallback" },
    );
    expect(Object.keys(result).sort()).toEqual(["client", "format", "notes", "scenes", "title"]);
    expect(result.notes).toBe("Interno");
    expect(result.scenes).toHaveLength(1);
    expect(result.scenes[0].notes).toBe("Lente 35mm");
    expect(result.scenes[0].images.map((image) => image.id)).toEqual(["i1"]);
  });

  it("esconde as observações quando pedido", () => {
    const result = publicScriptData({ notes: "Interno", scenes: [{ description: "A", notes: "Obs" }] }, { hideNotes: true, title: "Sem título" });
    expect(result.notes).toBe("");
    expect(result.scenes[0].notes).toBe("");
    expect(result.title).toBe("Sem título");
  });

  it("limita acessos por chave dentro da janela e libera na seguinte", () => {
    const limiter = createRateLimiter(3, 1000);
    expect([limiter.hit("a", 0), limiter.hit("a", 10), limiter.hit("a", 20), limiter.hit("a", 30)]).toEqual([true, true, true, false]);
    expect(limiter.hit("b", 30)).toBe(true);
    expect(limiter.retryAfter("a", 500)).toBe(1);
    expect(limiter.hit("a", 1000)).toBe(true);
  });

  it("não cresce sem limite de chaves", () => {
    const limiter = createRateLimiter(5, 1000, 100);
    for (let i = 0; i < 500; i += 1) limiter.hit(`k${i}`, i);
    expect(limiter.size()).toBeLessThanOrEqual(100);
  });

  it("lê o IP do proxy", () => {
    expect(clientIp({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }, "::1")).toBe("1.2.3.4");
    expect(clientIp({}, "::1")).toBe("::1");
  });
});

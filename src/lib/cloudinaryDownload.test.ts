import { describe, expect, it } from "vitest";
import { mimeFromName, parseAssetUrl, privateDownloadUrl, signParams } from "./cloudinary";

const RAW = "https://res.cloudinary.com/conta/raw/upload/v1796779408/noma/arquivos/bfpcyta0zkrdmj8uoi08.pdf";

describe("cloudinary: abrir arquivos (PDF bloqueado na entrega direta)", () => {
  it("lê a URL de arquivo raw (public_id com extensão)", () => {
    expect(parseAssetUrl(RAW, "conta")).toEqual({
      resourceType: "raw",
      type: "upload",
      publicId: "noma/arquivos/bfpcyta0zkrdmj8uoi08.pdf",
      format: "",
      version: "1796779408",
    });
  });

  it("lê imagem/PDF enviado como image (public_id sem extensão + formato)", () => {
    expect(parseAssetUrl("https://res.cloudinary.com/conta/image/upload/s--AbCdEfGh--/v1/noma/contratos/doc.pdf?x=1", "conta")).toMatchObject({
      resourceType: "image",
      publicId: "noma/contratos/doc",
      format: "pdf",
    });
  });

  it("recusa outra conta, outras pastas, transformações e caminhos estranhos", () => {
    expect(parseAssetUrl(RAW, "outra")).toBeNull();
    expect(parseAssetUrl("https://res.cloudinary.com/conta/raw/upload/v1/outra-pasta/x.pdf", "conta")).toBeNull();
    expect(parseAssetUrl("https://res.cloudinary.com/conta/image/upload/w_100/noma/x.png", "conta")).toBeNull();
    expect(parseAssetUrl("https://res.cloudinary.com/conta/raw/upload/v1/noma/../x.pdf", "conta")).toBeNull();
    expect(parseAssetUrl("https://evil.com/conta/raw/upload/v1/noma/x.pdf", "conta")).toBeNull();
    expect(parseAssetUrl(42, "conta")).toBeNull();
  });

  it("gera o link assinado e temporário de download pela API", () => {
    const config = { cloudName: "conta", apiKey: "123", apiSecret: "s3cr3t" };
    const asset = parseAssetUrl(RAW, "conta")!;
    const link = new URL(privateDownloadUrl(asset, { config, now: 1_700_000_000_000, expiresInSec: 600 }));
    expect(link.origin + link.pathname).toBe("https://api.cloudinary.com/v1_1/conta/raw/download");
    const params = Object.fromEntries(link.searchParams);
    expect(params).toMatchObject({ public_id: asset.publicId, type: "upload", timestamp: "1700000000", expires_at: "1700000600", api_key: "123" });
    expect(params.attachment).toBeUndefined();
    expect(params.signature).toBe(signParams({ public_id: asset.publicId, type: "upload", timestamp: 1700000000, expires_at: 1700000600 }, "s3cr3t"));
    const download = new URL(privateDownloadUrl(asset, { config, attachment: true }));
    expect(download.searchParams.get("attachment")).toBe("true");
  });

  it("tipo de conteúdo pela extensão", () => {
    expect(mimeFromName("a.PDF")).toBe("application/pdf");
    expect(mimeFromName("x.unknown")).toBe("application/octet-stream");
  });
});

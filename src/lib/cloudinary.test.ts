import { describe, expect, it } from "vitest";
import { isOwnCloudinaryUrl, signParams, UPLOAD_FOLDERS } from "./cloudinary";

describe("cloudinary", () => {
  it("permite a pasta das fotos de referência dos roteiros", () => {
    expect(UPLOAD_FOLDERS).toContain("roteiros");
    expect(UPLOAD_FOLDERS).toContain("arquivos");
  });

  it("assina os parâmetros em ordem alfabética, ignorando vazios", () => {
    const a = signParams({ timestamp: 10, folder: "noma/roteiros", empty: "" }, "s3cr3t");
    const b = signParams({ folder: "noma/roteiros", timestamp: 10 }, "s3cr3t");
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{40}$/);
    expect(signParams({ folder: "noma/arquivos", timestamp: 10 }, "s3cr3t")).not.toBe(a);
  });

  it("reconhece links da própria conta", () => {
    expect(isOwnCloudinaryUrl("https://res.cloudinary.com/conta/image/upload/x.jpg", "conta")).toBe(true);
    expect(isOwnCloudinaryUrl("https://res.cloudinary.com/outra/image/upload/x.jpg", "conta")).toBe(false);
    expect(isOwnCloudinaryUrl(42, "conta")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { attachmentsToFiles, fileName, linkLabel, parseFileEntry } from "./fileEntries";

const PDF = "https://res.cloudinary.com/conta/raw/upload/v1/noma/arquivos/abc.pdf";

describe("arquivos de projetos e demandas", () => {
  it("arquivo enviado: só da nossa conta e até 10 MB", () => {
    expect(parseFileEntry({ kind: "file", url: PDF, name: "Proposta.pdf", mime: "application/pdf", size: 1234 }, "conta")).toEqual({
      kind: "file",
      url: PDF,
      name: "Proposta.pdf",
      mime: "application/pdf",
      size: 1234,
      publicId: "noma/arquivos/abc.pdf",
      resourceType: "raw",
    });
    expect(parseFileEntry({ kind: "file", url: PDF }, "outra")).toBe("Arquivo inválido.");
    expect(parseFileEntry({ kind: "file", url: PDF, size: 11 * 1024 * 1024 }, "conta")).toBe("O arquivo precisa ter até 10 MB.");
    expect(parseFileEntry({ kind: "file", url: PDF }, undefined)).toBe("O envio de arquivos não está configurado.");
  });

  it("link: http(s) e nome sugerido para Google Apresentações/Docs/Drive", () => {
    const slides = "https://docs.google.com/presentation/d/abc/edit";
    expect(parseFileEntry({ kind: "link", url: slides }, "conta")).toMatchObject({ kind: "link", name: "Google Apresentações", url: slides });
    expect(parseFileEntry({ kind: "link", url: slides, name: "Deck final" }, "conta")).toMatchObject({ name: "Deck final" });
    expect(parseFileEntry({ kind: "link", url: "javascript:alert(1)" }, "conta")).toMatch(/http/);
    expect(linkLabel("https://docs.google.com/document/d/x")).toBe("Google Docs");
    expect(linkLabel("https://drive.google.com/drive/folders/x")).toBe("Google Drive");
    expect(linkLabel("https://www.figma.com/file/x")).toBe("figma.com");
  });

  it("renomear exige nome", () => {
    expect(fileName("  Novo  ")).toBe("Novo");
    expect(fileName(" ")).toBe("");
  });

  it("anexos antigos viram arquivos/links", () => {
    const files = attachmentsToFiles(
      [
        { name: "briefing.pdf", url: PDF },
        { name: "", url: "https://docs.google.com/presentation/d/x" },
        { name: "pasta do Drive", url: "" },
      ],
      "conta",
    );
    expect(files.map((file) => [file.kind, file.name, file.url])).toEqual([
      ["file", "briefing.pdf", PDF],
      ["link", "Google Apresentações", "https://docs.google.com/presentation/d/x"],
      ["link", "pasta do Drive", ""],
    ]);
    expect(files[0].publicId).toBe("noma/arquivos/abc.pdf");
  });
});

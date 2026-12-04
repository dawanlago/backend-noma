import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { copyFromTemplateTask, isLinkableTool } from "./project.controller";

describe("demanda usada como modelo", () => {
  const owner = new Types.ObjectId();
  const member = new Types.ObjectId();
  const source = {
    notes: "Gancho nos 3 primeiros segundos",
    type: "Reels",
    deliveryType: "Reels",
    format: "9:16 · 30s",
    materialsUrl: "https://drive.example/x",
    referenceUrl: "",
    customFields: [{ label: "Trilha", value: "Lo-fi" }],
    attachments: [{ name: "logo.png", url: "https://cdn.example/logo.png" }],
    useStandardCard: true,
    ownerId: owner,
    assigneeIds: [member],
    steps: [{ text: "Roteiro", done: true }, { text: "Gravação", done: false }],
  };

  it("copia descrição, cartão e etapas (todas desmarcadas), sem as pessoas", () => {
    const copy = copyFromTemplateTask(source as never, false);
    expect(copy).toEqual({
      notes: "Gancho nos 3 primeiros segundos",
      type: "Reels",
      deliveryType: "Reels",
      format: "9:16 · 30s",
      materialsUrl: "https://drive.example/x",
      referenceUrl: "",
      customFields: [{ label: "Trilha", value: "Lo-fi" }],
      attachments: [{ name: "logo.png", url: "https://cdn.example/logo.png" }],
      useStandardCard: true,
      steps: [
        { text: "Roteiro", done: false },
        { text: "Gravação", done: false },
      ],
    });
  });

  it("com as pessoas: responsável e membros como texto", () => {
    expect(copyFromTemplateTask(source as never, true)).toMatchObject({ ownerId: String(owner), assigneeIds: [String(member)] });
  });
});

describe("documentos ligáveis", () => {
  it("proposta, briefing e roteiro", () => {
    expect(["proposal", "briefing", "script"].every(isLinkableTool)).toBe(true);
    expect(isLinkableTool("contract")).toBe(false);
  });
});

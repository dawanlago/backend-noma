import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES, MAX_TEMPLATE_ITEMS, canManageTemplate, templateItems, templateName } from "./checklistTemplates";

describe("modelos de checklist", () => {
  it("nome aparado e limitado; não aceita objetos", () => {
    expect(templateName("  Revisão final  ")).toBe("Revisão final");
    expect(templateName("x".repeat(200))).toHaveLength(80);
    expect(templateName({ $gt: "" })).toBe("");
  });

  it("itens: textos ou itens do checklist, sem vazios nem repetidos", () => {
    expect(templateItems(["Áudio", " áudio ", "", { text: "Cor", done: true }, { nope: 1 }, 42])).toEqual(["Áudio", "Cor"]);
    expect(templateItems("Áudio")).toEqual([]);
    expect(templateItems(Array.from({ length: MAX_TEMPLATE_ITEMS + 10 }, (_, i) => `Item ${i}`))).toHaveLength(MAX_TEMPLATE_ITEMS);
  });

  it("quem criou ou admin gerencia; os padrão só admin", () => {
    const author = new Types.ObjectId();
    const other = new Types.ObjectId();
    expect(canManageTemplate({ createdBy: author }, author, false)).toBe(true);
    expect(canManageTemplate({ createdBy: author }, String(other), false)).toBe(false);
    expect(canManageTemplate({ createdBy: author }, other, true)).toBe(true);
    expect(canManageTemplate({}, author, false)).toBe(false);
    expect(canManageTemplate({}, author, true)).toBe(true);
  });

  it("dois modelos padrão (Produção e Comercial)", () => {
    expect(DEFAULT_TEMPLATES.map((item) => item.name)).toEqual(["Parecer do material (Produção)", "Parecer do lead (Comercial)"]);
    expect(DEFAULT_TEMPLATES.every((item) => item.items.length > 0)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  MAX_ATTACHMENTS,
  MAX_CUSTOM_FIELDS,
  applyDemandFields,
  pickDemandFields,
  safeLink,
  sanitizeAdjustmentRounds,
  sanitizeAttachments,
  sanitizeCustomFields,
} from "./taskFields";

describe("campos do cartão de demanda", () => {
  it("só devolve os campos enviados", () => {
    expect(pickDemandFields({ title: "x" })).toEqual({});
    expect(pickDemandFields({ deliveryType: "  Reels ", format: "9:16 · 30s" })).toEqual({ deliveryType: "Reels", format: "9:16 · 30s" });
  });

  it("rodadas de ajuste inteiras entre 0 e 99", () => {
    expect(sanitizeAdjustmentRounds("2")).toBe(2);
    expect(sanitizeAdjustmentRounds(-3)).toBe(0);
    expect(sanitizeAdjustmentRounds(1000)).toBe(99);
    expect(sanitizeAdjustmentRounds("abc")).toBe(0);
    expect(sanitizeAdjustmentRounds(2.6)).toBe(3);
  });

  it("links aceitam http e texto livre, mas não esquemas perigosos", () => {
    expect(safeLink("https://drive.google.com/x")).toBe("https://drive.google.com/x");
    expect(safeLink("pasta do Drive")).toBe("pasta do Drive");
    expect(safeLink("javascript:alert(1)")).toBe("");
    expect(safeLink(" DATA:text/html,x")).toBe("");
    expect(safeLink({ $ne: "" })).toBe("");
  });

  it("campos adicionados exigem nome e têm limite", () => {
    expect(sanitizeCustomFields([{ label: " Trilha sonora ", value: "" }, { label: "", value: "x" }, "x", null, { value: 3 }])).toEqual([
      { label: "Trilha sonora", value: "" },
    ]);
    expect(sanitizeCustomFields("x")).toEqual([]);
    const many = Array.from({ length: 50 }, (_, i) => ({ label: `c${i}`, value: "" }));
    expect(sanitizeCustomFields(many)).toHaveLength(MAX_CUSTOM_FIELDS);
  });

  it("anexos usam o link como nome quando falta o nome", () => {
    expect(
      sanitizeAttachments([
        { name: "roteiro.pdf", url: "https://x/roteiro.pdf" },
        { url: "https://drive/brutos" },
        { name: "", url: "" },
        { name: "mau", url: "javascript:x" },
      ]),
    ).toEqual([
      { name: "roteiro.pdf", url: "https://x/roteiro.pdf" },
      { name: "https://drive/brutos", url: "https://drive/brutos" },
      { name: "mau", url: "" },
    ]);
    expect(sanitizeAttachments(Array.from({ length: 80 }, (_, i) => ({ name: `a${i}` })))).toHaveLength(MAX_ATTACHMENTS);
  });

  it("useStandardCard só aceita booleano", () => {
    expect(pickDemandFields({ useStandardCard: "false" })).toEqual({});
    expect(pickDemandFields({ useStandardCard: false })).toEqual({ useStandardCard: false });
  });

  it("applyDemandFields grava só quando há campos", () => {
    const calls: Record<string, unknown>[] = [];
    const task = { set: (values: Record<string, unknown>) => calls.push(values) };
    applyDemandFields(task, { title: "x" });
    expect(calls).toHaveLength(0);
    applyDemandFields(task, { adjustmentRounds: 2, materialsUrl: "https://drive" });
    expect(calls).toEqual([{ adjustmentRounds: 2, materialsUrl: "https://drive" }]);
  });
});

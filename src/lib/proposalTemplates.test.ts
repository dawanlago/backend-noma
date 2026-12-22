import { describe, expect, it } from "vitest";
import { cleanTemplateData, proposalPreview } from "./proposalTemplates";

describe("modelos e grade de propostas", () => {
  it("resume o que o cartão mostra, com padrões para proposta vazia", () => {
    expect(proposalPreview(undefined)).toMatchObject({ template: "dark", color: "#F43700", client: "", heading: "Proposta Comercial", value: "" });
    const preview = proposalPreview({
      identity: { template: "bold", color: "red;}" },
      client: { name: "Ana", company: "Clínica" },
      investment: { mode: "packages", packages: [{ value: "R$ 0,00" }, { value: "R$ 900,00" }] },
    });
    expect(preview).toMatchObject({ template: "bold", color: "#F43700", client: "Clínica", contact: "Ana", value: "R$ 900,00", packages: 2 });
  });

  it("modelo não guarda cliente nem negociação", () => {
    const data = cleanTemplateData({ client: { name: "Ana", company: "X", title: "Vídeo", validity: "7 dias" }, leadId: "abc", objectives: { title: "O" } });
    expect(data).toEqual({ client: { name: "", company: "", date: "", title: "Vídeo", validity: "7 dias" }, leadId: "", objectives: { title: "O" } });
  });
});

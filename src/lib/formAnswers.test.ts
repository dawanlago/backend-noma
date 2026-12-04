import { describe, expect, it } from "vitest";
import type { IFormField } from "../models/Form";
import { answersView } from "./formAnswers";

const field = (key: string, label: string, type: IFormField["type"], extra: Partial<IFormField> = {}): IFormField => ({
  key,
  label,
  type,
  required: false,
  options: [],
  placeholder: "",
  target: "",
  ...extra,
});

describe("answersView", () => {
  const fields = [
    field("nome", "Nome", "text"),
    field("servicos", "Serviços", "multiselect"),
    field("ok", "Aceita?", "checkbox"),
    field("extra", "Detalhe", "textarea", { showIf: { fieldKey: "ok", op: "eq", value: "Sim" } }),
  ];

  it("keeps form order, labels, types and readable text", () => {
    const view = answersView(fields, { nome: "Ana", servicos: ["Foto", "Vídeo"], ok: false });
    expect(view.map((item) => item.label)).toEqual(["Nome", "Serviços", "Aceita?"]);
    expect(view[1]).toMatchObject({ type: "multiselect", value: ["Foto", "Vídeo"], text: "Foto, Vídeo" });
    expect(view[2].text).toBe("Não");
  });

  it("shows conditional questions only when they apply and keeps answers of removed questions", () => {
    const view = answersView(fields, { nome: "Ana", ok: true, extra: "Linha 1\nLinha 2", antiga: "valor" });
    expect(view.map((item) => item.key)).toEqual(["nome", "servicos", "ok", "extra", "antiga"]);
    expect(view[4]).toMatchObject({ label: "Pergunta removida do formulário", text: "valor" });
  });
});

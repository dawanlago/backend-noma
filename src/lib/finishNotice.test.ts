import { describe, expect, it } from "vitest";
import { sanitizeFinishNotice } from "./finishNotice";

const ID = "64b0c0c0c0c0c0c0c0c0c0c0";

describe("sanitizeFinishNotice", () => {
  it("sem escolha = aviso padrão", () => {
    for (const value of [undefined, null, "", "email", []]) expect(sanitizeFinishNotice(value)).toBeNull();
  });

  it("canais vazios = não avisar ninguém", () => {
    expect(sanitizeFinishNotice({ channels: [] })).toEqual({ channels: [], userIds: [], emails: [], phones: [] });
  });

  it("descarta canais, pessoas e contatos inválidos e repetidos", () => {
    expect(
      sanitizeFinishNotice({
        channels: ["whatsapp", "fax", "email"],
        userIds: [ID, ID, "x", { $ne: 1 }],
        emails: [" Ana@Cliente.com ", "ana@cliente.com", "sem-arroba"],
        phones: ["(11) 99999-0000", "123"],
      }),
    ).toEqual({ channels: ["email", "whatsapp"], userIds: [ID], emails: ["ana@cliente.com"], phones: ["(11) 99999-0000"] });
  });

  it("contato de fora só vale com o canal dele ligado e até 5 por aviso", () => {
    expect(sanitizeFinishNotice({ channels: ["system"], emails: ["a@b.com"], phones: ["11999990000"] })).toMatchObject({ emails: [], phones: [] });
    expect(sanitizeFinishNotice({ channels: ["email"], emails: Array.from({ length: 9 }, (_, i) => `a${i}@b.com`) })?.emails).toHaveLength(5);
  });
});

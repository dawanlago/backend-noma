import { describe, expect, it } from "vitest";
import { isValidPhone } from "./forms";
import { isForeignPhone, samePhone } from "./phone";
import { zapiPhone } from "./zapi";

describe("telefones de outros países", () => {
  it("reconhece +DDI diferente de 55", () => {
    expect(isForeignPhone("+351 912 345 678")).toBe(true);
    expect(isForeignPhone("+55 11 98765-4321")).toBe(false);
    expect(isForeignPhone("(11) 98765-4321")).toBe(false);
  });
  it("valida o tamanho e mantém a regra do Brasil", () => {
    expect(isValidPhone("+1 305 555 1234")).toBe(true);
    expect(isValidPhone("+351 91")).toBe(false);
    expect(isValidPhone("(11) 98765-4321")).toBe(true);
    expect(isValidPhone("305 555 1234 999")).toBe(false);
  });
  it("WhatsApp: não acrescenta 55 em número de fora", () => {
    expect(zapiPhone("+1 305 555 1234")).toBe("13055551234");
    expect(zapiPhone("+47 1234 5678")).toBe("4712345678");
    expect(zapiPhone("(11) 98765-4321")).toBe("5511987654321");
  });
  it("cadastro com + e conversa do WhatsApp são a mesma pessoa", () => {
    expect(samePhone("+351 912 345 678", "351912345678")).toBe(true);
    expect(samePhone("+351 912 345 678", "(11) 98765-4321")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { canEditLogin } from "../controllers/user.controller";
import { accessEnded } from "./access";
import {
  addMonths, chargeState, courtesyAccessUntil, courtesyState, crc16, isBackofficeEmail, isDate, isPixKey, monthsUntil, newPasswordError,
  normalizePixKey, pixPayload, reportTotals, revenueByMonth, todayBR,
} from "./backoffice";

const charge = (over = {}) => ({ status: "open", dueDate: "2026-12-10", paidDate: "", amountCents: 10000, method: "", customerName: "Ana", ...over });

describe("backoffice: acesso", () => {
  it("só os dois e-mails entram", () => {
    expect(isBackofficeEmail("dawanlago1@gmail.com")).toBe(true);
    expect(isBackofficeEmail("outro@gmail.com")).toBe(false);
  });
  it("a nova senha não pode ser curta nem repetir a temporária", () => {
    expect(newPasswordError("1234567")).toContain("8 caracteres");
    expect(newPasswordError("senha-longa", "senha-longa")).toContain("diferente");
    expect(newPasswordError("senha-longa", "123456")).toBe("");
  });
  it("só mexe no login quem administra todas as empresas da pessoa", () => {
    const target = { _id: "t", memberships: [{ orgId: "a" }, { orgId: "b" }] };
    expect(canEditLogin({ _id: "e" }, target, ["a"])).toBe(false);
    expect(canEditLogin({ _id: "e" }, target, ["a", "b"])).toBe(true);
    expect(canEditLogin({ _id: "e", isSuperAdmin: true }, target, [])).toBe(true);
    expect(canEditLogin({ _id: "e" }, { _id: "s", isSuperAdmin: true, memberships: [] }, ["a"])).toBe(false);
    expect(canEditLogin({ _id: "t" }, target, [])).toBe(true);
  });
});

describe("backoffice: datas e cobranças", () => {
  it("usa o dia de Brasília e mantém o dia ao somar meses", () => {
    expect(todayBR(Date.parse("2026-12-19T02:00:00Z"))).toBe("2026-12-18");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 2)).toBe("2027-02-15");
    expect(isDate("2026-02-30")).toBe(false);
    expect(monthsUntil("2026-02", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
  });
  it("vence só depois do dia do vencimento", () => {
    expect(chargeState(charge(), "2026-12-10")).toBe("open");
    expect(chargeState(charge(), "2026-12-11")).toBe("overdue");
    expect(chargeState(charge({ status: "paid" }), "2026-12-11")).toBe("paid");
  });
  it("separa previsto (vencimento) de recebido (pagamento)", () => {
    const list = [
      charge({ status: "paid", paidDate: "2027-01-02", method: "pix" }),
      charge({ amountCents: 5000 }),
      charge({ status: "canceled", amountCents: 999 }),
    ];
    expect(revenueByMonth(list, ["2026-12", "2027-01"])).toEqual([
      { month: "2026-12", expectedCents: 15000, receivedCents: 0 },
      { month: "2027-01", expectedCents: 0, receivedCents: 10000 },
    ]);
    const totals = reportTotals(list, "2026-12-01", "2026-12-31", "2026-12-20");
    expect(totals.expected).toEqual({ count: 2, cents: 15000 });
    expect(totals.received.count).toBe(0);
    expect(totals.overdue).toEqual({ count: 1, cents: 5000 });
    expect(totals.canceled.count).toBe(1);
  });
});

describe("backoffice: cortesias", () => {
  const item = { startsAt: "2026-12-01", endsAt: "2026-12-20", blockOnEnd: true, revokedAt: null };
  it("vale até o fim do último dia", () => {
    expect(courtesyState(item, "2026-12-20")).toBe("active");
    expect(courtesyState(item, "2026-12-21")).toBe("expired");
    expect(courtesyState({ ...item, endsAt: "" }, "2099-01-01")).toBe("active");
    const until = courtesyAccessUntil(item)!;
    expect(until.toISOString()).toBe("2026-12-21T02:59:59.999Z");
    expect(accessEnded({ accessUntil: until }, Date.parse("2026-12-21T02:00:00Z"))).toBe(false);
    expect(accessEnded({ accessUntil: until }, Date.parse("2026-12-21T03:00:00Z"))).toBe(true);
  });
  it("sem validade ou sem bloqueio nunca tira o acesso; encerrada tira na hora", () => {
    expect(courtesyAccessUntil({ ...item, endsAt: "" })).toBeNull();
    expect(courtesyAccessUntil({ ...item, blockOnEnd: false })).toBeNull();
    const revokedAt = new Date("2026-12-05T12:00:00Z");
    expect(courtesyAccessUntil({ ...item, endsAt: "", revokedAt })).toBe(revokedAt);
    expect(accessEnded({ accessUntil: null })).toBe(false);
    expect(accessEnded({ accessUntil: null, blockedAt: new Date() })).toBe(true);
  });
});

describe("backoffice: Pix", () => {
  it("calcula o CRC do padrão (CCITT-FALSE)", () => {
    expect(crc16("123456789")).toBe("29B1");
  });
  it("monta o copia e cola com valor, sem acentos e com tamanhos certos", () => {
    const code = pixPayload({ key: "oi@noma.com", name: "Noma Produção", city: "São Paulo", amountCents: 12345, txid: "NOMA7" });
    expect(code.startsWith("00020126330014br.gov.bcb.pix0111oi@noma.com52040000530398654")).toBe(true);
    expect(code).toContain("5406123.45");
    expect(code).toContain("5913Noma Producao");
    expect(code).toContain("6009Sao Paulo");
    expect(code).toContain("62090505NOMA7");
    expect(code.slice(-4)).toBe(crc16(code.slice(0, -4)));
    expect(pixPayload({ key: "", name: "", city: "", amountCents: 1, txid: "" })).toBe("");
  });
  it("normaliza e valida as chaves", () => {
    expect(normalizePixKey("12.345.678/0001-90")).toBe("12345678000190");
    expect(normalizePixKey("(71) 99999-8888")).toBe("+5571999998888");
    expect(isPixKey("+5571999998888")).toBe(true);
    expect(isPixKey("123")).toBe(false);
  });
});

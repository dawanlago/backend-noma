import { describe, expect, it } from "vitest";
import {
  duplicateKey,
  matchOption,
  normalizeImportRow,
  parseDateBR,
  parseInstallments,
  parseMoneyBR,
  parseSettled,
  parseType,
} from "./financeImport";

const TODAY = "2026-12-03";

describe("importação do financeiro: datas", () => {
  it("aceita dd/mm/aaaa, dd/mm/aa, traço, ponto e ISO", () => {
    expect(parseDateBR("05/03/2026")).toBe("2026-03-05");
    expect(parseDateBR("5/3/2026")).toBe("2026-03-05");
    expect(parseDateBR("05/03/26")).toBe("2026-03-05");
    expect(parseDateBR("05-03-2026")).toBe("2026-03-05");
    expect(parseDateBR("05.03.2026")).toBe("2026-03-05");
    expect(parseDateBR("2026-03-05")).toBe("2026-03-05");
    expect(parseDateBR("2026-03-05T10:00:00Z")).toBe("2026-03-05");
    expect(parseDateBR("05/03/2026 14:30")).toBe("2026-03-05");
  });

  it("rejeita datas que não existem ou que não são datas", () => {
    expect(parseDateBR("31/02/2026")).toBeNull();
    expect(parseDateBR("29/02/2025")).toBeNull();
    expect(parseDateBR("13/13/2026")).toBeNull();
    expect(parseDateBR("ontem")).toBeNull();
    expect(parseDateBR("")).toBeNull();
    expect(parseDateBR(undefined)).toBeNull();
  });

  it("entende o número de série do Excel", () => {
    expect(parseDateBR("46000")).toBe("2025-12-09");
  });
});

describe("importação do financeiro: valores em reais", () => {
  it("formato brasileiro com R$, milhar e centavos", () => {
    expect(parseMoneyBR("R$ 1.234,56")).toBe(1234.56);
    expect(parseMoneyBR("R$1.234.567,8")).toBe(1234567.8);
    expect(parseMoneyBR("1234,5")).toBe(1234.5);
    expect(parseMoneyBR("1.234")).toBe(1234);
    expect(parseMoneyBR("R$ 350,00")).toBe(350);
  });

  it("formato com ponto decimal", () => {
    expect(parseMoneyBR("1,234.56")).toBe(1234.56);
    expect(parseMoneyBR("12.5")).toBe(12.5);
    expect(parseMoneyBR("99.90")).toBe(99.9);
    expect(parseMoneyBR(42.129)).toBe(42.13);
  });

  it("negativos: sinal antes, depois, dentro do R$ ou entre parênteses", () => {
    expect(parseMoneyBR("-R$ 50,00")).toBe(-50);
    expect(parseMoneyBR("R$ -50,00")).toBe(-50);
    expect(parseMoneyBR("50,00-")).toBe(-50);
    expect(parseMoneyBR("(1.000,00)")).toBe(-1000);
  });

  it("rejeita o que não é valor", () => {
    expect(parseMoneyBR("abc")).toBeNull();
    expect(parseMoneyBR("1,2,3")).toBeNull();
    expect(parseMoneyBR("1.2.3")).toBeNull();
    expect(parseMoneyBR("")).toBeNull();
    expect(parseMoneyBR("R$")).toBeNull();
  });
});

describe("importação do financeiro: tipo, situação e parcelas", () => {
  it("reconhece o tipo sem acento e sem diferenciar maiúsculas", () => {
    expect(parseType("Entrada")).toBe("income");
    expect(parseType("RECEITA")).toBe("income");
    expect(parseType("Saída")).toBe("expense");
    expect(parseType("despesa")).toBe("expense");
    expect(parseType("")).toBeNull();
    expect(parseType("talvez")).toBeNull();
  });

  it("reconhece a situação, inclusive os rótulos da exportação", () => {
    expect(parseSettled("Pago")).toBe("settled");
    expect(parseSettled("Recebido")).toBe("settled");
    expect(parseSettled("A receber")).toBe("open");
    expect(parseSettled("Vencido")).toBe("open");
    expect(parseSettled("Previsto")).toBe("open");
    expect(parseSettled("Não")).toBe("open");
    expect(parseSettled("")).toBeNull();
  });

  it("parcelas: quantidade a gerar ou parcela já existente", () => {
    expect(parseInstallments("")).toEqual({ count: 1 });
    expect(parseInstallments("3")).toEqual({ count: 3 });
    expect(parseInstallments("3x")).toEqual({ count: 3 });
    expect(parseInstallments("2/3")).toEqual({ count: 1, part: { number: 2, total: 3 } });
    expect(parseInstallments("2 de 3")).toEqual({ count: 1, part: { number: 2, total: 3 } });
    expect(parseInstallments("4/3")).toBeNull();
    expect(parseInstallments("61")).toBeNull();
    expect(parseInstallments("0")).toBeNull();
  });
});

describe("importação do financeiro: linha completa", () => {
  it("normaliza uma linha válida", () => {
    const { row, errors } = normalizeImportRow(
      { line: 4, date: "10/11/2026", description: "  Cliente   X ", type: "Entrada", value: "R$ 1.500,00", status: "Recebido", category: "Evento" },
      0,
      TODAY,
    );
    expect(errors).toEqual([]);
    expect(row).toMatchObject({
      line: 4,
      date: "2026-11-10",
      description: "Cliente X",
      type: "income",
      value: 1500,
      status: "received",
      paidAt: "2026-11-10",
      category: "Evento",
      installments: 1,
    });
  });

  it("sem tipo: valor negativo vira despesa (e o valor fica positivo)", () => {
    const { row, errors } = normalizeImportRow({ date: "01/11/2026", description: "Aluguel", value: "-2.000,00" }, 0, TODAY);
    expect(errors).toEqual([]);
    expect(row.type).toBe("expense");
    expect(row.value).toBe(2000);
    expect(row.status).toBe("paid");
  });

  it("sem situação: vencido conta como pago, futuro fica em aberto", () => {
    expect(normalizeImportRow({ date: "01/01/2027", description: "Software", value: "-99,90" }, 0, TODAY).row.status).toBe("planned");
    expect(normalizeImportRow({ date: "01/01/2027", description: "Venda", value: "500" }, 0, TODAY).row.status).toBe("pending");
    expect(normalizeImportRow({ date: "01/01/2027", description: "Venda", value: "500" }, 0, TODAY).row.paidAt).toBe("");
  });

  it("o tipo informado vale mais que o sinal do valor (planilha exportada)", () => {
    const { row } = normalizeImportRow({ date: "01/11/2026", description: "Luz", type: "Despesa", value: "-150,00" }, 0, TODAY);
    expect(row.type).toBe("expense");
    expect(row.value).toBe(150);
  });

  it("aponta cada campo com problema", () => {
    const { errors } = normalizeImportRow({ date: "32/01/2026", description: "", value: "abc", type: "x?", status: "talvez", installments: "99" }, 0, TODAY);
    expect(errors.map((error) => error.field).sort()).toEqual(["date", "description", "installments", "status", "type", "value"]);
    expect(normalizeImportRow({ date: "01/01/2026", description: "Zero", value: "0,00" }, 0, TODAY).errors[0].field).toBe("value");
  });

  it("usa a data de pagamento informada quando está paga", () => {
    const { row } = normalizeImportRow({ date: "01/11/2026", paidAt: "15/11/2026", description: "Venda", value: "100", status: "Recebido" }, 0, TODAY);
    expect(row.paidAt).toBe("2026-11-15");
  });
});

describe("importação do financeiro: duplicidade e listas", () => {
  it("mesma data + descrição (sem acento/maiúscula) + valor + tipo", () => {
    const a = duplicateKey({ date: "2026-11-01", description: "Edição Vídeo", value: 1500, type: "income" });
    expect(duplicateKey({ date: "2026-11-01", description: "edicao  video", value: 1500.0, type: "income" })).toBe(a);
    expect(duplicateKey({ date: "2026-11-01", description: "Edição Vídeo", value: 1500.01, type: "income" })).not.toBe(a);
    expect(duplicateKey({ date: "2026-11-02", description: "Edição Vídeo", value: 1500, type: "income" })).not.toBe(a);
    expect(duplicateKey({ date: "2026-11-01", description: "Edição Vídeo", value: 1500, type: "expense" })).not.toBe(a);
  });

  it("acha a opção pelo nome ou pelo valor", () => {
    const options = [
      { value: "Produção avulsa", label: "Produção avulsa" },
      { value: "pix", label: "Pix" },
    ];
    expect(matchOption(options, "producao AVULSA")).toBe("Produção avulsa");
    expect(matchOption(options, "PIX")).toBe("pix");
    expect(matchOption(options, "Boleto")).toBeNull();
    expect(matchOption(options, "")).toBeNull();
  });
});

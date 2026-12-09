import type { ActualKey } from "./calc";

/*
 * "Puxar do Financeiro": sugere o Realizado de um mês a partir dos lançamentos do módulo Financeiro.
 * Receita bruta = entradas do mês (recebidas ou a receber, pela data de vencimento/competência).
 * Despesas pagas do mês vão para a linha do Realizado conforme a categoria; o que não tem
 * correspondência aparece separado para a pessoa decidir. Nada é gravado sem ela aplicar.
 */

const strip = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** Categoria de despesa (sem acento, minúscula) → linha do Realizado. */
const CATEGORY_MAP: [RegExp, ActualKey][] = [
  [/imposto|das\b|tributo|iss\b|simples/, "taxes"],
  [/contabil|mentoria|curso|consultoria|juridic|advoga/, "partners"],
  [/estrutura|escritorio|aluguel|energia|internet|tarifa|banco/, "structure"],
  [/software|assinatura|ferramenta|hospedagem|dominio/, "subscriptions"],
  [/marketing|midia|anuncio|trafego|extra|brinde/, "mediaExtras"],
  [/freela|freelancer|equipamento|locacao|transporte|alimentacao|producao|cache|diaria/, "variableCost"],
  [/salario|folha|equipe/, "team"],
  [/pro-labore|pro labore|prolabore/, "proLabore"],
  [/emprestimo|financiamento|parcela|pronampe|divida/, "debts"],
];

export function categoryToActual(category: string): ActualKey | null {
  const key = strip(category || "");
  return CATEGORY_MAP.find(([pattern]) => pattern.test(key))?.[1] ?? null;
}

export interface FinanceLike {
  type: "income" | "expense";
  status: string;
  category: string;
  total: number;
}

export interface FinanceSuggestion {
  fields: Partial<Record<ActualKey, number>>;
  unmapped: { category: string; total: number }[];
  incomeCount: number;
  expenseCount: number;
}

const cents = (value: number) => Math.round(value * 100) / 100;

export function suggestFromFinance(entries: FinanceLike[]): FinanceSuggestion {
  const fields: Partial<Record<ActualKey, number>> = {};
  const unmapped = new Map<string, number>();
  let incomeCount = 0;
  let expenseCount = 0;
  for (const entry of entries) {
    if (entry.type === "income" && (entry.status === "received" || entry.status === "pending")) {
      fields.gross = (fields.gross || 0) + entry.total;
      incomeCount += 1;
    }
    if (entry.type === "expense" && entry.status === "paid") {
      expenseCount += 1;
      const target = categoryToActual(entry.category);
      if (target) fields[target] = (fields[target] || 0) + entry.total;
      else unmapped.set(entry.category || "Sem categoria", (unmapped.get(entry.category || "Sem categoria") || 0) + entry.total);
    }
  }
  for (const key of Object.keys(fields) as ActualKey[]) fields[key] = cents(fields[key] || 0);
  return {
    fields,
    unmapped: [...unmapped.entries()].map(([category, total]) => ({ category, total: cents(total) })),
    incomeCount,
    expenseCount,
  };
}

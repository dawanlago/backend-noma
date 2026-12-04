/*
 * Importação de planilha no financeiro: normaliza e valida as linhas que o navegador
 * já leu do CSV. O navegador faz a mesma leitura para mostrar a prévia, mas o servidor
 * valida de novo tudo o que entra (formatos brasileiros, tipo, situação, parcelas).
 */
import type { FinanceStatus, TransactionType } from "../types";

/** Máximo de linhas por importação. */
export const IMPORT_MAX_ROWS = 2000;
/** Máximo de lançamentos criados por importação (contando as parcelas geradas). */
export const IMPORT_MAX_ENTRIES = 5000;
export const NO_CATEGORY = "Sem categoria";

/** Campos aceitos de cada linha (qualquer outro é ignorado). */
export const IMPORT_FIELDS = [
  "date",
  "description",
  "type",
  "value",
  "category",
  "client",
  "payment",
  "status",
  "paidAt",
  "cashbox",
  "bank",
  "notes",
  "installments",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export type RawImportRow = Partial<Record<ImportField, unknown>> & { line?: unknown; force?: unknown };

export interface ImportRowError {
  field: ImportField | "row";
  message: string;
}

export interface NormalizedImportRow {
  line: number;
  date: string;
  description: string;
  type: TransactionType;
  value: number;
  category: string;
  client: string;
  payment: string;
  status: FinanceStatus;
  paidAt: string;
  cashbox: string;
  bank: string;
  notes: string;
  /** Parcelas a gerar (1 = lançamento único). */
  installments: number;
  /** Parcela já existente informada como "2/3" (não gera as outras). */
  installment?: { number: number; total: number };
}

function text(value: unknown, max = 500): string {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, max);
}

/** Sem acentos e em minúsculas, para comparar nomes (categorias, tipos, situações). */
export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isRealDate(year: number, month: number, day: number) {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function iso(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Data em formato brasileiro (dd/mm/aaaa, dd/mm/aa, dd-mm-aaaa, dd.mm.aaaa), ISO (aaaa-mm-dd)
 * ou número de série do Excel. Devolve YYYY-MM-DD ou null.
 */
export function parseDateBR(input: unknown): string | null {
  const value = text(input, 40);
  if (!value) return null;
  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return isRealDate(year, month, day) ? iso(year, month, day) : null;
  }
  match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    let year = Number(match[3]);
    if (match[3].length === 2) year += year < 70 ? 2000 : 1900;
    return isRealDate(year, month, day) ? iso(year, month, day) : null;
  }
  // Excel às vezes exporta a data como número de série (dias desde 30/12/1899).
  if (/^\d{5}$/.test(value)) {
    const serial = Number(value);
    if (serial < 20000 || serial > 80000) return null;
    const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  }
  return null;
}

/**
 * Valor em reais: "R$ 1.234,56", "1234,56", "-50,00", "(50,00)", "1,234.56", "1.234" (mil).
 * Devolve o número com sinal (negativo = saída) ou null se não for um valor.
 */
export function parseMoneyBR(input: unknown): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? Math.round(input * 100) / 100 : null;
  let value = text(input, 60).replace(/ /g, " ");
  if (!value) return null;
  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }
  value = value.replace(/R\$/gi, "").replace(/\s/g, "");
  if (value.startsWith("-") || value.endsWith("-")) {
    negative = true;
    value = value.replace(/^-|-$/g, "");
  }
  if (value.startsWith("+")) value = value.slice(1);
  if (value.startsWith("-")) {
    negative = true;
    value = value.slice(1);
  }
  if (!/^[\d.,]+$/.test(value) || !/\d/.test(value)) return null;
  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    // O separador que vem por último é o decimal.
    const decimal = lastComma > lastDot ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    normalized = value.split(thousands).join("").replace(decimal, ".");
    if ((normalized.match(/\./g) || []).length > 1) return null;
  } else if (lastComma >= 0) {
    if ((value.match(/,/g) || []).length > 1) return null;
    normalized = value.replace(",", ".");
  } else if (lastDot >= 0) {
    const dots = (value.match(/\./g) || []).length;
    // "1.234.567" ou "1.234": ponto de milhar (formato brasileiro); "12.5": decimal.
    if (dots > 1) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(value)) return null;
      normalized = value.split(".").join("");
    } else normalized = /^\d{1,3}\.\d{3}$/.test(value) ? value.replace(".", "") : value;
  } else normalized = value;
  const number = Number(normalized);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.round(number * 100) / 100;
  return negative ? -rounded : rounded;
}

const INCOME_WORDS = ["entrada", "entradas", "receita", "receitas", "recebimento", "income", "credito", "c", "e", "r", "+"];
const EXPENSE_WORDS = ["despesa", "despesas", "saida", "saidas", "gasto", "pagamento", "expense", "debito", "d", "s", "-"];

/** Tipo informado na planilha ("Entrada", "Receita", "Despesa", "Saída"...); null se vazio ou desconhecido. */
export function parseType(input: unknown): TransactionType | null {
  const value = fold(text(input, 40));
  if (!value) return null;
  if (INCOME_WORDS.includes(value)) return "income";
  if (EXPENSE_WORDS.includes(value)) return "expense";
  return null;
}

const SETTLED_WORDS = ["pago", "paga", "pagos", "recebido", "recebida", "quitado", "quitada", "liquidado", "realizado", "realizada", "sim", "s", "ok", "x", "received", "paid"];
const OPEN_WORDS = ["pendente", "a receber", "a pagar", "previsto", "prevista", "em aberto", "aberto", "aberta", "vencido", "vencida", "atrasado", "atrasada", "nao", "n", "pending", "planned"];

/** Situação: "settled" (pago/recebido), "open" (pendente/previsto), null se vazia ou desconhecida. */
export function parseSettled(input: unknown): "settled" | "open" | null {
  const value = fold(text(input, 40));
  if (!value) return null;
  if (SETTLED_WORDS.includes(value)) return "settled";
  if (OPEN_WORDS.includes(value)) return "open";
  return null;
}

/** "3" = gerar 3 parcelas; "2/3" ou "2 de 3" = esta é a parcela 2 de 3. */
export function parseInstallments(input: unknown): { count: number; part?: { number: number; total: number } } | null {
  const value = fold(text(input, 20)).replace(/x$/, "");
  if (!value) return { count: 1 };
  const part = value.match(/^(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})$/);
  if (part) {
    const number = Number(part[1]);
    const total = Number(part[2]);
    if (number < 1 || total < 1 || number > total || total > 60) return null;
    return { count: 1, part: total > 1 ? { number, total } : undefined };
  }
  if (!/^\d{1,2}$/.test(value)) return null;
  const count = Number(value);
  if (count < 1 || count > 60) return null;
  return { count };
}

/**
 * Normaliza uma linha. Campos faltando viram padrão; os que não dá para entender viram erro.
 * `today` (YYYY-MM-DD) decide a situação quando a coluna não vem: vencido = pago, futuro = em aberto.
 */
export function normalizeImportRow(raw: RawImportRow, index: number, today: string): { row: NormalizedImportRow; errors: ImportRowError[] } {
  const errors: ImportRowError[] = [];
  const line = Math.floor(Number(raw.line)) > 0 ? Math.floor(Number(raw.line)) : index + 1;

  const date = parseDateBR(raw.date);
  if (!date) errors.push({ field: "date", message: text(raw.date) ? "Data inválida (use dd/mm/aaaa)." : "Sem data." });

  const description = text(raw.description, 200);
  if (!description) errors.push({ field: "description", message: "Sem descrição." });

  const amount = parseMoneyBR(raw.value);
  if (amount === null) errors.push({ field: "value", message: text(raw.value) ? "Valor inválido." : "Sem valor." });
  else if (amount === 0) errors.push({ field: "value", message: "Valor zerado." });

  const typeText = text(raw.type, 40);
  let type = parseType(typeText);
  if (!type && typeText) errors.push({ field: "type", message: `Tipo "${typeText}" não reconhecido (use Entrada ou Despesa).` });
  // Sem tipo: valor negativo é despesa, positivo é entrada.
  if (!type) type = amount !== null && amount < 0 ? "expense" : "income";

  const statusText = text(raw.status, 40);
  const settledParsed = parseSettled(statusText);
  if (!settledParsed && statusText) errors.push({ field: "status", message: `Situação "${statusText}" não reconhecida (use Pago ou Pendente).` });
  const settled = settledParsed ? settledParsed === "settled" : Boolean(date && date <= today);
  const status: FinanceStatus = type === "income" ? (settled ? "received" : "pending") : settled ? "paid" : "planned";

  let paidAt = "";
  const paidText = text(raw.paidAt, 40);
  if (paidText) {
    const parsed = parseDateBR(paidText);
    if (!parsed) errors.push({ field: "paidAt", message: "Data de pagamento inválida." });
    else if (settled) paidAt = parsed;
  }
  // Histórico importado: sem data de pagamento, considera pago no vencimento (sem juros por atraso).
  if (settled && !paidAt && date) paidAt = date;

  const parcels = parseInstallments(raw.installments);
  if (!parcels) errors.push({ field: "installments", message: "Parcelas inválidas (use de 1 a 60, ou 2/3)." });

  return {
    row: {
      line,
      date: date || "",
      description,
      type,
      value: amount === null ? 0 : Math.abs(amount),
      category: text(raw.category, 80),
      client: text(raw.client, 200),
      payment: text(raw.payment, 60),
      status,
      paidAt,
      cashbox: text(raw.cashbox, 60),
      bank: text(raw.bank, 80),
      notes: text(raw.notes, 2000),
      installments: parcels?.count || 1,
      installment: parcels?.part,
    },
    errors,
  };
}

/** Chave de duplicidade: mesma data + descrição + valor (+ tipo). */
export function duplicateKey(entry: { date: string; description: string; value: number; type: string }) {
  return `${entry.date}|${fold(entry.description)}|${Math.round(entry.value * 100)}|${entry.type}`;
}

export interface OptionLike {
  value: string;
  label: string;
}

/** Acha a opção de uma lista pelo valor ou pelo nome, sem diferenciar maiúsculas e acentos. */
export function matchOption(options: OptionLike[], input: string): string | null {
  const wanted = fold(input);
  if (!wanted) return null;
  const found = options.find((option) => fold(option.value) === wanted || fold(option.label) === wanted);
  return found ? found.value : null;
}

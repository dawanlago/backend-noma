/* Regras puras do backoffice: Pix, datas, situação de cobranças e cortesias, e números dos relatórios. */

/** Só estes e-mails entram no backoffice. */
export const BACKOFFICE_PEOPLE = [
  { email: "lainovais@nomacria.com", name: "Lai" },
  { email: "dawanlago1@gmail.com", name: "Dawan" },
];

export const isBackofficeEmail = (email: string) => BACKOFFICE_PEOPLE.some((person) => person.email === email);

export const MIN_PASSWORD = 8;

/** Erro da nova senha ("" = ok). A temporária não pode ser repetida. */
export function newPasswordError(password: string, current = "") {
  if (password.length < MIN_PASSWORD) return `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`;
  if (current && password === current) return "Escolha uma senha diferente da atual.";
  return "";
}

/* ---------- Datas (YYYY-MM-DD, fuso de Brasília) ---------- */

export function todayBR(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(now));
}

export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Soma meses mantendo o dia (31/01 + 1 = 28/02). */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number) {
  return new Date(new Date(`${date}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** Último instante do dia em Brasília (a validade vale até o fim do dia). */
export const endOfDayBR = (date: string) => new Date(`${date}T23:59:59.999-03:00`);

/* ---------- Cobranças ---------- */

export function chargeState(charge: { status: string; dueDate: string }, today = todayBR()) {
  if (charge.status !== "open") return charge.status as "paid" | "canceled";
  return charge.dueDate < today ? "overdue" : "open";
}

/* ---------- Cortesias ---------- */

export function courtesyState(item: { startsAt: string; endsAt: string; revokedAt?: Date | null }, today = todayBR()) {
  if (item.revokedAt) return "revoked";
  if (item.endsAt && item.endsAt < today) return "expired";
  return "active";
}

/** Até quando a conta pode entrar por causa da cortesia (null = sem limite). */
export function courtesyAccessUntil(item: { endsAt: string; blockOnEnd: boolean; revokedAt?: Date | null }): Date | null {
  if (!item.blockOnEnd) return null;
  if (item.revokedAt) return item.revokedAt;
  return item.endsAt ? endOfDayBR(item.endsAt) : null;
}

/* ---------- Pix copia e cola (BR Code estático, com valor) ---------- */

const field = (id: string, value: string) => `${id}${String(value.length).padStart(2, "0")}${value}`;

function plain(value: string, max: number) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 .-]/g, "")
    .trim()
    .slice(0, max)
    .trim();
}

export function crc16(text: string) {
  let crc = 0xffff;
  for (const char of text) {
    crc ^= char.charCodeAt(0) << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Chave no formato do Pix: CPF/CNPJ só com números, celular com +55, e-mail minúsculo. */
export function normalizePixKey(value: string) {
  const text = value.trim();
  if (text.includes("@")) return text.toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return text.toLowerCase();
  if (text.startsWith("+")) return `+${text.replace(/\D/g, "")}`;
  // Celular escrito com DDD entre parênteses; sem isso, 11 números são lidos como CPF.
  if (/^\(\d{2}\)/.test(text)) return `+55${text.replace(/\D/g, "")}`;
  return text.replace(/\D/g, "");
}

export function isPixKey(key: string) {
  return (
    (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key) && key.length <= 77) ||
    /^\+55\d{10,11}$/.test(key) ||
    /^(\d{11}|\d{14})$/.test(key) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key)
  );
}

export function pixPayload(input: { key: string; name: string; city: string; amountCents: number; txid: string }) {
  if (!input.key) return "";
  const body = [
    field("00", "01"),
    field("26", field("00", "br.gov.bcb.pix") + field("01", input.key)),
    field("52", "0000"),
    field("53", "986"),
    field("54", (input.amountCents / 100).toFixed(2)),
    field("58", "BR"),
    field("59", plain(input.name, 25) || "NOMA"),
    field("60", plain(input.city, 15) || "BRASIL"),
    field("62", field("05", input.txid.replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***")),
    "6304",
  ].join("");
  return body + crc16(body);
}

/* ---------- Números do painel e dos relatórios ---------- */

export interface ChargeRow {
  status: string;
  dueDate: string;
  paidDate: string;
  amountCents: number;
  method: string;
  customerName: string;
}

/** Os `count` meses (YYYY-MM) que terminam em `last`. */
export function monthsUntil(last: string, count: number) {
  return Array.from({ length: count }, (_, index) => addMonths(`${last}-01`, index - count + 1).slice(0, 7));
}

/** Por mês: previsto (vencimento no mês, sem canceladas) e recebido (pago no mês). */
export function revenueByMonth(charges: ChargeRow[], months: string[]) {
  const rows = new Map(months.map((month) => [month, { month, expectedCents: 0, receivedCents: 0 }]));
  for (const charge of charges) {
    if (charge.status === "canceled") continue;
    const due = rows.get(charge.dueDate.slice(0, 7));
    if (due) due.expectedCents += charge.amountCents;
    const paid = charge.status === "paid" ? rows.get(charge.paidDate.slice(0, 7)) : undefined;
    if (paid) paid.receivedCents += charge.amountCents;
  }
  return [...rows.values()];
}

export const sumCents = (charges: { amountCents: number }[]) => charges.reduce((sum, charge) => sum + charge.amountCents, 0);

/** Cobranças de um período: vencidas nele (previsto) e pagas nele (recebido). */
export function reportTotals(charges: ChargeRow[], from: string, to: string, today = todayBR()) {
  const inside = (date: string) => date >= from && date <= to;
  const due = charges.filter((charge) => charge.status !== "canceled" && inside(charge.dueDate));
  const received = charges.filter((charge) => charge.status === "paid" && inside(charge.paidDate));
  const open = due.filter((charge) => chargeState(charge, today) === "open");
  const overdue = due.filter((charge) => chargeState(charge, today) === "overdue");
  const group = (key: (charge: ChargeRow) => string) => {
    const map = new Map<string, { name: string; count: number; cents: number }>();
    for (const charge of received) {
      const name = key(charge);
      const row = map.get(name) || { name, count: 0, cents: 0 };
      row.count += 1;
      row.cents += charge.amountCents;
      map.set(name, row);
    }
    return [...map.values()].sort((a, b) => b.cents - a.cents);
  };
  const total = (list: ChargeRow[]) => ({ count: list.length, cents: sumCents(list) });
  return {
    expected: total(due),
    received: total(received),
    open: total(open),
    overdue: total(overdue),
    canceled: total(charges.filter((charge) => charge.status === "canceled" && inside(charge.dueDate))),
    byMethod: group((charge) => charge.method || "outro"),
    byCustomer: group((charge) => charge.customerName),
  };
}

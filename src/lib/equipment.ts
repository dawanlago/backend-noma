import { normalizeTags, normalizeUrl, type LinkItem } from "./baseLibrary";

/* Inventário de equipamentos: validação do cadastro e os totais do patrimônio. */

/** available = disponível; in_use = em uso numa gravação; loaned = emprestado; rented = alugado para alguém; maintenance = manutenção; retired = baixa. */
export const EQUIPMENT_STATUSES = ["available", "in_use", "loaned", "rented", "maintenance", "retired"] as const;
export type EquipmentStatus = (typeof EQUIPMENT_STATUSES)[number];

export interface EquipmentInput {
  name: string;
  brand: string;
  line: string;
  category: string;
  tags: string[];
  photo: string;
  quantity: number;
  unitValue: number;
  /** Diária cobrada quando o equipamento é alugado para alguém. */
  dailyRate: number;
  status: EquipmentStatus;
  /** Com quem está (emprestado, alugado ou em uso) e até quando. */
  holder: string;
  returnDate: string;
  serial: string;
  purchaseDate: string;
  links: LinkItem[];
  notes: string;
}

type Result<T> = { data: T; error?: undefined } | { data?: undefined; error: string };

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const blank = (value: unknown) => value === "" || value === null || value === undefined;

function money(value: unknown): number | null {
  const parsed = blank(value) ? 0 : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1e9 ? Math.round(parsed * 100) / 100 : null;
}

function day(value: unknown): string | null {
  if (blank(value)) return "";
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/** Valida o equipamento. `partial`: só os campos enviados (edição). */
export function sanitizeEquipment(body: unknown, partial = false): Result<Partial<EquipmentInput>> {
  const input = (body || {}) as Record<string, unknown>;
  const data: Partial<EquipmentInput> = {};
  const has = (key: string) => !partial || key in input;

  if (has("name")) {
    data.name = text(input.name, 160);
    if (!data.name) return { error: "Informe o nome do equipamento." };
  }
  if (has("brand")) data.brand = text(input.brand, 80);
  if (has("line")) data.line = text(input.line, 80);
  if (has("category")) data.category = text(input.category, 80);
  if (has("tags")) data.tags = normalizeTags(input.tags);
  if (has("photo")) {
    data.photo = normalizeUrl(input.photo);
    if (text(input.photo, 2000) && !data.photo) return { error: "Foto inválida." };
  }
  if (has("quantity")) {
    const quantity = blank(input.quantity) ? 1 : Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) return { error: "Quantidade inválida." };
    data.quantity = quantity;
  }
  if (has("unitValue")) {
    const value = money(input.unitValue);
    if (value === null) return { error: "Valor unitário inválido." };
    data.unitValue = value;
  }
  if (has("dailyRate")) {
    const value = money(input.dailyRate);
    if (value === null) return { error: "Valor da diária inválido." };
    data.dailyRate = value;
  }
  if (has("status")) {
    const status = input.status ?? "available";
    if (!EQUIPMENT_STATUSES.includes(status as EquipmentStatus)) return { error: "Situação inválida." };
    data.status = status as EquipmentStatus;
  }
  if (has("holder")) data.holder = text(input.holder, 160);
  for (const key of ["returnDate", "purchaseDate"] as const) {
    if (!has(key)) continue;
    const value = day(input[key]);
    if (value === null) return { error: key === "returnDate" ? "Data de devolução inválida." : "Data de compra inválida." };
    data[key] = value;
  }
  if (has("serial")) data.serial = text(input.serial, 120);
  if (has("links")) {
    data.links = (Array.isArray(input.links) ? input.links : [])
      .map((item) => {
        const link = (item || {}) as Record<string, unknown>;
        return { label: text(link.label, 120), url: normalizeUrl(link.url) };
      })
      .filter((item) => item.url)
      .slice(0, 30);
  }
  if (has("notes")) data.notes = text(input.notes, 5000);
  // De volta ao estoque: não está mais com ninguém.
  if (data.status && ["available", "retired"].includes(data.status)) {
    data.holder = "";
    data.returnDate = "";
  }
  return { data };
}

interface EquipmentTotals {
  status?: string;
  quantity?: number;
  unitValue?: number;
  returnDate?: string;
}

/** Patrimônio e contagens (em unidades). O que recebeu baixa fica fora. */
export function equipmentSummary(items: EquipmentTotals[], today: string) {
  const units = (list: EquipmentTotals[]) => list.reduce((sum, item) => sum + (item.quantity || 1), 0);
  const active = items.filter((item) => item.status !== "retired");
  const by = (...statuses: string[]) => units(active.filter((item) => statuses.includes(item.status || "available")));
  return {
    patrimony: Math.round(active.reduce((sum, item) => sum + (item.quantity || 1) * (item.unitValue || 0), 0) * 100) / 100,
    active: units(active),
    models: active.length,
    available: by("available"),
    out: by("in_use", "loaned", "rented"),
    maintenance: by("maintenance"),
    overdue: active.filter((item) => ["in_use", "loaned", "rented"].includes(item.status || "") && item.returnDate && item.returnDate < today).length,
  };
}

import { localParts, toInstant } from "../availability";

/*
 * Resumo dos avisos guardados (diário às 08:00, semanal na segunda às 08:00, horário de Brasília).
 * Funções puras (ver digest.test.ts); o envio fica em deliver.ts.
 */

export const DIGEST_HOUR = "08:00";
/** Segunda-feira. */
export const WEEKLY_DIGEST_WEEKDAY = 1;
const DAY = 86_400_000;

/**
 * Até quando os avisos entram no resumo que sai agora: o último 08:00 (diário) ou a última segunda 08:00
 * (semanal). O que chegou depois espera o próximo resumo — assim a rodada pode repetir sem duplicar.
 */
export function digestCutoff(frequency: "daily" | "weekly", now: number): number {
  const { date, weekday } = localParts(now);
  let slot = toInstant(date, DIGEST_HOUR);
  if (frequency === "weekly") slot -= ((weekday - WEEKLY_DIGEST_WEEKDAY + 7) % 7) * DAY;
  if (slot > now) slot -= (frequency === "weekly" ? 7 : 1) * DAY;
  return slot;
}

export interface DigestItem {
  userId: unknown;
  spaceName?: string;
  title: string;
  body?: string;
  link?: string;
  createdAt: Date | string;
  channels?: string[];
}

export interface DigestGroup {
  spaceName: string;
  items: { title: string; body: string; link: string }[];
}

export interface PersonDigest {
  userId: string;
  total: number;
  channels: string[];
  groups: DigestGroup[];
}

/** Agrupa os avisos pendentes por pessoa e, dentro dela, por espaço (mais antigos primeiro). */
export function groupDigest(items: DigestItem[]): PersonDigest[] {
  const people = new Map<string, DigestItem[]>();
  for (const item of items) {
    const id = String(item.userId);
    people.set(id, [...(people.get(id) || []), item]);
  }
  return [...people.entries()].map(([userId, list]) => {
    const sorted = [...list].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    const bySpace = new Map<string, DigestGroup>();
    for (const item of sorted) {
      const name = item.spaceName || "Geral";
      if (!bySpace.has(name)) bySpace.set(name, { spaceName: name, items: [] });
      bySpace.get(name)!.items.push({ title: item.title, body: item.body || "", link: item.link || "" });
    }
    const channels = [...new Set(sorted.flatMap((item) => item.channels || ["system"]))];
    const groups = [...bySpace.values()].sort((a, b) => a.spaceName.localeCompare(b.spaceName, "pt-BR"));
    return { userId, total: sorted.length, channels, groups };
  });
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Título e texto do resumo (sino, e-mail e WhatsApp usam o mesmo texto). */
export function digestText(digest: PersonDigest, frequency: "daily" | "weekly", maxPerGroup = 10) {
  const title = `${frequency === "daily" ? "Resumo do dia" : "Resumo da semana"} dos espaços: ${plural(digest.total, "aviso", "avisos")}`;
  const body = digest.groups
    .map((group) => {
      const lines = group.items.slice(0, maxPerGroup).map((item) => `• ${item.title}`);
      const rest = group.items.length - maxPerGroup;
      if (rest > 0) lines.push(`• e mais ${rest}`);
      return `${group.spaceName} (${group.items.length})\n${lines.join("\n")}`;
    })
    .join("\n\n");
  return { title, body };
}

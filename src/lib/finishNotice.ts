import { isValidPhone } from "./forms";
import { isValidInviteEmail } from "./noteSpaces";

/*
 * "Quem avisar" ao concluir uma demanda: por onde (sistema, e-mail, WhatsApp) e para quem (pessoas da
 * empresa e contatos de fora). Escolhido na hora, ou guardado no quadro como padrão. Sem escolha
 * nenhuma vale o aviso de sempre (lib/demandCompletion).
 */

export const NOTICE_CHANNELS = ["system", "email", "whatsapp"] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

export interface FinishNotice {
  channels: NoticeChannel[];
  /** Pessoas da empresa. */
  userIds: string[];
  /** Contatos de fora (recebem só a frase, sem o link interno). */
  emails: string[];
  phones: string[];
}

/** Contatos de fora por aviso. */
export const MAX_OUTSIDE = 5;
const MAX_PEOPLE = 50;
const ID = /^[a-f0-9]{24}$/i;

const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim()) : []);

/** Aviso válido, ou null quando não veio escolha (= aviso padrão). Canais vazios = não avisar ninguém. */
export function sanitizeFinishNotice(value: unknown): FinishNotice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const wanted = list(input.channels);
  const channels = NOTICE_CHANNELS.filter((channel) => wanted.includes(channel));
  return {
    channels,
    userIds: [...new Set(list(input.userIds).filter((id) => ID.test(id)))].slice(0, MAX_PEOPLE),
    emails: channels.includes("email") ? [...new Set(list(input.emails).map((email) => email.toLowerCase()).filter(isValidInviteEmail))].slice(0, MAX_OUTSIDE) : [],
    phones: channels.includes("whatsapp") ? [...new Set(list(input.phones).filter(isValidPhone))].slice(0, MAX_OUTSIDE) : [],
  };
}

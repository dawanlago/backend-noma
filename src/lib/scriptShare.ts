import crypto from "crypto";

/* Regras do link público do roteiro (/r/<token>): token, conteúdo exposto e limite de acessos. */

export const SCRIPT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Token aleatório (24 caracteres base64url, 144 bits). */
export function newScriptToken() {
  return crypto.randomBytes(18).toString("base64url");
}

export function isScriptToken(value: unknown): value is string {
  return typeof value === "string" && SCRIPT_TOKEN_PATTERN.test(value);
}

/** Link que ainda abre o roteiro: token no formato certo, igual ao salvo e ativo. */
export function linkMatches(link: { token: string; isActive: boolean } | null | undefined, token: unknown) {
  return Boolean(link && link.isActive && isScriptToken(token) && link.token === token);
}

const str = (value: unknown, max = 20_000) => (typeof value === "string" ? value.slice(0, max) : "");
const isImageUrl = (value: string) => /^https?:\/\/[^\s"'<>]+$/i.test(value.trim()) && value.trim().length <= 2048;

export interface PublicScriptScene {
  id: string;
  description: string;
  audio: string;
  duration: string;
  notes: string;
  images: { id: string; url: string; caption: string }[];
}

export interface PublicScript {
  title: string;
  client: string;
  format: string;
  notes: string;
  scenes: PublicScriptScene[];
}

/**
 * Só o conteúdo do roteiro: nunca os vínculos internos (briefing, contato, projeto, demanda).
 * `hideNotes` tira as observações das cenas e as gerais.
 */
export function publicScriptData(raw: unknown, options: { hideNotes?: boolean; title?: string } = {}): PublicScript {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const hide = options.hideNotes === true;
  const scenes = Array.isArray(data.scenes) ? data.scenes : [];
  return {
    title: str(data.title, 300) || str(options.title, 300),
    client: str(data.client, 300),
    format: str(data.format, 300),
    notes: hide ? "" : str(data.notes),
    scenes: scenes
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .slice(0, 500)
      .map((scene, index) => ({
        id: str(scene.id, 40) || String(index + 1),
        description: str(scene.description),
        audio: str(scene.audio),
        duration: str(scene.duration, 40),
        notes: hide ? "" : str(scene.notes),
        images: (Array.isArray(scene.images) ? scene.images : [])
          .filter((image): image is Record<string, unknown> => Boolean(image) && typeof image === "object" && isImageUrl(str((image as Record<string, unknown>).url)))
          .slice(0, 12)
          .map((image, n) => ({ id: str(image.id, 40) || String(n + 1), url: str(image.url).trim(), caption: str(image.caption, 500) })),
      })),
  };
}

/** Acessos por IP + link numa janela: a página consulta a cada ~15s, então 30/min sobra para várias abas. */
export const PUBLIC_SCRIPT_WINDOW_MS = 60_000;
export const PUBLIC_SCRIPT_MAX_HITS = 30;

/**
 * Limite simples em memória (janela fixa). Em servidores com várias instâncias vale por instância,
 * o que só deixa o limite mais folgado — o objetivo é barrar abuso, não contar exato.
 */
export function createRateLimiter(max = PUBLIC_SCRIPT_MAX_HITS, windowMs = PUBLIC_SCRIPT_WINDOW_MS, maxKeys = 10_000) {
  const hits = new Map<string, { start: number; count: number }>();
  return {
    /** true = pode seguir; false = estourou o limite nesta janela. */
    hit(key: string, now = Date.now()) {
      const entry = hits.get(key);
      if (!entry || now - entry.start >= windowMs) {
        if (hits.size >= maxKeys) {
          for (const [k, value] of hits) if (now - value.start >= windowMs) hits.delete(k);
          if (hits.size >= maxKeys) hits.delete(hits.keys().next().value as string);
        }
        hits.set(key, { start: now, count: 1 });
        return true;
      }
      entry.count += 1;
      return entry.count <= max;
    },
    /** Segundos até a janela liberar (cabeçalho Retry-After). */
    retryAfter(key: string, now = Date.now()) {
      const entry = hits.get(key);
      return entry ? Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000)) : 0;
    },
    size: () => hits.size,
  };
}

/** IP de quem chama (primeiro do X-Forwarded-For atrás de proxy, como na Vercel). */
export function clientIp(headers: Record<string, unknown>, fallback = "") {
  const forwarded = headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : typeof forwarded === "string" ? forwarded : "").split(",")[0].trim();
  return (first || fallback || "unknown").slice(0, 64);
}

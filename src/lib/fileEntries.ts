/**
 * "Arquivos" de projetos e demandas: validação de arquivos enviados (Cloudinary) e de links
 * (Google Apresentações, Docs, Planilhas, Drive ou outro site), e conversão dos anexos antigos.
 */
import { parseAssetUrl } from "./cloudinary";

export const MAX_FILES = 100;
/** Envio direto do navegador: mesmo limite do frontend (plano gratuito do Cloudinary). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface FileEntryInput {
  name: string;
  url: string;
  kind: "file" | "link";
  mime: string;
  size: number;
  publicId: string;
  resourceType: "image" | "raw" | "";
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Nome sugerido para links conhecidos do Google. */
export function linkLabel(url: string): string {
  if (/docs\.google\.com\/presentation\//i.test(url)) return "Google Apresentações";
  if (/docs\.google\.com\/document\//i.test(url)) return "Google Docs";
  if (/docs\.google\.com\/spreadsheets\//i.test(url)) return "Google Planilhas";
  if (/drive\.google\.com\//i.test(url)) return "Google Drive";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Link";
  }
}

/**
 * Valida o que a tela enviou. Arquivo: precisa ser da nossa conta do Cloudinary (pasta noma/);
 * o public_id vem da própria URL. Link: só http(s). Devolve o erro (texto) ou o item pronto.
 */
export function parseFileEntry(body: Record<string, unknown>, cloudName: string | undefined): FileEntryInput | string {
  const kind = body.kind === "link" ? "link" : "file";
  const url = text(body.url, 2000);
  if (kind === "link") {
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return "Informe um link começando com http:// ou https://.";
    return { kind, url, name: text(body.name, 200) || linkLabel(url), mime: "", size: 0, publicId: "", resourceType: "" };
  }
  if (!cloudName) return "O envio de arquivos não está configurado.";
  const asset = parseAssetUrl(url, cloudName);
  if (!asset || asset.resourceType === "video") return "Arquivo inválido.";
  const size = Math.max(0, Math.round(Number(body.size) || 0));
  if (size > MAX_FILE_BYTES) return "O arquivo precisa ter até 10 MB.";
  const fallback = url.split("/").pop() || "arquivo";
  return {
    kind,
    url,
    name: text(body.name, 200) || fallback,
    mime: text(body.mime, 120),
    size,
    publicId: asset.publicId,
    resourceType: asset.resourceType,
  };
}

/** Novo nome (renomear): obrigatório, até 200 caracteres. */
export function fileName(value: unknown) {
  return text(value, 200);
}

/** Anexos antigos da demanda ({ name, url }) viram itens de "Arquivos". */
export function attachmentsToFiles(attachments: { name: string; url: string }[], cloudName: string | undefined): FileEntryInput[] {
  return attachments
    .filter((item) => item && (item.name || item.url))
    .map((item) => {
      const url = (item.url || "").trim();
      const asset = cloudName ? parseAssetUrl(url, cloudName) : null;
      if (asset && asset.resourceType !== "video") {
        return { kind: "file" as const, url, name: item.name || url.split("/").pop() || "arquivo", mime: "", size: 0, publicId: asset.publicId, resourceType: asset.resourceType };
      }
      return { kind: "link" as const, url: /^https?:\/\//i.test(url) ? url : "", name: item.name || (url ? linkLabel(url) : "Anexo"), mime: "", size: 0, publicId: "", resourceType: "" as const };
    });
}

import { createHash } from "crypto";
import { env } from "../config/env";

export type CloudinaryResource = "image" | "raw";

/** Pastas permitidas no Cloudinary (tudo fica dentro de "noma/"). */
export const UPLOAD_FOLDERS = ["contatos", "empresas", "marca", "contratos", "propostas", "arquivos", "roteiros", "projetos", "equipamentos"] as const;
export type UploadFolder = (typeof UPLOAD_FOLDERS)[number];

export function cloudinaryConfig() {
  return env.cloudinary;
}

/** Assinatura do Cloudinary: sha1 dos parâmetros em ordem alfabética + api secret. */
export function signParams(params: Record<string, string | number>, apiSecret: string) {
  const payload = Object.keys(params)
    .filter((key) => params[key] !== "" && params[key] !== undefined)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return createHash("sha1").update(payload + apiSecret).digest("hex");
}

/** A URL precisa ser de um arquivo da nossa conta (evita salvar links de terceiros). */
export function isOwnCloudinaryUrl(url: unknown, cloudName: string) {
  return typeof url === "string" && url.startsWith(`https://res.cloudinary.com/${cloudName}/`);
}

/** Apaga o arquivo no Cloudinary (melhor esforço: falha não impede apagar o registro). */
export async function destroyAsset(publicId: string, resourceType: CloudinaryResource) {
  const config = cloudinaryConfig();
  if (!config || !publicId) return;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signParams({ public_id: publicId, timestamp }, config.apiSecret);
  const body = new URLSearchParams({ public_id: publicId, timestamp: String(timestamp), api_key: config.apiKey, signature });
  try {
    await fetch(`https://api.cloudinary.com/v1_1/${config.cloudName}/${resourceType}/destroy`, { method: "POST", body });
  } catch (error) {
    console.log("[cloudinary:destroy-failed]", error instanceof Error ? error.message : error);
  }
}

/** Arquivo do Cloudinary identificado a partir da URL de entrega. */
export interface CloudinaryAsset {
  resourceType: "image" | "raw" | "video";
  type: string;
  /** Com extensão nos arquivos "raw"; sem extensão em imagem/vídeo. */
  publicId: string;
  format: string;
  version: string;
}

/**
 * Lê a URL de entrega (https://res.cloudinary.com/<cloud>/<raw|image|video>/upload/v123/noma/...)
 * Só aceita arquivos da nossa conta e das nossas pastas (noma/...). Devolve null se não for.
 */
export function parseAssetUrl(url: unknown, cloudName: string): CloudinaryAsset | null {
  if (typeof url !== "string" || url.length > 2000) return null;
  const clean = url.split(/[?#]/)[0];
  const prefix = `https://res.cloudinary.com/${cloudName}/`;
  if (!clean.startsWith(prefix)) return null;
  const match = clean.slice(prefix.length).match(/^(image|raw|video)\/(upload|private|authenticated)\/(?:s--[A-Za-z0-9_-]{8}--\/)?(?:v(\d+)\/)?(.+)$/);
  if (!match) return null;
  const [, resourceType, type, version = "", rest] = match;
  let path: string;
  try {
    path = decodeURIComponent(rest);
  } catch {
    return null;
  }
  // Só as pastas do sistema e nada de "subir" pastas.
  if (!path.startsWith("noma/") || path.includes("..")) return null;
  if (resourceType === "raw") return { resourceType, type, publicId: path, format: "", version };
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const hasExt = dot > slash;
  return {
    resourceType: resourceType as CloudinaryAsset["resourceType"],
    type,
    publicId: hasExt ? path.slice(0, dot) : path,
    format: hasExt ? path.slice(dot + 1) : "",
    version,
  };
}

/** Tipo de conteúdo pela extensão (para abrir PDF e imagens no navegador). */
export function mimeFromName(name: string) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map: Record<string, string> = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    svg: "image/svg+xml",
    txt: "text/plain; charset=utf-8",
    csv: "text/csv; charset=utf-8",
    mp4: "video/mp4",
    mov: "video/quicktime",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    zip: "application/zip",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * Link assinado e temporário de download pela API do Cloudinary (equivale ao
 * `private_download_url` do SDK). Funciona mesmo com a entrega de PDF/ZIP bloqueada
 * na conta (Settings → Security) e para arquivos "raw" com entrega restrita.
 */
export function privateDownloadUrl(
  asset: CloudinaryAsset,
  options: { expiresInSec?: number; attachment?: boolean; now?: number; config?: ReturnType<typeof cloudinaryConfig> } = {},
) {
  const config = options.config || cloudinaryConfig();
  if (!config) return "";
  const timestamp = Math.floor((options.now ?? Date.now()) / 1000);
  const params: Record<string, string | number> = {
    public_id: asset.publicId,
    type: asset.type || "upload",
    timestamp,
    expires_at: timestamp + (options.expiresInSec ?? 600),
  };
  if (asset.format) params.format = asset.format;
  if (options.attachment) params.attachment = "true";
  const signature = signParams(params, config.apiSecret);
  const query = new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])), api_key: config.apiKey, signature });
  return `https://api.cloudinary.com/v1_1/${config.cloudName}/${asset.resourceType}/download?${query.toString()}`;
}

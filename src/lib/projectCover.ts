/** Capa do quadro: só link https (imagem enviada ao Cloudinary ou link externo); o resto vira vazio. */
export function safeCover(value: unknown): string {
  if (typeof value !== "string") return "";
  const link = value.trim();
  return /^https:\/\/[^\s"'<>()\\]+$/i.test(link) && link.length <= 2000 ? link : "";
}

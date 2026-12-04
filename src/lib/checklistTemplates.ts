import { Types } from "mongoose";
import ChecklistTemplate from "../models/ChecklistTemplate";

/* Modelos de checklist dos pareceres: regras puras (testadas) e a criação dos modelos padrão. */

type Id = Types.ObjectId | string;

export const MAX_TEMPLATE_ITEMS = 100;

export const DEFAULT_TEMPLATES: { key: string; name: string; items: string[] }[] = [
  {
    key: "producao",
    name: "Parecer do material (Produção)",
    items: ["Áudio limpo e sem ruído", "Cortes e ritmo coerentes", "Legendas sem erro", "Identidade visual respeitada", "Formato e duração conforme briefing"],
  },
  {
    key: "comercial",
    name: "Parecer do lead (Comercial)",
    items: ["Fit com o perfil de cliente", "Orçamento compatível", "Decisor identificado", "Prazo definido", "Próximo passo combinado"],
  },
];

/** Nome do modelo: texto aparado, até 80 caracteres. */
export function templateName(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

/** Itens do modelo: aceita textos ou itens do checklist ({ text }); sem vazios nem repetidos. */
export function templateItems(value: unknown) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of value) {
    const text = (typeof raw === "string" ? raw : raw && typeof raw === "object" ? String((raw as { text?: unknown }).text ?? "") : "").trim().slice(0, 300);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    items.push(text);
    if (items.length >= MAX_TEMPLATE_ITEMS) break;
  }
  return items;
}

/** Renomear/editar/excluir: quem criou ou admin. Os padrão (sem autor): só admin. */
export function canManageTemplate(template: { createdBy?: unknown }, userId: Id, isAdmin: boolean) {
  return isAdmin || (Boolean(template.createdBy) && String(template.createdBy) === String(userId));
}

/** Cria os modelos padrão que a empresa ainda não teve (os excluídos ficam escondidos e não voltam). */
export async function ensureDefaultTemplates(orgId: Id) {
  const existing = await ChecklistTemplate.find({ defaultKey: { $in: DEFAULT_TEMPLATES.map((item) => item.key) } })
    .select("defaultKey")
    .lean();
  for (const [index, item] of DEFAULT_TEMPLATES.entries()) {
    if (existing.some((entry) => entry.defaultKey === item.key)) continue;
    try {
      await ChecklistTemplate.updateOne(
        { defaultKey: item.key },
        {
          $setOnInsert: {
            name: item.name,
            items: item.items,
            defaultKey: item.key,
            orgId: new Types.ObjectId(String(orgId)),
            createdAt: new Date(Date.now() + index),
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  }
}

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import ChecklistTemplate from "../models/ChecklistTemplate";
import NoteSpace from "../models/NoteSpace";
import { canManageTemplate, ensureDefaultTemplates, templateItems, templateName } from "../lib/checklistTemplates";

/*
 * Modelos de checklist dos pareceres (por empresa). Todos com acesso às anotações usam e criam;
 * renomear, editar e excluir: quem criou ou admin (os padrão: só admin).
 */

const isOrgAdmin = (req: Request) => req.access?.role === "admin";

function present(req: Request, template: { createdBy?: unknown; spaceId?: unknown; defaultKey?: string }) {
  return {
    ...template,
    isDefault: Boolean(template.defaultKey),
    canManage: canManageTemplate(template, req.user!._id, isOrgAdmin(req)),
  };
}

async function validSpaceId(value: unknown) {
  if (!value || !isValidObjectId(value)) return undefined;
  return (await NoteSpace.exists({ _id: value })) ? (value as string) : undefined;
}

async function findManageable(req: Request, res: Response) {
  const doc = isValidObjectId(req.params.id) ? await ChecklistTemplate.findOne({ _id: req.params.id, deletedAt: { $exists: false } }) : null;
  if (!doc) {
    res.status(404).json({ error: "Modelo não encontrado." });
    return null;
  }
  if (!canManageTemplate(doc, req.user!._id, isOrgAdmin(req))) {
    res.status(403).json({ error: "Só quem criou o modelo ou um administrador pode alterá-lo." });
    return null;
  }
  return doc;
}

/** GET /checklist-templates — modelos da empresa (os padrão são criados no primeiro acesso). */
export async function listTemplates(req: Request, res: Response, next: NextFunction) {
  try {
    await ensureDefaultTemplates(req.access!.org._id);
    const docs = await ChecklistTemplate.find({ deletedAt: { $exists: false } }).sort({ createdAt: 1 }).lean();
    res.json({ data: docs.map((doc) => present(req, doc)) });
  } catch (error) {
    next(error);
  }
}

/** POST /checklist-templates { name, items, spaceId? } */
export async function createTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    const name = templateName(req.body?.name);
    const items = templateItems(req.body?.items);
    if (!name) {
      res.status(400).json({ error: "Informe o nome do modelo." });
      return;
    }
    if (!items.length) {
      res.status(400).json({ error: "O modelo precisa de pelo menos um item." });
      return;
    }
    const doc = await ChecklistTemplate.create({ name, items, spaceId: await validSpaceId(req.body?.spaceId), createdBy: req.user!._id });
    res.status(201).json({ data: present(req, doc.toJSON()) });
  } catch (error) {
    next(error);
  }
}

/** PATCH /checklist-templates/:id { name?, items?, spaceId? } */
export async function updateTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await findManageable(req, res);
    if (!doc) return;
    const name = templateName(req.body?.name);
    if (name) doc.name = name;
    if (req.body?.items !== undefined) {
      const items = templateItems(req.body.items);
      if (!items.length) {
        res.status(400).json({ error: "O modelo precisa de pelo menos um item." });
        return;
      }
      doc.items = items;
    }
    if (req.body?.spaceId !== undefined) doc.spaceId = (await validSpaceId(req.body.spaceId)) as never;
    await doc.save();
    res.json({ data: present(req, doc.toJSON()) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /checklist-templates/:id — os padrão só ficam escondidos (não voltam). */
export async function deleteTemplate(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await findManageable(req, res);
    if (!doc) return;
    if (doc.defaultKey) {
      doc.deletedAt = new Date();
      await doc.save();
    } else {
      await doc.deleteOne();
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import { monthlyTotal, REFERENCE_TYPES, sanitizeReference, sanitizeWorkTool, type ReferenceType } from "../lib/baseLibrary";
import Company from "../models/Company";
import Project from "../models/Project";
import Reference from "../models/Reference";
import WorkTool from "../models/WorkTool";

/*
 * Base de dados operacional (módulo "base"): ferramentas de uso e banco de referências.
 * São registros da equipe: quem tem o módulo vê e edita todos (não há "meus/de todos").
 */

function notFound(res: Response, label: string) {
  res.status(404).json({ error: `${label} não encontrada.` });
}

// ---------- Ferramentas de uso ----------

/** GET /work-tools — lista + custo mensal das assinadas. */
export async function listWorkTools(_req: Request, res: Response, next: NextFunction) {
  try {
    const data = await WorkTool.find().sort({ status: 1, name: 1 }).lean();
    res.json({
      data,
      summary: {
        monthlyTotal: monthlyTotal(data),
        active: data.filter((tool) => (tool.status || "active") === "active").length,
        wishlist: data.filter((tool) => tool.status === "wishlist").length,
        cancelled: data.filter((tool) => tool.status === "cancelled").length,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function createWorkTool(req: Request, res: Response, next: NextFunction) {
  try {
    const result = sanitizeWorkTool(req.body);
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await WorkTool.create({ ...result.data, ownerId: req.user!._id });
    res.status(201).json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function updateWorkTool(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, "Ferramenta");
    const result = sanitizeWorkTool(req.body, true);
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await WorkTool.findByIdAndUpdate(req.params.id, { $set: result.data }, { new: true, runValidators: true });
    if (!doc) return notFound(res, "Ferramenta");
    res.json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function deleteWorkTool(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, "Ferramenta");
    const doc = await WorkTool.findByIdAndDelete(req.params.id);
    if (!doc) return notFound(res, "Ferramenta");
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

// ---------- Banco de referências ----------

/** Junta o nome do cliente e do projeto (para os cartões e filtros). */
async function withLinkedNames<T extends { clientId?: unknown; projectId?: unknown }>(docs: T[]) {
  const ids = (key: "clientId" | "projectId") => [...new Set(docs.map((doc) => (doc[key] ? String(doc[key]) : "")).filter(Boolean))];
  const [companies, projects] = await Promise.all([
    Company.find({ _id: { $in: ids("clientId") } }).select("name logo").lean(),
    Project.find({ _id: { $in: ids("projectId") } }).select("name").lean(),
  ]);
  const companyNames = new Map(companies.map((item) => [String(item._id), item.name]));
  const projectNames = new Map(projects.map((item) => [String(item._id), item.name || ""]));
  return docs.map((doc) => ({
    ...doc,
    clientName: doc.clientId ? companyNames.get(String(doc.clientId)) || "" : "",
    projectName: doc.projectId ? projectNames.get(String(doc.projectId)) || "" : "",
  }));
}

/** GET /references?type=&tag=&clientId=&projectId= */
export async function listReferences(req: Request, res: Response, next: NextFunction) {
  try {
    const filter: Record<string, unknown> = {};
    const { type, tag, clientId, projectId } = req.query;
    if (typeof type === "string" && REFERENCE_TYPES.includes(type as ReferenceType)) filter.type = type;
    if (typeof tag === "string" && tag.trim()) filter.tags = tag.trim();
    if (typeof clientId === "string" && isValidObjectId(clientId)) filter.clientId = clientId;
    if (typeof projectId === "string" && isValidObjectId(projectId)) filter.projectId = projectId;
    const docs = await Reference.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ data: await withLinkedNames(docs) });
  } catch (error) {
    next(error);
  }
}

export async function createReference(req: Request, res: Response, next: NextFunction) {
  try {
    const result = sanitizeReference(req.body);
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await Reference.create({ ...result.data, ownerId: req.user!._id });
    const [data] = await withLinkedNames([doc.toObject()]);
    res.status(201).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function updateReference(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, "Referência");
    const result = sanitizeReference(req.body, true);
    if (result.error) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await Reference.findByIdAndUpdate(req.params.id, { $set: result.data }, { new: true, runValidators: true }).lean();
    if (!doc) return notFound(res, "Referência");
    const [data] = await withLinkedNames([doc]);
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

export async function deleteReference(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return notFound(res, "Referência");
    const doc = await Reference.findByIdAndDelete(req.params.id);
    if (!doc) return notFound(res, "Referência");
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

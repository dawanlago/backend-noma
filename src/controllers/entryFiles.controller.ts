import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, type Types } from "mongoose";
import Note from "../models/Note";
import Project from "../models/Project";
import StoredFile from "../models/StoredFile";
import FinanceEntry from "../models/FinanceEntry";
import Task from "../models/Task";
import type { IFileEntry } from "../models/fileEntry";
import { cloudinaryConfig, destroyAsset, parseAssetUrl, privateDownloadUrl } from "../lib/cloudinary";
import { MAX_FILES, fileName, parseFileEntry } from "../lib/fileEntries";
import { projectScope, projectSections } from "../lib/projectAccess";
import { findAccessibleTask, taskSections } from "../lib/taskAccess";
import { visibleTo } from "./note.controller";

type FileList = Types.DocumentArray<IFileEntry & Types.Subdocument>;

interface FileOwner {
  files: FileList;
  save: () => Promise<unknown>;
}

/** Demanda acessível e com a seção "Documentos e arquivos" liberada no projeto. */
async function taskTarget(req: Request): Promise<FileOwner | null> {
  const task = await findAccessibleTask(req, String(req.params.id));
  if (!task) return null;
  return (await taskSections(req, task)).includes("documentos") ? task : null;
}

/** Projeto do alcance da pessoa e com a seção "Documentos e arquivos" liberada. */
async function projectTarget(req: Request): Promise<FileOwner | null> {
  if (!isValidObjectId(req.params.id)) return null;
  const project = await Project.findOne({ _id: req.params.id, ...projectScope(req) });
  if (!project) return null;
  return projectSections(req, project).includes("documentos") ? project : null;
}

/** Lista devolvida pela API: mais novos primeiro. */
function present(files: FileList) {
  return files.map((file) => file.toObject()).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

function handlers(find: (req: Request) => Promise<FileOwner | null>, notFoundText: string) {
  const notFound = (res: Response) => res.status(404).json({ error: notFoundText });
  return {
    /** POST .../files { kind: "file", name, url, mime, size } | { kind: "link", url, name? } */
    async add(req: Request, res: Response, next: NextFunction) {
      try {
        const target = await find(req);
        if (!target) return void notFound(res);
        if (target.files.length >= MAX_FILES) {
          res.status(400).json({ error: `Limite de ${MAX_FILES} arquivos.` });
          return;
        }
        const entry = parseFileEntry((req.body || {}) as Record<string, unknown>, cloudinaryConfig()?.cloudName);
        if (typeof entry === "string") {
          res.status(400).json({ error: entry });
          return;
        }
        target.files.push({ ...entry, uploadedBy: req.user!._id, uploadedByName: req.user!.name || "", createdAt: new Date() });
        await target.save();
        res.status(201).json({ data: present(target.files) });
      } catch (error) {
        next(error);
      }
    },
    /** PATCH .../files/:fileId { name } — renomear. */
    async rename(req: Request, res: Response, next: NextFunction) {
      try {
        const target = await find(req);
        const file = target?.files.id(String(req.params.fileId));
        if (!target || !file) return void res.status(404).json({ error: "Arquivo não encontrado." });
        const name = fileName(req.body?.name);
        if (!name) {
          res.status(400).json({ error: "Informe o nome." });
          return;
        }
        file.name = name;
        await target.save();
        res.json({ data: present(target.files) });
      } catch (error) {
        next(error);
      }
    },
    /** DELETE .../files/:fileId — tira da lista e apaga do Cloudinary (melhor esforço). */
    async remove(req: Request, res: Response, next: NextFunction) {
      try {
        const target = await find(req);
        const file = target?.files.id(String(req.params.fileId));
        if (!target || !file) return void res.status(404).json({ error: "Arquivo não encontrado." });
        const { kind, publicId, resourceType } = file;
        file.deleteOne();
        await target.save();
        if (kind === "file" && publicId && (resourceType === "raw" || resourceType === "image")) await destroyAsset(publicId, resourceType);
        res.json({ data: present(target.files) });
      } catch (error) {
        next(error);
      }
    },
  };
}

export const taskFiles = handlers(taskTarget, "Demanda não encontrada.");
export const projectFiles = handlers(projectTarget, "Projeto não encontrado.");

/** A pessoa enxerga algum registro (da empresa atual) que guarda este arquivo? */
export async function canOpenFile(req: Request, url: string): Promise<boolean> {
  // Demandas (arquivos novos e anexos antigos).
  const tasks = await Task.find({ $or: [{ "files.url": url }, { "attachments.url": url }] }).select("_id").limit(20).lean();
  for (const item of tasks) {
    const task = await findAccessibleTask(req, String(item._id));
    if (task && (await taskSections(req, task)).includes("documentos")) return true;
  }
  // Projetos.
  const projects = await Project.find({ "files.url": url, ...projectScope(req) }).select("ownerId supervisorId memberAccess").limit(20).lean();
  if (projects.some((project) => projectSections(req, project).includes("documentos"))) return true;
  // Anotações (anexos) que a pessoa vê.
  if (await Note.exists({ "attachments.url": url, ...(await visibleTo(req)) })) return true;
  // Contratos importados (módulo Contratos).
  const contracts = req.access?.levels.contratos;
  if (contracts && contracts !== "none") {
    if (await StoredFile.exists({ url, ...(contracts === "all" ? {} : { ownerId: req.user!._id }) })) return true;
  }
  // PDF do boleto (CRM / Financeiro).
  const levels = req.access?.levels;
  if ((levels?.crm && levels.crm !== "none") || (levels?.financeiro && levels.financeiro !== "none")) {
    if (await FinanceEntry.exists({ boletoUrl: url })) return true;
  }
  return false;
}

/**
 * GET /files/open-url?url= — link assinado e temporário (10 min) para abrir um arquivo do
 * Cloudinary. Resolve o "HTTP ERROR 401" dos PDFs: a conta bloqueia a entrega direta de PDF/ZIP,
 * mas o download assinado pela API funciona (e abre o PDF no navegador).
 */
export async function openFileUrl(req: Request, res: Response, next: NextFunction) {
  try {
    const config = cloudinaryConfig();
    const url = typeof req.query.url === "string" ? req.query.url.trim() : "";
    if (!config) {
      res.status(503).json({ error: "O envio de arquivos não está configurado." });
      return;
    }
    const asset = parseAssetUrl(url, config.cloudName);
    if (!asset) {
      res.status(400).json({ error: "Arquivo inválido." });
      return;
    }
    if (!(await canOpenFile(req, url))) {
      res.status(404).json({ error: "Arquivo não encontrado ou sem acesso." });
      return;
    }
    res.json({ data: { url: privateDownloadUrl(asset, { attachment: req.query.download === "1" }) } });
  } catch (error) {
    next(error);
  }
}

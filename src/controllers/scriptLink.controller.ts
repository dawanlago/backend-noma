import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, type Types } from "mongoose";
import AppSettings from "../models/AppSettings";
import Company from "../models/Company";
import Contact from "../models/Contact";
import Project from "../models/Project";
import ScriptLink, { type IScriptLink } from "../models/ScriptLink";
import Task from "../models/Task";
import ToolDocument from "../models/ToolDocument";
import { recordScope, useModuleScope } from "../lib/ownership";
import { hasModule } from "../lib/permissions";
import { clientIp, createRateLimiter, isScriptToken, newScriptToken, publicScriptData } from "../lib/scriptShare";
import { TOOL_MODULES } from "../types";

/* Link público do roteiro (/r/<token>): somente leitura, sempre a versão salva mais recente. */

const UNAVAILABLE = "Este link de roteiro não está mais disponível.";
const limiter = createRateLimiter();

/** Roteiro que o usuário pode ver/alterar (mesmas regras de dono das ferramentas). */
async function ownedScript(req: Request, res: Response) {
  if (!hasModule(req.user!, TOOL_MODULES.script)) {
    res.status(403).json({ error: "Seu usuário não tem acesso a esta ferramenta." });
    return null;
  }
  useModuleScope(req, TOOL_MODULES.script);
  const doc = isValidObjectId(req.params.id)
    ? await ToolDocument.findOne({ _id: req.params.id, tool: "script", ...recordScope(req) }).select("_id ownerId").lean()
    : null;
  if (!doc) {
    res.status(404).json({ error: "Roteiro não encontrado." });
    return null;
  }
  return doc;
}

function shareInfo(link: IScriptLink | null) {
  return {
    link: link
      ? { token: link.token, isActive: link.isActive, hideNotes: link.hideNotes, createdAt: link.createdAt, updatedAt: link.updatedAt }
      : null,
  };
}

/** GET /tools/script/documents/:id/share */
export async function getScriptShare(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await ownedScript(req, res);
    if (!doc) return;
    res.json({ data: shareInfo(await ScriptLink.findOne({ documentId: doc._id })) });
  } catch (error) {
    next(error);
  }
}

/** POST /tools/script/documents/:id/share { regenerate?, hideNotes? } — cria, reativa ou troca o link. */
export async function createScriptShare(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await ownedScript(req, res);
    if (!doc) return;
    const hideNotes = typeof req.body?.hideNotes === "boolean" ? req.body.hideNotes : undefined;
    let link = await ScriptLink.findOne({ documentId: doc._id });
    if (!link) {
      link = await ScriptLink.create({ token: newScriptToken(), documentId: doc._id, ownerId: doc.ownerId, hideNotes: hideNotes ?? false });
    } else {
      // Gerar um novo link invalida o anterior na hora.
      if (req.body?.regenerate === true) link.token = newScriptToken();
      if (hideNotes !== undefined) link.hideNotes = hideNotes;
      link.isActive = true;
      await link.save();
    }
    res.status(201).json({ data: shareInfo(link) });
  } catch (error) {
    next(error);
  }
}

/** PATCH /tools/script/documents/:id/share { hideNotes } — opções do link. */
export async function updateScriptShare(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await ownedScript(req, res);
    if (!doc) return;
    if (typeof req.body?.hideNotes !== "boolean") {
      res.status(400).json({ error: "Informe hideNotes." });
      return;
    }
    const link = await ScriptLink.findOneAndUpdate(
      { documentId: doc._id },
      { $set: { hideNotes: req.body.hideNotes } },
      { returnDocument: "after" },
    );
    if (!link) {
      res.status(404).json({ error: "Este roteiro ainda não tem link." });
      return;
    }
    res.json({ data: shareInfo(link) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /tools/script/documents/:id/share — desativa o link (quem tiver o endereço deixa de abrir). */
export async function disableScriptShare(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await ownedScript(req, res);
    if (!doc) return;
    const link = await ScriptLink.findOneAndUpdate({ documentId: doc._id }, { $set: { isActive: false } }, { returnDocument: "after" });
    res.json({ data: shareInfo(link) });
  } catch (error) {
    next(error);
  }
}

/** Remove o link junto com o roteiro. */
export async function removeScriptShare(documentId: Types.ObjectId) {
  await ScriptLink.deleteMany({ documentId });
}

/**
 * Para a listagem de roteiros: nomes do cliente/projeto/demanda vinculados e se há link ativo.
 * Os nomes vêm do cadastro (o texto salvo no roteiro é só o fallback dos roteiros antigos).
 */
export async function scriptListMeta(docs: { _id: Types.ObjectId; data?: Record<string, unknown> }[]) {
  const ids = (key: string) =>
    [...new Set(docs.map((doc) => doc.data?.[key]).filter((value): value is string => typeof value === "string" && isValidObjectId(value)))];
  const [contacts, companies, projects, tasks, links] = await Promise.all([
    ids("contactId").length ? Contact.find({ _id: { $in: ids("contactId") } }).select("name").lean() : [],
    ids("companyId").length ? Company.find({ _id: { $in: ids("companyId") } }).select("name").lean() : [],
    ids("projectId").length ? Project.find({ _id: { $in: ids("projectId") } }).select("name clientName").lean() : [],
    ids("taskId").length ? Task.find({ _id: { $in: ids("taskId") } }).select("title").lean() : [],
    ScriptLink.find({ documentId: { $in: docs.map((doc) => doc._id) } }).select("documentId isActive").lean(),
  ]);
  const byId = <T extends { _id: Types.ObjectId }>(list: T[]) => new Map(list.map((item) => [String(item._id), item]));
  const contactMap = byId(contacts);
  const companyMap = byId(companies);
  const projectMap = byId(projects);
  const taskMap = byId(tasks);
  const linkMap = new Map(links.map((link) => [String(link.documentId), link.isActive]));
  return new Map(
    docs.map((doc) => {
      const data = doc.data || {};
      const company = typeof data.companyId === "string" ? companyMap.get(data.companyId) : undefined;
      const contact = typeof data.contactId === "string" ? contactMap.get(data.contactId) : undefined;
      const project = typeof data.projectId === "string" ? projectMap.get(data.projectId) : undefined;
      const task = typeof data.taskId === "string" ? taskMap.get(data.taskId) : undefined;
      const clientText = typeof data.client === "string" ? data.client.trim() : "";
      return [
        String(doc._id),
        {
          client: company
            ? { kind: "company" as const, id: String(company._id), name: company.name }
            : contact
              ? { kind: "contact" as const, id: String(contact._id), name: contact.name }
              : null,
          clientText,
          project: project ? { id: String(project._id), name: project.name, clientName: project.clientName || "" } : null,
          task: task ? { id: String(task._id), title: task.title } : null,
          shareActive: linkMap.get(String(doc._id)) === true,
        },
      ];
    }),
  );
}

/* --------------------------------- Público --------------------------------- */

/** GET /public/scripts/:token[?since=<updatedAt>] — só o conteúdo do roteiro, sem login. */
export async function getPublicScript(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.params.token;
    if (!isScriptToken(token)) {
      res.status(404).json({ error: UNAVAILABLE });
      return;
    }
    const key = `${clientIp(req.headers, req.ip)}:${token}`;
    if (!limiter.hit(key)) {
      res.setHeader("Retry-After", String(limiter.retryAfter(key)));
      res.status(429).json({ error: "Muitas atualizações em pouco tempo. Aguarde um instante." });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const link = await ScriptLink.findOne({ token, isActive: true }).select("documentId hideNotes updatedAt").lean();
    const doc = link ? await ToolDocument.findOne({ _id: link.documentId, tool: "script" }).select("title data updatedAt").lean() : null;
    if (!link || !doc) {
      res.status(404).json({ error: UNAVAILABLE });
      return;
    }
    const updatedAt = new Date(doc.updatedAt).toISOString();
    // Versão = roteiro + opções do link (esconder observações também muda o que aparece).
    const version = `${updatedAt}~${new Date(link.updatedAt).getTime()}`;
    // A página consulta de tempos em tempos: sem mudança, responde só a versão.
    if (typeof req.query.since === "string" && req.query.since === version) {
      res.json({ data: { unchanged: true, updatedAt, version } });
      return;
    }
    const settings = await AppSettings.findOne({ key: "main" }).select("companyName brand.logo brand.defaultColor").lean();
    const logo = settings?.brand?.logo || "";
    res.json({
      data: {
        unchanged: false,
        updatedAt,
        version,
        hideNotes: link.hideNotes,
        script: publicScriptData(doc.data, { hideNotes: link.hideNotes, title: doc.title }),
        brand: {
          name: settings?.companyName || "",
          // Só links (data: URL pesada não vai a cada atualização).
          logo: /^https:\/\/[^\s"'<>]+$/i.test(logo) && logo.length <= 2048 ? logo : "",
          color: /^#[0-9a-f]{6}$/i.test(settings?.brand?.defaultColor || "") ? settings!.brand.defaultColor : "",
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

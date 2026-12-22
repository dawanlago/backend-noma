import type { NextFunction, Request, Response } from "express";
import ToolDocument from "../models/ToolDocument";
import { hasModule } from "../lib/permissions";
import { ownerScope, recordScope, useModuleScope, withOwnerNames } from "../lib/ownership";
import { findScript, sanitizeSharedWith, sharedLevel, withShared } from "../lib/scriptAccess";
import { orgPeopleFilter } from "../lib/orgPeople";
import { currentOrgId } from "../lib/tenant";
import { notify } from "../lib/notifications";
import User from "../models/User";
import { TOOL_MODULES, type ToolKey } from "../types";
import { cleanTemplateData, proposalPreview, PROPOSAL_LIST_FIELDS } from "../lib/proposalTemplates";
import { removeProposalShare, shareSummaries } from "./proposalLink.controller";
import { removeScriptShare, scriptListMeta } from "./scriptLink.controller";

/** Campos de `data` que a listagem de roteiros traz (vínculos), sem as cenas. */
const SCRIPT_LIST_FIELDS = "-data.scenes -data.notes -data.format";

const TOOLS: ToolKey[] = ["proposal", "contract", "budget", "briefing", "script"];

function toolParam(req: Request, res: Response): ToolKey | null {
  const tool = req.params.tool as ToolKey;
  if (!TOOLS.includes(tool)) {
    res.status(404).json({ error: "Ferramenta não encontrada." });
    return null;
  }
  // Roteiro compartilhado (ou de um projeto da pessoa) abre mesmo sem o módulo Roteiros; findScript confere.
  const sharedScript = tool === "script" && Boolean(req.params.id) && (req.method === "GET" || req.method === "PATCH");
  if (!sharedScript && !hasModule(req.user!, TOOL_MODULES[tool])) {
    res.status(403).json({ error: "Seu usuário não tem acesso a esta ferramenta." });
    return null;
  }
  useModuleScope(req, TOOL_MODULES[tool]);
  return tool;
}

export async function listToolDocuments(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    // A listagem não traz `data`: propostas podem carregar imagens pesadas.
    // Roteiros de um briefing: ?briefingId=
    const briefingId = tool === "script" && typeof req.query.briefingId === "string" ? req.query.briefingId : "";
    const byBriefing = /^[a-f0-9]{24}$/.test(briefingId) ? { "data.briefingId": briefingId } : {};
    const scope = ownerScope(req);
    // Roteiros: os da pessoa e os que compartilharam com ela.
    const reach = tool === "script" && recordScope(req).ownerId ? withShared(scope, req.user!._id) : scope;
    // Modelos de proposta (?templates=1) são da equipe toda; a lista normal não mostra modelos.
    const templates = tool === "proposal" && req.query.templates === "1";
    const kind = tool === "proposal" ? { isTemplate: templates ? true : { $ne: true } } : {};
    const docs = await ToolDocument.find({ tool, ...(templates ? {} : reach), ...byBriefing, ...kind })
      .select(tool === "script" ? SCRIPT_LIST_FIELDS : tool === "proposal" ? PROPOSAL_LIST_FIELDS : "-data")
      .sort({ updatedAt: -1 })
      .lean();
    const withNames = await withOwnerNames(docs);
    if (tool === "script") {
      // Roteiros levam os vínculos (cliente, projeto, demanda) com os nomes atuais e se há link público.
      const meta = await scriptListMeta(docs);
      const all = !recordScope(req).ownerId;
      res.json({
        data: withNames.map(({ data, ...doc }) => ({
          ...doc,
          links: meta.get(String(doc._id)) || null,
          access: all || String(doc.ownerId) === String(req.user!._id) ? "owner" : sharedLevel(doc.sharedWith, req.user!._id) || "view",
        })),
      });
      return;
    }
    if (tool !== "proposal") {
      res.json({ data: withNames });
      return;
    }
    // Propostas levam o resumo do link público (selo "Visto há…").
    const shares = await shareSummaries(docs.map((doc) => doc._id));
    const mine = recordScope(req).ownerId;
    res.json({
      data: withNames.map(({ data, ...doc }) => ({
        ...doc,
        preview: proposalPreview(data),
        canEdit: !mine || String(doc.ownerId) === String(req.user!._id),
        share: shares.get(String(doc._id)) || null,
      })),
    });
  } catch (error) {
    next(error);
  }
}

export async function getToolDocument(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    if (tool === "script") {
      const found = await findScript(req, String(req.params.id));
      if (!found) {
        res.status(404).json({ error: "Documento não encontrado." });
        return;
      }
      const [script] = await withOwnerNames([found.doc.toObject()]);
      res.json({ data: { ...script, access: found.right } });
      return;
    }
    const doc = await ToolDocument.findOne({ _id: req.params.id, tool, ...recordScope(req) }).lean();
    if (!doc) {
      res.status(404).json({ error: "Documento não encontrado." });
      return;
    }
    const [withName] = await withOwnerNames([doc]);
    res.json({ data: withName });
  } catch (error) {
    next(error);
  }
}

export async function createToolDocument(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    const doc = await ToolDocument.create({
      tool,
      ownerId: req.user!._id,
      title: req.body.title,
      data: req.body.data || {},
    });
    res.status(201).json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function updateToolDocument(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    const found = tool === "script" ? await findScript(req, String(req.params.id)) : null;
    const doc = tool === "script" ? found?.doc : await ToolDocument.findOne({ _id: req.params.id, tool, ...recordScope(req) });
    if (!doc) {
      res.status(404).json({ error: "Documento não encontrado." });
      return;
    }
    if (found?.right === "view") {
      res.status(403).json({ error: "Este roteiro foi liberado para você só para leitura. Peça a quem criou para permitir a edição." });
      return;
    }
    if (typeof req.body.title === "string") doc.title = req.body.title;
    if (req.body.data && typeof req.body.data === "object") {
      doc.data = req.body.data;
      doc.markModified("data");
    }
    await doc.save();
    res.json({ data: { ...doc.toJSON(), ...(found ? { access: found.right } : {}) } });
  } catch (error) {
    next(error);
  }
}

export async function duplicateToolDocument(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    const source =
      tool === "script"
        ? (await findScript(req, String(req.params.id)))?.doc.toObject()
        : // Modelo de proposta: qualquer pessoa com acesso a propostas pode usar.
          await ToolDocument.findOne({ _id: req.params.id, tool, ...(tool === "proposal" ? { $or: [recordScope(req), { isTemplate: true }] } : recordScope(req)) }).lean();
    if (!source) {
      res.status(404).json({ error: "Documento não encontrado." });
      return;
    }
    // { asTemplate: true, title }: guarda como modelo, sem os dados do cliente. Copiar um modelo cria uma proposta normal.
    const asTemplate = tool === "proposal" && req.body?.asTemplate === true;
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 160) : "";
    const doc = await ToolDocument.create({
      tool,
      ownerId: req.user!._id,
      title: title || (asTemplate || source.isTemplate ? source.title : `${source.title} (cópia)`),
      data: asTemplate ? cleanTemplateData(source.data) : source.data,
      ...(asTemplate ? { isTemplate: true } : {}),
    });
    res.status(201).json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function deleteToolDocument(req: Request, res: Response, next: NextFunction) {
  try {
    const tool = toolParam(req, res);
    if (!tool) return;
    const doc = await ToolDocument.findOneAndDelete({ _id: req.params.id, tool, ...recordScope(req) });
    if (!doc) {
      res.status(404).json({ error: "Documento não encontrado." });
      return;
    }
    if (tool === "proposal") await removeProposalShare(doc._id);
    if (tool === "script") await removeScriptShare(doc._id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /tools/script/documents/:id/people { people: [{ userId, level }] } — quem da empresa vê ou edita
 * o roteiro. Só quem criou (ou quem vê todos os roteiros) define.
 */
export async function shareScriptWithPeople(req: Request, res: Response, next: NextFunction) {
  try {
    if (!hasModule(req.user!, TOOL_MODULES.script)) {
      res.status(403).json({ error: "Seu usuário não tem acesso a esta ferramenta." });
      return;
    }
    useModuleScope(req, TOOL_MODULES.script);
    const found = await findScript(req, String(req.params.id));
    if (!found || found.right !== "owner") {
      res.status(found ? 403 : 404).json({ error: found ? "Só quem criou o roteiro define quem tem acesso." : "Documento não encontrado." });
      return;
    }
    const wanted = sanitizeSharedWith(req.body?.people, found.doc.ownerId);
    const orgId = currentOrgId();
    const valid = await User.find({ _id: { $in: wanted.map((item) => item.userId) }, isActive: { $ne: false }, ...(orgId ? await orgPeopleFilter(orgId) : {}) })
      .select("_id")
      .lean();
    const ids = new Set(valid.map((user) => String(user._id)));
    const people = wanted.filter((item) => ids.has(item.userId));
    const before = new Set((found.doc.sharedWith || []).map((item) => String(item.userId)));
    // Sem mexer na data de alteração: compartilhar não é editar o roteiro.
    await ToolDocument.updateOne({ _id: found.doc._id }, { $set: { sharedWith: people } }, { timestamps: false });
    const added = people.map((item) => item.userId).filter((id) => !before.has(id) && id !== String(req.user!._id));
    if (added.length) {
      await notify(added, {
        type: "script_shared",
        title: `Roteiro compartilhado com você: ${found.doc.title}`,
        body: `Por ${req.user!.name}.`,
        link: `/roteiros?id=${found.doc._id}`,
      });
    }
    res.json({ data: { sharedWith: people } });
  } catch (error) {
    next(error);
  }
}

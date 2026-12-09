import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Project from "../models/Project";
import ProjectCardTemplate from "../models/ProjectCardTemplate";
import Task from "../models/Task";
import User from "../models/User";
import { notify } from "../lib/notifications";
import { syncTask } from "../lib/googleCalendar";
import { projectScope } from "../lib/projectAccess";
import { currentOrgId } from "../lib/tenant";
import {
  DEMAND_IMPORT_MAX_BYTES,
  DEMAND_IMPORT_MAX_ROWS,
  googleSheetCsvUrl,
  importedTaskFields,
  normalizeDemandRows,
  parseCsv,
  readTableFile,
  sanitizeMapping,
  sanitizeTableRows,
  splitHeader,
  type ImportTemplate,
  type TableRow,
} from "../lib/demandImport";

async function findProject(req: Request) {
  if (!isValidObjectId(req.params.id)) return null;
  return Project.findOne({ _id: req.params.id, ...projectScope(req) });
}

function notFound(res: Response) {
  res.status(404).json({ error: "Projeto não encontrado." });
}

/** Baixa o CSV de uma planilha do Google compartilhada como "qualquer pessoa com o link". */
async function fetchGoogleSheet(link: string): Promise<{ rows?: TableRow[]; error?: string }> {
  const url = googleSheetCsvUrl(link);
  if (!url) return { error: "Link inválido. Cole o link de uma planilha do Google (docs.google.com/spreadsheets/...)." };
  let response: globalThis.Response;
  try {
    response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000) });
  } catch {
    return { error: "Não foi possível acessar a planilha do Google. Tente de novo em instantes." };
  }
  const type = response.headers.get("content-type") || "";
  // Planilha privada: o Google responde com a página de login (HTML) ou 401/403/404.
  if (!response.ok || type.includes("text/html")) {
    return { error: "Não conseguimos ler a planilha. Compartilhe como “Qualquer pessoa com o link” (leitor) e tente de novo." };
  }
  const length = Number(response.headers.get("content-length") || 0);
  if (length > DEMAND_IMPORT_MAX_BYTES) return { error: "Planilha muito grande (máximo 5 MB)." };
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > DEMAND_IMPORT_MAX_BYTES) return { error: "Planilha muito grande (máximo 5 MB)." };
  return { rows: parseCsv(buffer.toString("utf8").replace(/^﻿/, "")) };
}

/**
 * POST /projects/:id/import/read { fileName, content (base64) } | { sheetUrl }
 * Lê o arquivo ou a planilha do Google e devolve cabeçalho, linhas e colunas reconhecidas.
 */
export async function readDemandSheet(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const body = (req.body || {}) as Record<string, unknown>;
    let rows: TableRow[] = [];
    if (typeof body.sheetUrl === "string" && body.sheetUrl.trim()) {
      const result = await fetchGoogleSheet(body.sheetUrl);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      rows = result.rows || [];
    } else if (typeof body.content === "string" && body.content) {
      const buffer = Buffer.from(body.content, "base64");
      if (buffer.length > DEMAND_IMPORT_MAX_BYTES) {
        res.status(400).json({ error: "Arquivo muito grande (máximo 5 MB)." });
        return;
      }
      try {
        rows = readTableFile(typeof body.fileName === "string" ? body.fileName : "", buffer);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "Não foi possível ler o arquivo." });
        return;
      }
    } else {
      res.status(400).json({ error: "Envie um arquivo .csv/.xlsx ou o link da planilha do Google." });
      return;
    }
    const { headers, body: data, mapping } = splitHeader(rows);
    if (!headers.length || !data.length) {
      res.status(400).json({ error: "Não encontramos linhas nessa planilha. Confira se a primeira linha tem os nomes das colunas." });
      return;
    }
    if (data.length > DEMAND_IMPORT_MAX_ROWS) {
      res.status(400).json({ error: `A planilha tem ${data.length} linhas; importe no máximo ${DEMAND_IMPORT_MAX_ROWS} por vez.` });
      return;
    }
    res.json({ data: { headers, rows: data, mapping, maxRows: DEMAND_IMPORT_MAX_ROWS } });
  } catch (error) {
    next(error);
  }
}

/**
 * Modelos que a importação pode aplicar: demandas salvas como modelo ("Usar modelo", em projetos
 * que o usuário vê) e as demandas dos modelos de cartão (etapas/checklist e descrição).
 */
async function importTemplates(req: Request): Promise<ImportTemplate[]> {
  const projects = await Project.find(projectScope(req)).select("_id name").limit(2000).lean();
  const projectNames = new Map(projects.map((project) => [String(project._id), project.name]));
  const [tasks, cards] = await Promise.all([
    Task.find({ isTemplate: true, projectId: { $in: projects.map((project) => project._id) } })
      .select("title projectId notes type deliveryType format materialsUrl referenceUrl customFields attachments useStandardCard steps.text")
      .sort({ title: 1 })
      .limit(300)
      .lean(),
    ProjectCardTemplate.find().select("name phases deliveryType format").sort({ name: 1 }).limit(100).lean(),
  ]);
  const fromTasks: ImportTemplate[] = tasks.map((task) => {
    const projectName = projectNames.get(String(task.projectId)) || "";
    return {
      id: `task:${task._id}`,
      name: projectName ? `${task.title} · ${projectName}` : task.title,
      keys: [task.title],
      source: "demand",
      notes: task.notes || "",
      type: task.type || "",
      deliveryType: task.deliveryType || "",
      format: task.format || "",
      materialsUrl: task.materialsUrl || "",
      referenceUrl: task.referenceUrl || "",
      customFields: (task.customFields || []).map((field) => ({ label: field.label, value: field.value })),
      attachments: (task.attachments || []).map((file) => ({ name: file.name, url: file.url })),
      useStandardCard: task.useStandardCard !== false,
      steps: (task.steps || []).map((step) => step.text).filter(Boolean),
    };
  });
  const fromCards: ImportTemplate[] = cards.flatMap((card) =>
    (card.phases || []).flatMap((phase, phaseIndex) =>
      (phase.demands || []).map((demand, demandIndex) => ({
        id: `card:${card._id}:${phaseIndex}:${demandIndex}`,
        name: `${demand.title} · ${card.name}`,
        keys: [demand.title],
        source: "card" as const,
        notes: demand.notes || "",
        type: demand.type || "",
        deliveryType: card.deliveryType || "",
        format: card.format || "",
        materialsUrl: "",
        referenceUrl: "",
        customFields: [],
        attachments: [],
        useStandardCard: true,
        steps: (demand.steps || []).filter(Boolean),
      })),
    ),
  );
  return [...fromTasks, ...fromCards];
}

/** GET /projects/:id/import/templates — modelos para o seletor "Modelo" da importação. */
export async function listImportTemplates(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const templates = await importTemplates(req);
    res.json({
      data: templates.map((template) => ({
        id: template.id,
        name: template.name,
        source: template.source,
        stepsCount: template.steps.length,
        steps: template.steps.slice(0, 20),
        type: template.type,
        deliveryType: template.deliveryType,
        format: template.format,
        customFields: template.customFields.map((field) => field.label),
      })),
    });
  } catch (error) {
    next(error);
  }
}

/** Pessoas da empresa que podem ser responsáveis (ativas). */
async function orgPeople() {
  const orgId = currentOrgId();
  const users = await User.find({
    isActive: { $ne: false },
    // Mesma regra da equipe do projeto: membros da empresa (e o super admin).
    ...(orgId ? { $or: [{ "memberships.orgId": new Types.ObjectId(orgId) }, { isSuperAdmin: true }] } : {}),
  })
    .select("name email")
    .limit(1000)
    .lean();
  return users.map((user) => ({ _id: String(user._id), name: user.name || "", email: user.email || "" }));
}

/**
 * POST /projects/:id/import { rows: [{ line, cells }], mapping, dryRun? }
 * Valida cada linha (prévia com `dryRun`) e cria as demandas das linhas sem erro.
 */
export async function importDemands(req: Request, res: Response, next: NextFunction) {
  try {
    const project = await findProject(req);
    if (!project) return notFound(res);
    const body = (req.body || {}) as Record<string, unknown>;
    const rows = sanitizeTableRows(body.rows);
    if (!rows.length) {
      res.status(400).json({ error: "Nenhuma linha para importar." });
      return;
    }
    if (rows.length > DEMAND_IMPORT_MAX_ROWS) {
      res.status(400).json({ error: `Importe no máximo ${DEMAND_IMPORT_MAX_ROWS} linhas por vez.` });
      return;
    }
    const columns = Math.max(...rows.map((row) => row.cells.length));
    const mapping = sanitizeMapping(body.mapping, columns);
    if (mapping.title < 0) {
      res.status(400).json({ error: "Escolha a coluna do título da demanda." });
      return;
    }
    const people = await orgPeople();
    const phases = project.phases.map((phase) => ({ _id: String(phase._id), name: phase.name }));
    const existingTitles = (await Task.find({ projectId: project._id }).select("title").lean()).map((task) => task.title || "");
    // Modelo (padrão para todas as linhas) e linhas marcadas na prévia.
    const templates = mapping.template >= 0 || typeof body.templateId === "string" ? await importTemplates(req) : [];
    const defaultTemplateId = typeof body.templateId === "string" ? body.templateId : "";
    if (defaultTemplateId && !templates.some((template) => template.id === defaultTemplateId)) {
      res.status(400).json({ error: "Modelo de demanda não encontrado." });
      return;
    }
    const selected = Array.isArray(body.selectedLines)
      ? new Set(body.selectedLines.map((line) => Math.round(Number(line))).filter((line) => Number.isInteger(line) && line > 0))
      : null;
    const normalized = normalizeDemandRows(rows, mapping, people, phases, existingTitles, { templates, defaultTemplateId, selected });
    const ok = normalized.filter((row) => !row.errors.length);
    const valid = ok.filter((row) => row.selected);
    const summary = { valid: valid.length, invalid: normalized.length - ok.length, selectable: ok.length };
    if (body.dryRun === true) {
      res.json({ data: { rows: normalized, ...summary, created: 0 } });
      return;
    }
    if (!valid.length) {
      res.status(400).json({ error: ok.length ? "Marque ao menos uma demanda para importar." : "Nenhuma linha válida para importar.", data: { rows: normalized } });
      return;
    }
    const byId = new Map(templates.map((template) => [template.id, template]));
    const defaults = { deliveryType: project.deliveryType || "", format: project.format || "" };
    const created = await Task.insertMany(
      valid.map((row) => ({
        // Modelo + valores da linha (links da planilha viram "Campos adicionados" da demanda).
        ...importedTaskFields(row, byId.get(row.templateId) || null, defaults),
        ownerId: row.ownerId ? new Types.ObjectId(row.ownerId) : req.user!._id,
        assigneeIds: row.assigneeIds.map((id) => new Types.ObjectId(id)),
        phaseId: row.phaseId ? new Types.ObjectId(row.phaseId) : undefined,
        projectId: project._id,
        leadId: project.leadId,
      })),
    );
    // Um aviso por pessoa (não um por demanda).
    const counts = new Map<string, number>();
    for (const task of created) {
      const owner = String(task.ownerId);
      if (owner !== String(req.user!._id)) counts.set(owner, (counts.get(owner) || 0) + 1);
    }
    for (const [owner, count] of counts) {
      await notify([owner], {
        type: "project_task",
        title: count === 1 ? "Nova demanda importada" : `${count} novas demandas importadas`,
        body: `Projeto "${project.name}" · por ${req.user!.name}.`,
        link: `/projetos/${project._id}`,
      });
    }
    res.status(201).json({ data: { rows: normalized, ...summary, created: created.length } });
    // Google Agenda depois da resposta (só sincroniza quem tem a agenda conectada).
    void (async () => {
      for (const task of created) if (task.dueDate) await syncTask(task as unknown as Parameters<typeof syncTask>[0]);
    })();
  } catch (error) {
    next(error);
  }
}

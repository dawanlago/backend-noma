import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, Types } from "mongoose";
import Project from "../models/Project";
import Task from "../models/Task";
import User from "../models/User";
import { notify } from "../lib/notifications";
import { syncTask } from "../lib/googleCalendar";
import { projectScope } from "../lib/projectAccess";
import { currentOrgId } from "../lib/tenant";
import {
  DEMAND_IMPORT_LINK_LABELS,
  DEMAND_IMPORT_MAX_BYTES,
  DEMAND_IMPORT_MAX_ROWS,
  googleSheetCsvUrl,
  normalizeDemandRows,
  parseCsv,
  readTableFile,
  sanitizeMapping,
  sanitizeTableRows,
  splitHeader,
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
    const normalized = normalizeDemandRows(rows, mapping, people, phases, existingTitles);
    const valid = normalized.filter((row) => !row.errors.length);
    if (body.dryRun === true) {
      res.json({ data: { rows: normalized, valid: valid.length, invalid: normalized.length - valid.length, created: 0 } });
      return;
    }
    if (!valid.length) {
      res.status(400).json({ error: "Nenhuma linha válida para importar.", data: { rows: normalized } });
      return;
    }
    const created = await Task.insertMany(
      valid.map((row) => ({
        title: row.title,
        notes: row.notes,
        dueDate: row.dueDate,
        ownerId: row.ownerId ? new Types.ObjectId(row.ownerId) : req.user!._id,
        assigneeIds: row.assigneeIds.map((id) => new Types.ObjectId(id)),
        phaseId: row.phaseId ? new Types.ObjectId(row.phaseId) : undefined,
        steps: row.steps.map((text) => ({ text, done: false })),
        // Links da planilha viram "Campos adicionados" da demanda (página da demanda e prévia do projeto).
        customFields: (["briefingUrl", "videosUrl"] as const)
          .filter((field) => row[field])
          .map((field) => ({ label: DEMAND_IMPORT_LINK_LABELS[field], value: row[field] })),
        projectId: project._id,
        leadId: project.leadId,
        deliveryType: project.deliveryType || "",
        format: project.format || "",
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
    res.status(201).json({ data: { rows: normalized, valid: valid.length, invalid: normalized.length - valid.length, created: created.length } });
    // Google Agenda depois da resposta (só sincroniza quem tem a agenda conectada).
    void (async () => {
      for (const task of created) if (task.dueDate) await syncTask(task as unknown as Parameters<typeof syncTask>[0]);
    })();
  } catch (error) {
    next(error);
  }
}

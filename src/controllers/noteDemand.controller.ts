import Anthropic from "@anthropic-ai/sdk";
import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import { aiClient } from "../lib/ai";
import { extractDemandsLocal } from "../lib/demandRules";
import { syncTask } from "../lib/googleCalendar";
import {
  DemandsFailedError,
  DemandsUnavailableError,
  extractDemands,
  isRealDate,
  matchUser,
  MAX_NOTE_CHARS,
  noteToPlainText,
  taskNotes,
  type DemandPriority,
} from "../lib/noteDemands";
import { notify } from "../lib/notifications";
import { getSettings } from "../lib/seedDefaults";
import Note, { type INoteDemand } from "../models/Note";
import Task from "../models/Task";
import User from "../models/User";
import { visibleTo, withNames } from "./note.controller";
import { orgPeopleFilter } from "../lib/orgPeople";

/*
 * Demandas da ata: POST /notes/:id/demands/extract separa o que é tarefa na anotação (por padrão
 * com a leitura local, sem IA e sem custo; com o Claude só quando pedido) e guarda a lista na própria anotação; cada demanda pode virar uma atividade (Task).
 * Quem enxerga a anotação pode extrair e cadastrar (a atividade nasce no nome de quem cadastra
 * ou do responsável escolhido).
 */

const normalizeTitle = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\W+/g, " ").trim();

/** Usuários ativos da empresa atual (para sugerir e validar o responsável). */
async function orgUsers(req: Request) {
  const orgId = req.access!.org._id;
  return User.find({ isActive: true, ...(await orgPeopleFilter(orgId)) })
    .select("name isSuperAdmin memberships.orgId")
    .lean();
}

const inOrg = (req: Request) => (user: { isSuperAdmin?: boolean; memberships?: { orgId: unknown }[] }) =>
  (user.memberships || []).some((item) => String(item.orgId) === String(req.access!.org._id));

async function noteData(id: unknown) {
  const note = await Note.findById(id).lean();
  if (!note) return null;
  const [data] = await withNames([note]);
  return data;
}

function aiError(res: Response, error: unknown) {
  if (error instanceof DemandsUnavailableError) {
    res.status(503).json({ error: error.message });
    return true;
  }
  if (error instanceof DemandsFailedError) {
    res.status(422).json({ error: error.message });
    return true;
  }
  if (error instanceof Anthropic.AuthenticationError) {
    res.status(503).json({ error: "A chave da Anthropic configurada em Integrações é inválida." });
    return true;
  }
  if (error instanceof Anthropic.RateLimitError) {
    res.status(429).json({ error: "O Claude está com muitos pedidos agora. Tente de novo em instantes." });
    return true;
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    res.status(504).json({ error: "O Claude demorou demais para responder. Tente de novo." });
    return true;
  }
  if (error instanceof Anthropic.APIError) {
    console.error(`[demandas] erro ${error.status}: ${error.message}`);
    res.status(502).json({ error: "O Claude não respondeu agora. Tente de novo." });
    return true;
  }
  return false;
}

/** GET /notes/demands/ai-available — se dá para refinar as demandas com o Claude (chave configurada). */
export async function noteDemandsAiAvailable(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ data: { available: Boolean(await aiClient()) } });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /notes/:id/demands/extract { mode?: "local" | "ai" } — lê a anotação e substitui as demandas
 * ainda não cadastradas pela nova lista (as já cadastradas continuam, sem repetir).
 * "local" (padrão): regras de texto, na hora e sem custo. "ai": Claude (gasta créditos da Anthropic).
 */
export async function extractNoteDemands(req: Request, res: Response, next: NextFunction) {
  try {
    const note = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) }).lean();
    if (!note) {
      res.status(404).json({ error: "Anotação não encontrada." });
      return;
    }
    const text = noteToPlainText(note.content);
    if (text.length < 10) {
      res.status(400).json({ error: "A anotação está vazia. Escreva ou cole a ata antes de extrair as demandas." });
      return;
    }
    if (text.length > MAX_NOTE_CHARS) {
      res.status(413).json({ error: "A anotação é longa demais para analisar de uma vez. Divida em mais de uma anotação." });
      return;
    }
    const [users, settings] = await Promise.all([orgUsers(req), getSettings()]);
    const team = users.filter(inOrg(req));
    const mode = (req.body as { mode?: unknown } | undefined)?.mode === "ai" ? "ai" : "local";
    const people = team.map((user) => user.name);
    const found =
      mode === "ai"
        ? await extractDemands({ title: note.title, content: note.content, companyName: settings?.companyName || "", people })
        : extractDemandsLocal({ content: note.content, people });

    const registered = (note.demands || []).filter((demand) => demand.taskId);
    const seen = new Set(registered.map((demand) => normalizeTitle(demand.title)));
    const fresh = found
      .filter((demand) => {
        const key = normalizeTitle(demand.title);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((demand) => ({ ...demand, ownerId: demand.responsible ? matchUser(demand.responsible, team)?._id : undefined }));

    // Sem mexer no updatedAt: extrair demandas não é editar a anotação.
    await Note.updateOne(
      { _id: note._id },
      { $set: { demands: [...registered, ...fresh], demandsExtractedAt: new Date(), demandsRev: note.rev || 0, demandsMode: mode } },
      { timestamps: false },
    );
    res.json({ data: await noteData(note._id), meta: { found: found.length, added: fresh.length, mode } });
  } catch (error) {
    if (aiError(res, error)) return;
    next(error);
  }
}

/**
 * POST /notes/:id/demands/:demandId/register { title, context, responsible, ownerId, dueDate, priority }
 * — cria a atividade (com os ajustes feitos na tela) e marca a demanda como cadastrada.
 */
export async function registerNoteDemand(req: Request, res: Response, next: NextFunction) {
  try {
    const note = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) }).lean();
    const demand = note?.demands?.find((item) => String(item._id) === req.params.demandId);
    if (!note || !demand) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    if (demand.taskId) {
      res.status(409).json({ error: "Esta demanda já foi cadastrada.", data: await noteData(note._id) });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const title = (typeof body.title === "string" ? body.title : demand.title).trim().slice(0, 200);
    if (!title) {
      res.status(400).json({ error: "Informe o título da demanda." });
      return;
    }
    const dueDate = typeof body.dueDate === "string" ? body.dueDate.slice(0, 10) : demand.dueDate;
    if (dueDate && !isRealDate(dueDate)) {
      res.status(400).json({ error: "Prazo inválido." });
      return;
    }
    const context = typeof body.context === "string" ? body.context.trim().slice(0, 1000) : demand.context;
    const responsible = typeof body.responsible === "string" ? body.responsible.trim().slice(0, 120) : demand.responsible;
    const priority: DemandPriority = ["baixa", "media", "alta"].includes(String(body.priority)) ? (body.priority as DemandPriority) : demand.priority;

    // Responsável: o escolhido na tela, senão o sugerido, senão o nome citado; sem match, quem cadastra.
    const users = await orgUsers(req);
    const valid = (id: unknown) => (id && isValidObjectId(id) ? users.find((user) => String(user._id) === String(id)) : undefined);
    const owner =
      valid(body.ownerId) || (body.ownerId === undefined ? valid(demand.ownerId) || (responsible ? matchUser(responsible, users.filter(inOrg(req))) : undefined) : undefined);
    const ownerId = owner?._id || req.user!._id;

    const task = new Task({
      ownerId,
      title,
      dueDate,
      notes: taskNotes({ context, responsible, priority, noteTitle: note.title, noteId: String(note._id) }),
    });
    await task.save();

    const changes: Partial<Record<keyof INoteDemand, unknown>> = { title, context, responsible, dueDate, priority, ownerId, taskId: task._id, registeredAt: new Date() };
    const set = Object.fromEntries(Object.entries(changes).map(([key, value]) => [`demands.$.${key}`, value]));
    // Só marca se ninguém cadastrou a mesma demanda nesse meio tempo.
    const marked = await Note.updateOne(
      { _id: note._id, demands: { $elemMatch: { _id: demand._id, taskId: { $exists: false } } } },
      { $set: set },
      { timestamps: false },
    );
    if (!marked.modifiedCount) {
      await Task.deleteOne({ _id: task._id });
      res.status(409).json({ error: "Esta demanda já foi cadastrada.", data: await noteData(note._id) });
      return;
    }
    await syncTask(task);
    if (String(ownerId) !== String(req.user!._id)) {
      await notify([ownerId], {
        type: "task_assigned",
        title: `${req.user!.name} cadastrou uma atividade para você`,
        body: `"${title}"${dueDate ? ` · prazo ${dueDate.split("-").reverse().join("/")}` : ""} · da anotação "${note.title || "Sem título"}"`,
        link: "/atividades",
      });
    }
    res.status(201).json({ data: { note: await noteData(note._id), task: { ...task.toJSON(), ownerName: owner?.name || req.user!.name } } });
  } catch (error) {
    next(error);
  }
}

/** DELETE /notes/:id/demands/:demandId — tira da lista algo que não é demanda (não apaga atividade já criada). */
export async function dismissNoteDemand(req: Request, res: Response, next: NextFunction) {
  try {
    const note = await Note.findOne({ _id: req.params.id, ...(await visibleTo(req)) }).select("_id").lean();
    if (!note || !isValidObjectId(req.params.demandId)) {
      res.status(404).json({ error: "Demanda não encontrada." });
      return;
    }
    await Note.updateOne({ _id: note._id }, { $pull: { demands: { _id: req.params.demandId } } }, { timestamps: false });
    res.json({ data: await noteData(note._id) });
  } catch (error) {
    next(error);
  }
}

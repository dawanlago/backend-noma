import type { NextFunction, Request, Response } from "express";
import FinanceEntry from "../models/FinanceEntry";
import StrategicPlan from "../models/StrategicPlan";
import { entryTotal } from "../lib/lateCharge";
import { computePlan, computeProjection, emptyInputs, type PlanInputs } from "../lib/planning/calc";
import { suggestFromFinance } from "../lib/planning/finance";
import { copyForNextYear, sanitizeInputs } from "../lib/planning/sanitize";

/*
 * Planejamento Estratégico (módulo "planejamento"). Um plano por empresa e ano.
 * O servidor guarda só as entradas e devolve sempre os resultados recalculados (lib/planning/calc.ts).
 */

function yearParam(value: unknown): number | null {
  const year = Number(value);
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}

function refParam(value: unknown): number | undefined {
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : undefined;
}

function payload(plan: { year: number; inputs: unknown; updatedAt: Date }, ref?: number) {
  const inputs = sanitizeInputs(plan.inputs);
  return { year: plan.year, inputs, results: computePlan(inputs, ref), updatedAt: plan.updatedAt };
}

export async function listPlans(_req: Request, res: Response, next: NextFunction) {
  try {
    const plans = await StrategicPlan.find({}, { year: 1, updatedAt: 1, "inputs.setupDone": 1 }).sort({ year: -1 }).lean();
    res.json({ data: plans.map((plan) => ({ year: plan.year, updatedAt: plan.updatedAt, setupDone: !!plan.inputs?.setupDone })) });
  } catch (error) {
    next(error);
  }
}

export async function getPlan(req: Request, res: Response, next: NextFunction) {
  try {
    const year = yearParam(req.params.year);
    if (!year) return void res.status(400).json({ error: "Ano inválido." });
    const plan = await StrategicPlan.findOne({ year }).lean();
    if (!plan) return void res.status(404).json({ error: "Ainda não há planejamento para este ano.", exists: false });
    res.json({ data: payload(plan, refParam(req.query.mes)) });
  } catch (error) {
    next(error);
  }
}

/** Cria o plano do ano: em branco (passo a passo) ou copiando o ano anterior. */
export async function createPlan(req: Request, res: Response, next: NextFunction) {
  try {
    const year = yearParam(req.params.year);
    if (!year) return void res.status(400).json({ error: "Ano inválido." });
    if (await StrategicPlan.exists({ year })) return void res.status(409).json({ error: `Já existe um planejamento para ${year}.` });
    let inputs: PlanInputs = emptyInputs();
    if (req.body?.from === "previous") {
      const previous = await StrategicPlan.findOne({ year: { $lt: year } }).sort({ year: -1 }).lean();
      if (!previous) return void res.status(404).json({ error: "Não há planejamento de um ano anterior para copiar." });
      const prevInputs = sanitizeInputs(previous.inputs);
      // Caixa inicial = caixa realizado de dezembro, se lançado; senão, o caixa final projetado.
      const decemberCash = prevInputs.actuals[11]?.cash;
      const finalCash = typeof decemberCash === "number" ? decemberCash : (computeProjection(prevInputs).year.cash as number);
      inputs = copyForNextYear(prevInputs, Math.round(finalCash * 100) / 100);
    }
    const plan = await StrategicPlan.create({ year, inputs, updatedBy: req.user!._id });
    res.status(201).json({ data: payload(plan.toObject()) });
  } catch (error) {
    next(error);
  }
}

/** Salvamento automático: recebe todas as entradas, normaliza, grava e devolve os resultados recalculados. */
export async function savePlan(req: Request, res: Response, next: NextFunction) {
  try {
    const year = yearParam(req.params.year);
    if (!year) return void res.status(400).json({ error: "Ano inválido." });
    const inputs = sanitizeInputs(req.body?.inputs);
    const plan = await StrategicPlan.findOneAndUpdate(
      { year },
      { $set: { inputs, updatedBy: req.user!._id } },
      { returnDocument: "after" },
    ).lean();
    if (!plan) return void res.status(404).json({ error: "Ainda não há planejamento para este ano.", exists: false });
    res.json({ data: payload(plan, refParam(req.query.mes)) });
  } catch (error) {
    next(error);
  }
}

export async function deletePlan(req: Request, res: Response, next: NextFunction) {
  try {
    const year = yearParam(req.params.year);
    if (!year) return void res.status(400).json({ error: "Ano inválido." });
    await StrategicPlan.deleteOne({ year });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

/** Sugestão do Realizado de um mês a partir do Financeiro (exige ver todo o Financeiro da empresa). */
export async function financeSuggestion(req: Request, res: Response, next: NextFunction) {
  try {
    const year = yearParam(req.params.year);
    const month = refParam(req.params.month);
    if (!year || !month) return void res.status(400).json({ error: "Mês inválido." });
    if (req.access?.levels.financeiro !== "all") {
      return void res.status(403).json({ error: "Para puxar do Financeiro é preciso ter acesso a todo o Financeiro." });
    }
    const prefix = `${year}-${String(month).padStart(2, "0")}-`;
    const entries = await FinanceEntry.find({ date: { $regex: `^${prefix}` } }).lean();
    const suggestion = suggestFromFinance(
      entries.map((entry) => ({ type: entry.type, status: entry.status, category: entry.category, total: entryTotal(entry) })),
    );
    res.json({ data: suggestion });
  } catch (error) {
    next(error);
  }
}

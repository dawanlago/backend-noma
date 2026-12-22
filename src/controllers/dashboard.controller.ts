import type { NextFunction, Request, Response } from "express";
import FinanceEntry from "../models/FinanceEntry";
import Contact from "../models/Contact";
import Lead from "../models/Lead";
import { upcomingBirthdays } from "../lib/birthdays";
import Task from "../models/Task";
import ToolDocument from "../models/ToolDocument";
import { hasModule } from "../lib/permissions";
import { ownerScope, ownerScopeFor } from "../lib/ownership";
import { entryTotal, todayBR } from "../lib/lateCharge";
import { salesSeries } from "../lib/salesSeries";

/** "AAAA-MM" de `count` meses até o mês informado (o último é o próprio mês). */
export function lastMonths(month: string, count: number) {
  const [year, monthIndex] = month.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, monthIndex - 1 - (count - 1 - index), 1));
    return date.toISOString().slice(0, 7);
  });
}

const SERIES_MONTHS = 6;

export async function getDashboard(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = ownerScope(req);
    // Dia e mês no horário de Brasília (à noite o UTC já virou o dia).
    const today = todayBR();
    const month = today.slice(0, 7);
    const canSeeFinance = hasModule(req.user!, "financeiro");
    const months = lastMonths(month, SERIES_MONTHS);
    const [leads, entries, documents, tasks, people] = await Promise.all([
      // Cada bloco respeita o alcance do usuário no seu módulo.
      Lead.find(ownerScopeFor(req, "crm")).select("status value nextActionDate wonAt lostAt").lean(),
      canSeeFinance
        ? FinanceEntry.find({ ...ownerScopeFor(req, "financeiro"), date: { $gte: `${months[0]}-01`, $lte: `${month}-31` } })
            .select("type status value lateCharge date")
            .lean()
        : Promise.resolve([]),
      ToolDocument.aggregate<{ _id: string; count: number }>([
        { $match: { ...scope, isTemplate: { $ne: true } } },
        { $group: { _id: "$tool", count: { $sum: 1 } } },
      ]),
      // A prévia do checklist mostra só as atividades de quem está logado.
      Task.find({ ownerId: req.user!._id, done: false }).lean(),
      Contact.find({ birthDate: { $regex: /^\d{4}-\d{2}-\d{2}$/ } }).select("name birthDate phone photo").lean(),
    ]);

    type Entry = (typeof entries)[number];
    const sumIn = (of: string, filter: (entry: Entry) => boolean) =>
      entries.filter((entry) => entry.date.startsWith(`${of}-`) && filter(entry)).reduce((total, entry) => total + entryTotal(entry), 0);
    const sum = (filter: (entry: Entry) => boolean) => sumIn(month, filter);
    const isReceived = (e: Entry) => e.type === "income" && e.status === "received";
    const isPaid = (e: Entry) => e.type === "expense" && e.status === "paid";
    const received = sum(isReceived);
    const expenses = sum(isPaid);
    const inMonth = (date?: Date) => Boolean(date && date.toISOString().slice(0, 7) === month);
    const openLeads = leads.filter((l) => l.status === "open");
    const wonMonth = leads.filter((l) => l.status === "won" && inMonth(l.wonAt));
    const lostMonth = leads.filter((l) => l.status === "lost" && inMonth(l.lostAt));
    const closedMonth = wonMonth.length + lostMonth.length;
    const pendingTasks = tasks.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));

    res.json({
      data: {
        leadsCount: leads.length,
        openPipeline: leads.filter((l) => l.status === "open").reduce((t, l) => t + l.value, 0),
        wonValue: leads.filter((l) => l.status === "won").reduce((t, l) => t + l.value, 0),
        leadsDueToday: leads.filter(
          (l) => l.status === "open" && l.nextActionDate && l.nextActionDate.toISOString().slice(0, 10) <= today,
        ).length,
        month,
        crm: {
          openCount: openLeads.length,
          openValue: openLeads.reduce((t, l) => t + l.value, 0),
          wonMonthCount: wonMonth.length,
          wonMonthValue: wonMonth.reduce((t, l) => t + l.value, 0),
          lostMonthCount: lostMonth.length,
          // Ganhas sobre as fechadas no mês (ganhas + perdidas); null sem nenhuma fechada.
          conversion: closedMonth ? Math.round((wonMonth.length / closedMonth) * 100) : null,
          overdueActions: openLeads.filter((l) => l.nextActionDate && l.nextActionDate.toISOString().slice(0, 10) < today).length,
        },
        // Valor ganho por dia da semana, semana do mês e mês do ano (gráfico "Resultado de vendas").
        salesSeries: salesSeries(
          leads.filter((l) => l.status === "won"),
          today,
        ),
        finance: canSeeFinance
          ? {
              monthReceived: received,
              monthExpenses: expenses,
              monthResult: received - expenses,
              monthPending: sum((e) => e.type === "income" && e.status === "pending"),
              // Últimos meses (o atual por último) para comparar e desenhar o gráfico.
              series: months.map((of) => {
                const monthReceived = sumIn(of, isReceived);
                const monthExpenses = sumIn(of, isPaid);
                return { month: of, received: monthReceived, expenses: monthExpenses, result: monthReceived - monthExpenses };
              }),
            }
          : null,
        documents: Object.fromEntries(documents.map((d) => [d._id, d.count])),
        // Aniversariantes da base nos próximos 15 dias (hoje primeiro).
        birthdays: upcomingBirthdays(
          people.map((person) => ({ ...person, name: person.name, birthDate: person.birthDate })),
          today,
          15,
        ).slice(0, 8),
        tasks: {
          pending: pendingTasks.length,
          overdue: pendingTasks.filter((task) => task.dueDate && task.dueDate < today).length,
          today: pendingTasks.filter((task) => task.dueDate === today).length,
          preview: pendingTasks.slice(0, 6),
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId, type Types } from "mongoose";
import Company from "../models/Company";
import Contact from "../models/Contact";
import Form from "../models/Form";
import FormInvite from "../models/FormInvite";
import FormResponse from "../models/FormResponse";
import Lead from "../models/Lead";
import ToolDocument from "../models/ToolDocument";
import { answersView } from "../lib/formAnswers";
import type { Answers } from "../lib/forms";
import { recordScope } from "../lib/ownership";

/**
 * Respostas de formulário já enviadas, com as perguntas do formulário (rótulo e tipo) para a
 * tela mostrar pergunta e resposta organizadas — na negociação e no perfil do contato.
 */

async function responsesView(filter: Record<string, unknown>, leadNames: Map<string, string>) {
  const responses = await FormResponse.find({ ...filter, status: { $ne: "partial" } })
    .select("-events")
    .sort({ completedAt: -1, createdAt: -1 })
    .limit(200)
    .lean();
  if (!responses.length) return [];
  const [forms, invites] = await Promise.all([
    Form.find({ _id: { $in: [...new Set(responses.map((item) => String(item.formId)))] } }).select("name fields").lean(),
    FormInvite.find({ responseId: { $in: responses.map((item) => item._id) } }).select("responseId code").lean(),
  ]);
  return responses.map((response) => {
    const form = forms.find((item) => String(item._id) === String(response.formId));
    const invite = invites.find((item) => String(item.responseId) === String(response._id));
    const leadId = response.leadId ? String(response.leadId) : "";
    return {
      _id: String(response._id),
      formId: String(response.formId),
      formName: form?.name || "Formulário excluído",
      leadId,
      leadName: leadId ? leadNames.get(leadId) || "" : "",
      contactId: response.contactId ? String(response.contactId) : "",
      inviteCode: invite?.code || "",
      submittedAt: response.completedAt || response.createdAt,
      eventDate: response.eventDate || "",
      daysUntilEvent: response.daysUntilEvent,
      unavailable: Boolean(response.unavailable),
      answers: answersView(form?.fields || [], (response.answers || {}) as Answers),
    };
  });
}

/** GET /leads/:id/form-responses — respostas ligadas à negociação (link público ou enviado na negociação). */
export async function listLeadFormResponses(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Negociação não encontrada." });
      return;
    }
    const lead = await Lead.findOne({ _id: req.params.id, ...recordScope(req) }).select("_id name").lean();
    if (!lead) {
      res.status(404).json({ error: "Negociação não encontrada." });
      return;
    }
    const data = await responsesView({ leadId: lead._id }, new Map([[String(lead._id), lead.name]]));
    res.json({ data });
  } catch (error) {
    next(error);
  }
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Quem vê tudo no módulo (pelo nível; admin sem nível definido vê tudo). */
function seesAllIn(req: Request, module: "crm" | "briefing") {
  return (req.access?.levels[module] || (req.user!.role === "admin" ? "all" : "none")) === "all";
}

function hasModule(req: Request, module: "crm" | "briefing") {
  return (req.access?.levels[module] || (req.user!.role === "admin" ? "all" : "none")) !== "none";
}

/**
 * GET /contacts/:id/form-responses — formulários respondidos pelo contato (direto ou por uma das
 * negociações dele que o usuário pode ver) e os briefings ligados a ele (pela negociação ou pelo
 * nome do cliente, como no módulo de projetos).
 */
export async function listContactFormResponses(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(404).json({ error: "Contato não encontrado." });
      return;
    }
    const contact = await Contact.findById(req.params.id).select("name fullName companyId companyIds").lean();
    if (!contact) {
      res.status(404).json({ error: "Contato não encontrado." });
      return;
    }
    const leadScope = seesAllIn(req, "crm") ? {} : { ownerId: req.user!._id };
    const [visibleLeads, allLeadIds] = await Promise.all([
      Lead.find({ contactId: contact._id, ...leadScope }).select("_id name company").lean(),
      Lead.find({ contactId: contact._id }).distinct("_id") as Promise<Types.ObjectId[]>,
    ]);
    const visibleIds = new Set(visibleLeads.map((lead) => String(lead._id)));
    const hiddenIds = allLeadIds.filter((id) => !visibleIds.has(String(id)));
    const leadNames = new Map(visibleLeads.map((lead) => [String(lead._id), lead.name]));
    // Respostas do contato ou das negociações dele; as de negociações que o usuário não vê ficam de fora.
    const responses = await responsesView(
      {
        $or: [{ contactId: contact._id }, ...(visibleLeads.length ? [{ leadId: { $in: visibleLeads.map((lead) => lead._id) } }] : [])],
        ...(hiddenIds.length ? { leadId: { $nin: hiddenIds } } : {}),
      },
      leadNames,
    );

    let briefings: { _id: string; title: string; updatedAt: Date; clientName: string; projectName: string; leadId: string; leadName: string }[] = [];
    if (hasModule(req, "briefing")) {
      const companyIds = [...(contact.companyIds || []), ...(contact.companyId ? [contact.companyId] : [])];
      const companies = companyIds.length ? await Company.find({ _id: { $in: companyIds } }).select("name").lean() : [];
      const names = [contact.name, contact.fullName, ...companies.map((company) => company.name), ...visibleLeads.map((lead) => lead.company)]
        .map((name) => (name || "").trim())
        .filter(Boolean);
      const or: Record<string, unknown>[] = [];
      if (visibleLeads.length) or.push({ "data.leadId": { $in: visibleLeads.map((lead) => String(lead._id)) } });
      if (names.length) or.push({ "data.client.clientName": { $in: [...new Set(names)].map((name) => new RegExp(`^${escapeRegex(name)}$`, "i")) } });
      if (or.length) {
        const docs = await ToolDocument.find({ tool: "briefing", ...(seesAllIn(req, "briefing") ? {} : { ownerId: req.user!._id }), $or: or })
          .select("title updatedAt data.leadId data.client")
          .sort({ updatedAt: -1 })
          .limit(50)
          .lean();
        briefings = docs.map((doc) => {
          const data = (doc.data || {}) as { leadId?: string; client?: { clientName?: string; projectName?: string } };
          const leadId = data.leadId || "";
          return {
            _id: String(doc._id),
            title: doc.title,
            updatedAt: doc.updatedAt,
            clientName: data.client?.clientName || "",
            projectName: data.client?.projectName || "",
            leadId: leadNames.has(leadId) ? leadId : "",
            leadName: leadNames.get(leadId) || "",
          };
        });
      }
    }
    res.json({ data: { responses, briefings } });
  } catch (error) {
    next(error);
  }
}

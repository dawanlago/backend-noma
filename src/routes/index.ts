import { getFinishOptions, listCompletionSpaces } from "../controllers/finishOptions.controller";
import { Router } from "express";
import { Form, FormInvite, Label, NPSInvite, Product, ProposalLink } from "../models";
import { publicOrg } from "../middlewares/publicOrg";
import { createOrg, deleteOrg, getOrgUsage, listOrgs, updateOrg } from "../controllers/org.controller";
import { getHealth } from "../controllers/health.controller";
import { changePassword, forgotPassword, login, me, resetPassword } from "../controllers/auth.controller";
import {
  createDocument,
  deleteDocument,
  getDocument,
  listDocuments,
  updateDocument,
} from "../controllers/crud.controller";
import { getDashboard } from "../controllers/dashboard.controller";
import { getActivityFeed } from "../controllers/activity.controller";
import { createProduct, updateProduct } from "../controllers/product.controller";
import { createUser, deleteUser, getUser, listUsers, updateUser } from "../controllers/user.controller";
import { createRole, deleteRole, listRoles, updateRole } from "../controllers/role.controller";
import {
  createEntry,
  deleteEntry,
  createInstallments,
  getYearSummary,
  listCardFees,
  listEntries,
  setGoal,
  updateEntry,
  importEntries,
  listImports,
  undoImport,
} from "../controllers/finance.controller";
import {
  createToolDocument,
  deleteToolDocument,
  duplicateToolDocument,
  getToolDocument,
  listToolDocuments,
  shareScriptWithPeople,
  updateToolDocument,
} from "../controllers/tool.controller";
import { readSettings, sendTestEmail, updateSettings } from "../controllers/settings.controller";
import { createOption, deleteOption, listOptions, reorderOptions, updateOption } from "../controllers/option.controller";
import {
  createCustomField,
  deleteCustomField,
  listCustomFields,
  updateCustomField,
} from "../controllers/customField.controller";
import { createFunnel, deleteFunnel, listFunnels, reorderFunnels, updateFunnel } from "../controllers/funnel.controller";
import {
  addComment,
  createLead,
  deleteComment,
  deleteLabel,
  deleteLead,
  getLead,
  listLeads,
  setLeadStatus,
  updateComment,
  updateLead,
} from "../controllers/lead.controller";
import {
  addTaskComment,
  addTaskStep,
  createTask,
  deleteTask,
  deleteTaskComment,
  deleteTaskStep,
  reorderTaskSteps,
  requestTaskChange,
  getTask,
  listTasks,
  updateTask,
  updateTaskStep,
} from "../controllers/task.controller";
import {
  createGroup,
  createNote,
  deleteGroup,
  deleteNote,
  getNote,
  listGroups,
  listNotes,
  listRelatedNotes,
  listTodayNotes,
  moveNote,
  searchNoteLeads,
  shareNote,
  unshareNote,
  updateGroup,
  updateNote,
} from "../controllers/note.controller";
import { dismissNoteDemand, extractNoteDemands, noteDemandsAiAvailable, registerNoteDemand } from "../controllers/noteDemand.controller";
import { addMember, cancelInvite, createSpace, deleteSpace, inviteByEmail, listSpaces, removeMember, updateMember, updateSpace } from "../controllers/noteSpace.controller";
import { deleteMessage, getCompletionSpace, listMessages, postMessage, setCompletionSpace } from "../controllers/spaceMessage.controller";
import { createTemplate, deleteTemplate, listTemplates, updateTemplate } from "../controllers/checklistTemplate.controller";
import {
  createForm,
  deleteForm,
  deleteResponse,
  getForm,
  createLeadInvite,
  getInviteByCode,
  getPublicForm,
  listForms,
  listLeadInvites,
  submitInviteByCode,
  listResponses,
  submitPublicForm,
  getPublicProgress,
  saveInviteProgress,
  savePublicProgress,
  updateForm,
} from "../controllers/form.controller";
import { listContactFormResponses, listLeadFormResponses } from "../controllers/formHistory.controller";
import { deleteFile, listFiles, registerFile, updateFile } from "../controllers/file.controller";
import { signUpload } from "../controllers/upload.controller";
import { openFileUrl, taskFiles } from "../controllers/entryFiles.controller";
import {
  createContractTemplate,
  deleteContractTemplate,
  listContractTemplates,
  updateContractTemplate,
} from "../controllers/contractTemplate.controller";
import {
  createCompany,
  createContact,
  deleteCompany,
  deleteContact,
  getCompany,
  getCompanyProfile,
  findContactsByPhone,
  getContact,
  getContactProfile,
  listCompanies,
  listContacts,
  listDuplicateContacts,
  mergeContacts,
  updateCompany,
  updateContact,
} from "../controllers/base.controller";
import { createRelation, deleteRelation, listRelations } from "../controllers/relation.controller";
import {
  createInvite as createNpsInvite,
  createSurvey,
  deleteRating,
  deleteSurvey,
  getPublicInvite,
  listRatings,
  listSurveys,
  respondPublicInvite,
  updateSurvey,
} from "../controllers/nps.controller";
import {
  beaconBody,
  createProposalShare,
  disableProposalShare,
  getProposalShare,
  getPublicProposal,
  heartbeatProposalView,
  startProposalView,
  acceptPublicProposal,
} from "../controllers/proposalLink.controller";
import {
  createScriptShare,
  disableScriptShare,
  getPublicScript,
  getScriptShare,
  updateScriptShare,
} from "../controllers/scriptLink.controller";
import ScriptLink from "../models/ScriptLink";
import {
  createDistribution,
  createWithdrawal,
  deleteMovement,
  getDistribution,
  saveBuckets,
} from "../controllers/distribution.controller";
import {
  bookPublicSlot,
  cancelBooking,
  createLink as createSchedulingLink,
  deleteLink as deleteSchedulingLink,
  getPublicSchedule,
  listBookings,
  listLinks as listSchedulingLinks,
  myBusy,
  updateLink as updateSchedulingLink,
} from "../controllers/scheduling.controller";
import SchedulingLink from "../models/SchedulingLink";
import { cronTick, testWeeklyReport } from "../controllers/cron.controller";
import { getPrefs, listNotifications, markRead, updatePrefs } from "../controllers/notification.controller";
import { requireAdmin, requireAuth, requireModule } from "../middlewares/auth";
import { googleCallback, googleConnect, googleDisconnect, googleStatus, googleSyncNow, googleWebhook } from "../controllers/google.controller";
import { listIntegrations, updateIntegration } from "../controllers/integration.controller";
import {
  contaAzulCallback,
  contaAzulConnect,
  contaAzulStatus,
  disconnectContaAzul,
  listContaAzulAccounts,
  syncContaAzulNow,
  updateContaAzulOptions,
} from "../controllers/contaAzul.controller";
import { chatWithAssistant } from "../controllers/assistant.controller";
import * as timeRoutes from "./time";
import * as whatsappRoutes from "./whatsapp";
import * as assinafyRoutes from "./assinafy";
import * as automationRoutes from "./automation";
import * as mediaRoutes from "./media";
import * as projectRoutes from "./projects";
import * as myDashboardRoutes from "./myDashboard";
import * as planningRoutes from "./planning";
import * as alertRoutes from "./alerts";
import * as clientAreaRoutes from "./clientArea";
import * as baseLibraryRoutes from "./baseLibrary";
import { router as backofficeRouter } from "./backoffice";

const router = Router();

router.get("/health", getHealth);
router.post("/auth/login", login);
router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/reset-password", resetPassword);
router.get("/auth/me", requireAuth, me);
router.post("/auth/change-password", requireAuth, changePassword);

// Formulários públicos (link enviado ao cliente), sem login.
router.get("/public/forms/:publicId", publicOrg(Form as never, "publicId", "publicId"), getPublicForm);
router.post("/public/forms/:publicId/responses", publicOrg(Form as never, "publicId", "publicId"), submitPublicForm);
router.post("/public/forms/:publicId/progress", publicOrg(Form as never, "publicId", "publicId"), savePublicProgress);
router.get("/public/forms/:publicId/progress/:sessionId", publicOrg(Form as never, "publicId", "publicId"), getPublicProgress);
router.get("/public/form-invites/:code", publicOrg(FormInvite as never, "code", "code"), getInviteByCode);
router.post("/public/form-invites/:code", publicOrg(FormInvite as never, "code", "code"), submitInviteByCode);
router.post("/public/form-invites/:code/progress", publicOrg(FormInvite as never, "code", "code"), saveInviteProgress);
router.get("/public/nps/:token", publicOrg(NPSInvite as never, "token", "token"), getPublicInvite);
router.post("/public/nps/:token", publicOrg(NPSInvite as never, "token", "token"), respondPublicInvite);
// Link público da proposta e rastreio de visualização.
router.get("/public/proposals/:token", publicOrg(ProposalLink as never, "token", "token"), getPublicProposal);
router.post("/public/proposals/:token/views", publicOrg(ProposalLink as never, "token", "token"), startProposalView);
router.post("/public/proposals/:token/views/:viewId", publicOrg(ProposalLink as never, "token", "token"), beaconBody, heartbeatProposalView);
router.post("/public/proposals/:token/accept", publicOrg(ProposalLink as never, "token", "token"), acceptPublicProposal);
// Link público do roteiro (somente leitura, sempre a versão salva mais recente).
router.get("/public/scripts/:token", publicOrg(ScriptLink as never, "token", "token"), getPublicScript);

router.get("/google/callback", googleCallback);
router.get("/contaazul/callback", contaAzulCallback);
// Avisos do Google Agenda (events.watch): conferidos pelo canal + segredo.
router.post("/google/webhook", googleWebhook);

// Agendador (Vercel Cron diário + agendador externo a cada 10 min), protegido por CRON_SECRET.
router.get("/cron/tick", cronTick);
router.post("/cron/tick", cronTick);

// Agendamento externo (o lead escolhe um horário livre).
router.get("/public/schedule/:slug", publicOrg(SchedulingLink as never, "slug", "slug"), getPublicSchedule);
router.post("/public/schedule/:slug/book", publicOrg(SchedulingLink as never, "slug", "slug"), bookPublicSlot);

// Integrações: webhooks (Z-API, Assinafy) e API de automação por token, sem login.
router.use(whatsappRoutes.publicRouter);
router.use(assinafyRoutes.publicRouter);
router.use(automationRoutes.publicRouter);
// Área do cliente (link mágico por token, sem login).
router.use(clientAreaRoutes.publicRouter);

// Backoffice da Noma: sessão própria, antes do login do sistema.
router.use(backofficeRouter);

router.use(requireAuth);

router.use(whatsappRoutes.privateRouter);
router.use(assinafyRoutes.privateRouter);
router.use(automationRoutes.privateRouter);
router.use(mediaRoutes.privateRouter);
router.use(projectRoutes.privateRouter);
router.use(timeRoutes.privateRouter);
router.use(myDashboardRoutes.privateRouter);
router.use(planningRoutes.privateRouter);
router.use(alertRoutes.privateRouter);
router.use(clientAreaRoutes.privateRouter);
router.use(baseLibraryRoutes.privateRouter);

// Assistente (Claude): consulta CRM, agenda, propostas, contatos e financeiro conforme o acesso de cada um.
router.post("/assistant/chat", chatWithAssistant);

router.get("/google/status", googleStatus);
router.get("/google/connect", googleConnect);
router.delete("/google", googleDisconnect);
router.post("/google/sync", googleSyncNow);

const settingsAccess = requireModule("configuracoes");
const baseWrite = requireModule("base", "crm", "financeiro", "formularios");

router.get("/dashboard", getDashboard);
router.get("/activity/feed", getActivityFeed);

router.get("/settings", readSettings);
router.patch("/settings", settingsAccess, updateSettings);
router.post("/settings/test-email", requireAdmin, sendTestEmail);
router.get("/integrations", settingsAccess, listIntegrations);
router.put("/integrations/:provider", settingsAccess, updateIntegration);

router.get("/options", listOptions);
// Qualquer usuário cadastra uma opção pelo atalho dos formulários; editar e excluir fica nas configurações.
router.post("/options", createOption);
router.put("/options/reorder", settingsAccess, reorderOptions);
router.patch("/options/:id", settingsAccess, updateOption);
router.delete("/options/:id", settingsAccess, deleteOption);

router.get("/custom-fields", listCustomFields);
router.post("/custom-fields", settingsAccess, createCustomField);
router.patch("/custom-fields/:id", settingsAccess, updateCustomField);
router.delete("/custom-fields/:id", settingsAccess, deleteCustomField);

router.get("/orgs", listOrgs);
router.post("/orgs", createOrg);
router.patch("/orgs/:id", updateOrg);
router.get("/orgs/:id/usage", getOrgUsage);
router.delete("/orgs/:id", deleteOrg);

router.get("/users", listUsers);
router.post("/users", requireAdmin, createUser);
router.get("/users/:id", getUser);
router.patch("/users/:id", requireAdmin, updateUser);
router.delete("/users/:id", requireAdmin, deleteUser);
router.get("/roles", requireAdmin, listRoles);
router.post("/roles", requireAdmin, createRole);
router.patch("/roles/:id", requireAdmin, updateRole);
router.delete("/roles/:id", requireAdmin, deleteRole);

router.get("/companies", listCompanies);
router.post("/companies", baseWrite, createCompany);
router.get("/companies/:id", getCompany);
router.get("/companies/:id/profile", getCompanyProfile);
router.patch("/companies/:id", baseWrite, updateCompany);
router.delete("/companies/:id", requireModule("base"), deleteCompany);

router.get("/contacts", listContacts);
router.post("/contacts", baseWrite, createContact);
router.get("/contacts/by-phone", findContactsByPhone);
router.get("/contacts/duplicates", listDuplicateContacts);
router.get("/contacts/:id", getContact);
router.get("/contacts/:id/profile", getContactProfile);
router.get("/contacts/:id/form-responses", requireModule("crm", "base", "formularios", "briefing"), listContactFormResponses);
router.patch("/contacts/:id", baseWrite, updateContact);
// Mesclar exclui o contato de origem: mesma permissão de excluir.
router.post("/contacts/:id/merge", requireModule("base"), mergeContacts);
router.delete("/contacts/:id", requireModule("base"), deleteContact);

router.get("/relations", listRelations);
router.post("/relations", baseWrite, createRelation);
router.delete("/relations/:id", baseWrite, deleteRelation);

router.get("/products", listDocuments(Product));
router.post("/products", requireModule("produtos", "crm"), createProduct);
router.get("/products/:id", getDocument(Product));
router.patch("/products/:id", requireModule("produtos"), updateProduct);
router.delete("/products/:id", requireModule("produtos"), deleteDocument(Product));

router.get("/labels", listDocuments(Label));
router.post("/labels", settingsAccess, createDocument(Label));
router.get("/labels/:id", getDocument(Label));
router.patch("/labels/:id", settingsAccess, updateDocument(Label));
router.delete("/labels/:id", settingsAccess, deleteLabel);

router.get("/funnels", listFunnels);
router.post("/funnels", settingsAccess, createFunnel);
router.put("/funnels/reorder", settingsAccess, reorderFunnels);
router.patch("/funnels/:id", settingsAccess, updateFunnel);
router.delete("/funnels/:id", settingsAccess, deleteFunnel);

const crmAccess = requireModule("crm");
router.get("/leads", requireModule("crm", "financeiro", "base"), listLeads);
router.post("/leads", crmAccess, createLead);
router.get("/leads/:id", requireModule("crm", "financeiro", "base"), getLead);
router.patch("/leads/:id", crmAccess, updateLead);
router.delete("/leads/:id", crmAccess, deleteLead);
router.post("/leads/:id/status", crmAccess, setLeadStatus);
router.post("/leads/:id/comments", crmAccess, addComment);
router.get("/leads/:id/form-responses", requireModule("crm", "financeiro", "base"), listLeadFormResponses);
router.get("/leads/:id/form-invites", crmAccess, listLeadInvites);
router.post("/leads/:id/form-invites", crmAccess, createLeadInvite);
router.patch("/leads/:id/comments/:commentId", requireAdmin, updateComment);
router.delete("/leads/:id/comments/:commentId", requireAdmin, deleteComment);

const agendaAccess = requireModule("agenda", "atividades", "crm");
router.get("/scheduling/links", agendaAccess, listSchedulingLinks);
router.post("/scheduling/links", agendaAccess, createSchedulingLink);
router.patch("/scheduling/links/:id", agendaAccess, updateSchedulingLink);
router.delete("/scheduling/links/:id", agendaAccess, deleteSchedulingLink);
router.get("/scheduling/busy", myBusy);

router.get("/notifications", listNotifications);
router.post("/notifications/read", markRead);
router.get("/notifications/prefs", getPrefs);
router.patch("/notifications/prefs", updatePrefs);
router.post("/settings/weekly-report/test", settingsAccess, testWeeklyReport);
router.get("/scheduling/bookings", agendaAccess, listBookings);
router.post("/scheduling/bookings/:id/cancel", agendaAccess, cancelBooking);

router.get("/completion-spaces", listCompletionSpaces);
router.get("/finish-options", getFinishOptions);
router.get("/tasks", listTasks);
router.post("/tasks", createTask);
router.get("/tasks/:id", getTask);
router.post("/tasks/:id/comments", addTaskComment);
router.delete("/tasks/:id/comments/:commentId", deleteTaskComment);
router.post("/tasks/:id/change-request", requestTaskChange);
router.post("/tasks/:id/steps", addTaskStep);
router.patch("/tasks/:id/steps/order", reorderTaskSteps);
router.post("/tasks/:id/files", taskFiles.add);
router.patch("/tasks/:id/files/:fileId", taskFiles.rename);
router.delete("/tasks/:id/files/:fileId", taskFiles.remove);
router.patch("/tasks/:id/steps/:stepId", updateTaskStep);
router.delete("/tasks/:id/steps/:stepId", deleteTaskStep);
router.patch("/tasks/:id", updateTask);
router.delete("/tasks/:id", deleteTask);

const notesAccess = requireModule("anotacoes");
router.get("/notes", notesAccess, listNotes);
router.post("/notes", notesAccess, createNote);
router.get("/notes/today", notesAccess, listTodayNotes);
router.get("/notes/related", notesAccess, listRelatedNotes);
router.get("/notes/leads", notesAccess, searchNoteLeads);
router.patch("/notes/:id", notesAccess, updateNote);
router.delete("/notes/:id", notesAccess, deleteNote);
router.put("/notes/:id/group", notesAccess, moveNote);
router.post("/notes/:id/share", notesAccess, shareNote);
router.delete("/notes/:id/share/:userId", notesAccess, unshareNote);
router.get("/notes/demands/ai-available", notesAccess, noteDemandsAiAvailable);
router.post("/notes/:id/demands/extract", notesAccess, extractNoteDemands);
router.post("/notes/:id/demands/:demandId/register", notesAccess, registerNoteDemand);
router.delete("/notes/:id/demands/:demandId", notesAccess, dismissNoteDemand);
router.get("/notes/:id", notesAccess, getNote);
router.get("/note-spaces", notesAccess, listSpaces);
router.post("/note-spaces", notesAccess, createSpace);
router.patch("/note-spaces/:id", notesAccess, updateSpace);
router.delete("/note-spaces/:id", notesAccess, deleteSpace);
// Pessoas do espaço: papéis (Pode editar / Só leitura) e convites por e-mail.
router.post("/note-spaces/:id/members", notesAccess, addMember);
router.patch("/note-spaces/:id/members/:userId", notesAccess, updateMember);
router.delete("/note-spaces/:id/members/:userId", notesAccess, removeMember);
router.post("/note-spaces/:id/invites", notesAccess, inviteByEmail);
router.delete("/note-spaces/:id/invites/:inviteId", notesAccess, cancelInvite);
// Conversa do espaço (mensagens curtas, sem título) e espaço que recebe as conclusões de demandas do projeto.
router.get("/note-spaces/:id/messages", notesAccess, listMessages);
router.post("/note-spaces/:id/messages", notesAccess, postMessage);
router.delete("/note-spaces/:id/messages/:messageId", notesAccess, deleteMessage);
router.get("/projects/:id/completion-space", requireModule("projetos"), getCompletionSpace);
router.put("/projects/:id/completion-space", requireModule("projetos"), setCompletionSpace);
router.get("/checklist-templates", notesAccess, listTemplates);
router.post("/checklist-templates", notesAccess, createTemplate);
router.patch("/checklist-templates/:id", notesAccess, updateTemplate);
router.delete("/checklist-templates/:id", notesAccess, deleteTemplate);
router.get("/note-groups", notesAccess, listGroups);
router.post("/note-groups", notesAccess, createGroup);
router.patch("/note-groups/:id", notesAccess, updateGroup);
router.delete("/note-groups/:id", notesAccess, deleteGroup);

const formsAccess = requireModule("formularios");
// A lista também serve para escolher o formulário a enviar na negociação.
router.get("/forms", requireModule("formularios", "crm"), listForms);
router.post("/forms", formsAccess, createForm);
router.get("/forms/:id", formsAccess, getForm);
router.patch("/forms/:id", formsAccess, updateForm);
router.delete("/forms/:id", formsAccess, deleteForm);
router.get("/forms/:id/responses", formsAccess, listResponses);
router.delete("/forms/:id/responses/:responseId", formsAccess, deleteResponse);

const npsAccess = requireModule("nps");
router.get("/nps/surveys", requireModule("nps", "crm", "base"), listSurveys);
router.post("/nps/surveys", npsAccess, createSurvey);
router.patch("/nps/surveys/:id", npsAccess, updateSurvey);
router.delete("/nps/surveys/:id", npsAccess, deleteSurvey);
router.post("/nps/invites", requireModule("nps", "crm", "base"), createNpsInvite);
router.get("/nps/ratings", requireModule("nps", "crm", "base"), listRatings);
router.delete("/nps/ratings/:id", npsAccess, deleteRating);

const financeAccess = requireModule("financeiro");
router.get("/finance/entries", financeAccess, listEntries);
router.post("/finance/entries", financeAccess, createEntry);
router.post("/finance/installments", financeAccess, createInstallments);
router.get("/finance/card-fees", financeAccess, listCardFees);
router.post("/finance/import", financeAccess, importEntries);
router.get("/finance/imports", financeAccess, listImports);
router.delete("/finance/import/:batchId", financeAccess, undoImport);
router.patch("/finance/entries/:id", financeAccess, updateEntry);
router.delete("/finance/entries/:id", financeAccess, deleteEntry);
router.get("/finance/summary", financeAccess, getYearSummary);
router.put("/finance/goals/:month", financeAccess, setGoal);
router.get("/finance/distribution", financeAccess, getDistribution);
router.put("/finance/distribution/buckets", financeAccess, saveBuckets);
router.post("/finance/distributions", financeAccess, createDistribution);
router.post("/finance/bucket-movements", financeAccess, createWithdrawal);
router.delete("/finance/bucket-movements/:id", financeAccess, deleteMovement);
// Integração Conta Azul (OAuth por empresa; tokens só no servidor).
router.get("/contaazul/status", financeAccess, contaAzulStatus);
router.get("/contaazul/connect", financeAccess, contaAzulConnect);
router.put("/contaazul/options", financeAccess, updateContaAzulOptions);
router.get("/contaazul/accounts", financeAccess, listContaAzulAccounts);
router.post("/contaazul/sync", financeAccess, syncContaAzulNow);
router.delete("/contaazul", financeAccess, disconnectContaAzul);

router.get("/tools/:tool/documents", listToolDocuments);
router.post("/tools/:tool/documents", createToolDocument);
router.get("/tools/:tool/documents/:id", getToolDocument);
router.patch("/tools/:tool/documents/:id", updateToolDocument);
router.delete("/tools/:tool/documents/:id", deleteToolDocument);
router.post("/tools/:tool/documents/:id/duplicate", duplicateToolDocument);
router.get("/tools/proposal/documents/:id/share", getProposalShare);
router.post("/tools/proposal/documents/:id/share", createProposalShare);
router.delete("/tools/proposal/documents/:id/share", disableProposalShare);
router.put("/tools/script/documents/:id/people", shareScriptWithPeople);
router.get("/tools/script/documents/:id/share", getScriptShare);
router.post("/tools/script/documents/:id/share", createScriptShare);
router.patch("/tools/script/documents/:id/share", updateScriptShare);
router.delete("/tools/script/documents/:id/share", disableScriptShare);

const contractsAccess = requireModule("contratos");
router.get("/contract-templates", requireModule("contratos", "configuracoes"), listContractTemplates);
router.post("/contract-templates", settingsAccess, createContractTemplate);
router.patch("/contract-templates/:id", settingsAccess, updateContractTemplate);
router.delete("/contract-templates/:id", settingsAccess, deleteContractTemplate);

router.post("/uploads/sign", signUpload);
// Abrir arquivos do Cloudinary por link assinado (PDFs bloqueados na entrega direta).
router.get("/files/open-url", openFileUrl);
router.get("/files", contractsAccess, listFiles);
router.post("/files", contractsAccess, registerFile);
router.patch("/files/:id", contractsAccess, updateFile);
router.delete("/files/:id", contractsAccess, deleteFile);


export default router;

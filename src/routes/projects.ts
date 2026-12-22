import { Router } from "express";
import { requireModule } from "../middlewares/auth";
import {
  createFromLead,
  createProject,
  createProjectTask,
  deleteProject,
  deleteProjectTask,
  getProject,
  getProjectTemplate,
  listDemandTemplates,
  listLinkableDocuments,
  listProjects,
  saveProjectTemplate,
  unmarkDemandTemplates,
  updateProject,
  updateProjectTask,
} from "../controllers/project.controller";
import {
  boardStats,
  bulkDeleteCardTemplates,
  createCard,
  createCardTemplate,
  createTemplateFromProject,
  deleteCardTemplate,
  getBoard,
  getTemplateShape,
  listCardTemplates,
  moveProject,
  archiveCards,
  demandOverview,
  orderCards,
  saveBoard,
  updateCardTemplate,
} from "../controllers/projectBoard.controller";
import { deliveryReport } from "../controllers/deliveryReport.controller";
import { projectFiles } from "../controllers/entryFiles.controller";
import { getOverviewColumns, orderProjectTasks, saveOverviewColumns, setOverviewColumnCards } from "../controllers/projectOverview.controller";
import { importDemands, listImportTemplates, readDemandSheet } from "../controllers/projectImport.controller";
import { exportDemands } from "../controllers/projectExport.controller";
import { createTaskLabel, deleteTaskLabel, listTaskLabels, updateTaskLabel } from "../controllers/taskLabel.controller";
import { createProjectUpdate, deleteProjectUpdate, listProjectUpdates } from "../controllers/projectUpdate.controller";

/** Projetos (rotas autenticadas; o acesso segue o módulo "projetos"). */
export const privateRouter = Router();

const access = requireModule("projetos");

privateRouter.get("/projects", access, listProjects);
privateRouter.post("/projects", access, createProject);
privateRouter.get("/projects/template", access, getProjectTemplate);
privateRouter.put("/projects/template", access, saveProjectTemplate);
privateRouter.get("/projects/documents/:tool", access, listLinkableDocuments);
privateRouter.get("/projects/demand-templates", access, listDemandTemplates);
privateRouter.post("/projects/demand-templates/unmark", access, unmarkDemandTemplates);
// Etiquetas personalizáveis das demandas (da empresa).
privateRouter.get("/task-labels", access, listTaskLabels);
privateRouter.post("/task-labels", access, createTaskLabel);
privateRouter.patch("/task-labels/:id", access, updateTaskLabel);
privateRouter.delete("/task-labels/:id", access, deleteTaskLabel);
privateRouter.post("/projects/from-lead/:leadId", access, createFromLead);
// Quadro (etapas configuráveis), cartões criados de modelos e modelos salvos.
privateRouter.get("/projects/board", access, getBoard);
privateRouter.put("/projects/board", access, saveBoard);
privateRouter.get("/projects/board/stats", access, boardStats);
privateRouter.post("/projects/cards", access, createCard);
privateRouter.post("/projects/:id/move", access, moveProject);
privateRouter.post("/projects/board/order", access, orderCards);
privateRouter.post("/projects/board/archive", access, archiveCards);
// Visão geral: demandas de todos os projetos (admins e quem vê todos os projetos).
privateRouter.get("/projects/demands/overview", access, demandOverview);
// Dashboard de entregas: total, atraso e alterações, por cliente e projeto.
privateRouter.get("/projects/deliveries/report", access, deliveryReport);
// Colunas (etapas) personalizáveis da visão geral.
privateRouter.get("/projects/overview/columns", access, getOverviewColumns);
privateRouter.put("/projects/overview/columns", access, saveOverviewColumns);
privateRouter.put("/projects/overview/columns/:columnId/cards", access, setOverviewColumnCards);
privateRouter.get("/project-card-templates", access, listCardTemplates);
privateRouter.post("/project-card-templates", access, createCardTemplate);
privateRouter.post("/project-card-templates/from-project/:id", access, createTemplateFromProject);
privateRouter.post("/project-card-templates/bulk-delete", access, bulkDeleteCardTemplates);
privateRouter.patch("/project-card-templates/:id", access, updateCardTemplate);
privateRouter.delete("/project-card-templates/:id", access, deleteCardTemplate);
privateRouter.get("/projects/:id", access, getProject);
privateRouter.get("/projects/:id/template-shape", access, getTemplateShape);
privateRouter.patch("/projects/:id", access, updateProject);
privateRouter.delete("/projects/:id", access, deleteProject);
privateRouter.post("/projects/:id/tasks", access, createProjectTask);
// Ordem manual das demandas nas colunas da página do projeto.
privateRouter.post("/projects/:id/tasks/order", access, orderProjectTasks);
// Arquivos e links do projeto.
privateRouter.post("/projects/:id/files", access, projectFiles.add);
privateRouter.patch("/projects/:id/files/:fileId", access, projectFiles.rename);
privateRouter.delete("/projects/:id/files/:fileId", access, projectFiles.remove);
privateRouter.patch("/projects/:id/tasks/:taskId", access, updateProjectTask);
privateRouter.delete("/projects/:id/tasks/:taskId", access, deleteProjectTask);
// Importar demandas de planilha (CSV, XLSX ou link do Google Planilhas).
privateRouter.post("/projects/:id/import/read", access, readDemandSheet);
privateRouter.post("/projects/:id/import", access, importDemands);
privateRouter.get("/projects/:id/export", access, exportDemands);
privateRouter.get("/projects/:id/import/templates", access, listImportTemplates);
// Atualizações do dia (projeto ou demanda).
privateRouter.get("/projects/:id/updates", access, listProjectUpdates);
privateRouter.post("/projects/:id/updates", access, createProjectUpdate);
privateRouter.delete("/projects/:id/updates/:updateId", access, deleteProjectUpdate);

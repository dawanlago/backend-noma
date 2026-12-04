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
  updateProject,
  updateProjectTask,
} from "../controllers/project.controller";
import {
  boardStats,
  createCard,
  createCardTemplate,
  createTemplateFromProject,
  deleteCardTemplate,
  getBoard,
  getTemplateShape,
  listCardTemplates,
  moveProject,
  saveBoard,
  updateCardTemplate,
} from "../controllers/projectBoard.controller";
import { importDemands, readDemandSheet } from "../controllers/projectImport.controller";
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
privateRouter.post("/projects/from-lead/:leadId", access, createFromLead);
// Quadro (etapas configuráveis), cartões criados de modelos e modelos salvos.
privateRouter.get("/projects/board", access, getBoard);
privateRouter.put("/projects/board", access, saveBoard);
privateRouter.get("/projects/board/stats", access, boardStats);
privateRouter.post("/projects/cards", access, createCard);
privateRouter.post("/projects/:id/move", access, moveProject);
privateRouter.get("/project-card-templates", access, listCardTemplates);
privateRouter.post("/project-card-templates", access, createCardTemplate);
privateRouter.post("/project-card-templates/from-project/:id", access, createTemplateFromProject);
privateRouter.patch("/project-card-templates/:id", access, updateCardTemplate);
privateRouter.delete("/project-card-templates/:id", access, deleteCardTemplate);
privateRouter.get("/projects/:id", access, getProject);
privateRouter.get("/projects/:id/template-shape", access, getTemplateShape);
privateRouter.patch("/projects/:id", access, updateProject);
privateRouter.delete("/projects/:id", access, deleteProject);
privateRouter.post("/projects/:id/tasks", access, createProjectTask);
privateRouter.patch("/projects/:id/tasks/:taskId", access, updateProjectTask);
privateRouter.delete("/projects/:id/tasks/:taskId", access, deleteProjectTask);
// Importar demandas de planilha (CSV, XLSX ou link do Google Planilhas).
privateRouter.post("/projects/:id/import/read", access, readDemandSheet);
privateRouter.post("/projects/:id/import", access, importDemands);
// Atualizações do dia (projeto ou demanda).
privateRouter.get("/projects/:id/updates", access, listProjectUpdates);
privateRouter.post("/projects/:id/updates", access, createProjectUpdate);
privateRouter.delete("/projects/:id/updates/:updateId", access, deleteProjectUpdate);

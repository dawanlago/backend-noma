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
  listLinkableDocuments,
  listProjects,
  saveProjectTemplate,
  updateProject,
  updateProjectTask,
} from "../controllers/project.controller";

/** Projetos (rotas autenticadas; o acesso segue o módulo "projetos"). */
export const privateRouter = Router();

const access = requireModule("projetos");

privateRouter.get("/projects", access, listProjects);
privateRouter.post("/projects", access, createProject);
privateRouter.get("/projects/template", access, getProjectTemplate);
privateRouter.put("/projects/template", access, saveProjectTemplate);
privateRouter.get("/projects/documents/:tool", access, listLinkableDocuments);
privateRouter.post("/projects/from-lead/:leadId", access, createFromLead);
privateRouter.get("/projects/:id", access, getProject);
privateRouter.patch("/projects/:id", access, updateProject);
privateRouter.delete("/projects/:id", access, deleteProject);
privateRouter.post("/projects/:id/tasks", access, createProjectTask);
privateRouter.patch("/projects/:id/tasks/:taskId", access, updateProjectTask);
privateRouter.delete("/projects/:id/tasks/:taskId", access, deleteProjectTask);

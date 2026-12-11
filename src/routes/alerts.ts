import { Router } from "express";
import {
  alertOptions,
  createAlertRule,
  deleteAlertRule,
  getSpaceAlerts,
  previewAlertRule,
  saveSpaceAlertPrefs,
  searchAlertDemands,
  toggleAlertRule,
} from "../controllers/alerts.controller";
import { requireModule } from "../middlewares/auth";

/** Avisos por espaço: preferências da pessoa e avisos personalizados (aba "Avisos" dos Espaços). */
export const privateRouter = Router();

const notesAccess = requireModule("anotacoes");
privateRouter.get("/note-spaces/:id/alerts", notesAccess, getSpaceAlerts);
privateRouter.put("/note-spaces/:id/alerts/prefs", notesAccess, saveSpaceAlertPrefs);
privateRouter.post("/note-spaces/:id/alerts/rules/preview", notesAccess, previewAlertRule);
privateRouter.post("/note-spaces/:id/alerts/rules", notesAccess, createAlertRule);
privateRouter.patch("/note-spaces/:id/alerts/rules/:ruleId", notesAccess, toggleAlertRule);
privateRouter.delete("/note-spaces/:id/alerts/rules/:ruleId", notesAccess, deleteAlertRule);
privateRouter.get("/alerts/options", notesAccess, alertOptions);
privateRouter.get("/alerts/demands", notesAccess, searchAlertDemands);

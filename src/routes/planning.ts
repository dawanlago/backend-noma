import { Router } from "express";
import { requireModule } from "../middlewares/auth";
import { createPlan, deletePlan, financeSuggestion, getPlan, listPlans, savePlan } from "../controllers/planning.controller";

/** Planejamento Estratégico (Gestão): módulo "planejamento", só administradores por padrão. */
export const privateRouter = Router();
const access = requireModule("planejamento");

privateRouter.get("/planning", access, listPlans);
privateRouter.get("/planning/:year", access, getPlan);
privateRouter.post("/planning/:year", access, createPlan);
privateRouter.put("/planning/:year", access, savePlan);
privateRouter.delete("/planning/:year", access, deletePlan);
privateRouter.get("/planning/:year/finance/:month", access, financeSuggestion);

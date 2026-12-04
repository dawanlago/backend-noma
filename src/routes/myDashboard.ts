import { Router } from "express";
import { getMyAgenda, getMyDashboard } from "../controllers/myDashboard.controller";

/** Meu painel (dashboard individual): qualquer usuário logado; ver outra pessoa é validado no controller. */
export const privateRouter = Router();

privateRouter.get("/me/dashboard", getMyDashboard);
privateRouter.get("/me/agenda", getMyAgenda);

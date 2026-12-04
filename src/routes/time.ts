import { Router } from "express";
import {
  createEntry,
  deleteEntry,
  getActive,
  getSummary,
  getTeam,
  listEntries,
  startTimer,
  stopTimer,
  updateEntry,
} from "../controllers/time.controller";

/** Registro de tempo (qualquer usuário logado; vínculos com projeto/atividade validados no controller). */
export const privateRouter = Router();

privateRouter.get("/time/active", getActive);
privateRouter.post("/time/start", startTimer);
privateRouter.post("/time/stop", stopTimer);
privateRouter.get("/time/entries", listEntries);
privateRouter.post("/time/entries", createEntry);
privateRouter.patch("/time/entries/:id", updateEntry);
privateRouter.delete("/time/entries/:id", deleteEntry);
privateRouter.get("/time/summary", getSummary);
privateRouter.get("/time/team", getTeam);

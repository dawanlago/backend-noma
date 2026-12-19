import { Router } from "express";
import * as auth from "../controllers/backofficeAuth.controller";
import * as backoffice from "../controllers/backoffice.controller";
import { requireBackoffice, requireBackofficeSession } from "../middlewares/backoffice";

/** Backoffice da Noma (/backoffice): login próprio, fora das empresas. Montado antes do `requireAuth` do sistema. */
export const router = Router();

router.get("/public/charges/:token", backoffice.publicCharge);

const area = Router();
area.post("/auth/login", auth.login);
area.post("/auth/forgot-password", auth.forgotPassword);
area.post("/auth/reset-password", auth.resetPassword);
area.get("/auth/me", requireBackofficeSession, auth.me);
area.post("/auth/change-password", requireBackofficeSession, auth.changePassword);

area.use(requireBackoffice);
area.get("/dashboard", backoffice.dashboard);
area.get("/users", backoffice.listUsers);
area.get("/accounts", backoffice.listAccounts);
area.post("/accounts", backoffice.createAccount);
area.get("/accounts/:id", backoffice.getAccount);
area.patch("/accounts/:id", backoffice.updateAccount);
area.post("/accounts/:id/users", backoffice.addPerson);
area.delete("/accounts/:id/users/:userId", backoffice.removePerson);
area.post("/accounts/:id/users/:userId/invite", backoffice.invitePerson);
area.get("/charges", backoffice.listCharges);
area.post("/charges", backoffice.createCharges);
area.patch("/charges/:id", backoffice.updateCharge);
area.post("/charges/:id/send", backoffice.sendCharge);
area.get("/courtesies", backoffice.listCourtesies);
area.post("/courtesies", backoffice.createCourtesy);
area.patch("/courtesies/:id", backoffice.updateCourtesy);
area.post("/courtesies/:id/invite", backoffice.renewInvite);
area.get("/reports", backoffice.reports);
area.get("/settings", backoffice.getSettings);
area.put("/settings", backoffice.saveSettings);

router.use("/backoffice", area);

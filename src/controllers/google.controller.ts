import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import {
  authorizationUrl,
  connectUser,
  disconnectUser,
  exchangeCode,
  googleConfigured,
  syncUpcoming,
  TIME_ZONE,
} from "../lib/googleCalendar";
import { ensureWatch, handleNotification, pullChanges, pullIfStale, stopWatch } from "../lib/googleCalendarSync";
import User from "../models/User";

const STATE_PURPOSE = "google-calendar";

function backToApp(res: Response, result: "conectado" | "erro" | "cancelado") {
  res.redirect(`${env.frontendUrl.replace(/\/+$/, "")}/agenda?google=${result}`);
}

/** GET /google/status */
export async function googleStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await User.findById(req.user!._id).select("googleEmail googleConnectedAt").lean();
    res.json({
      data: {
        configured: googleConfigured(),
        connected: Boolean(user?.googleConnectedAt),
        email: user?.googleEmail || "",
      },
    });
  } catch (error) {
    next(error);
  }
}

/** GET /google/connect → endereço de autorização do Google para o usuário logado. */
export function googleConnect(req: Request, res: Response) {
  if (!googleConfigured()) {
    res.status(503).json({ error: "Integração com o Google Agenda não configurada no servidor." });
    return;
  }
  const state = jwt.sign({ uid: String(req.user!._id), purpose: STATE_PURPOSE }, env.jwtSecret, { expiresIn: "10m" });
  res.json({ data: { url: authorizationUrl(state) } });
}

/** GET /google/callback (público: o Google redireciona o navegador para cá). */
export async function googleCallback(req: Request, res: Response) {
  if (!googleConfigured()) return backToApp(res, "erro");
  if (typeof req.query.error === "string") return backToApp(res, "cancelado");
  let userId = "";
  try {
    const payload = jwt.verify(String(req.query.state || ""), env.jwtSecret) as { uid?: string; purpose?: string };
    if (payload.purpose !== STATE_PURPOSE || !payload.uid) throw new Error("state inválido");
    userId = payload.uid;
  } catch {
    return backToApp(res, "erro");
  }
  try {
    const { refreshToken, email } = await exchangeCode(String(req.query.code || ""));
    await connectUser(userId, refreshToken, email);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
    await syncUpcoming(userId, today);
    // Sincronização de volta: primeira leitura (obtém o syncToken) e canal de avisos do Google.
    await pullChanges(userId);
    await ensureWatch(userId);
    return backToApp(res, "conectado");
  } catch (error) {
    console.error("[google-agenda] conexão:", error instanceof Error ? error.message : error);
    return backToApp(res, "erro");
  }
}

/** DELETE /google */
export async function googleDisconnect(req: Request, res: Response, next: NextFunction) {
  try {
    await stopWatch(String(req.user!._id));
    await disconnectUser(String(req.user!._id));
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

/**
 * POST /google/webhook (público: o Google avisa que a agenda de alguém mudou).
 * Confere canal + segredo e lê as alterações antes de responder (serverless congela depois da resposta);
 * a leitura é incremental (syncToken), então costuma levar poucos centésimos de segundo.
 */
export async function googleWebhook(req: Request, res: Response) {
  try {
    await handleNotification({
      channelId: String(req.headers["x-goog-channel-id"] || ""),
      channelToken: String(req.headers["x-goog-channel-token"] || ""),
      resourceState: String(req.headers["x-goog-resource-state"] || ""),
    });
  } catch (error) {
    console.error("[google-agenda] aviso:", error instanceof Error ? error.message : error);
  }
  // Sempre 200: o Google só reenvia em erro, e um aviso inválido não deve ser repetido.
  res.status(200).end();
}

/** POST /google/sync → lê agora as alterações do Google Agenda de quem está logado (Agenda aberta). */
export async function googleSyncNow(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = String(req.user!._id);
    const user = await User.findById(userId).select("googleConnectedAt").lean();
    if (!googleConfigured() || !user?.googleConnectedAt) {
      res.json({ data: { status: "not_connected", updated: 0, detached: 0 } });
      return;
    }
    const result = await pullIfStale(userId);
    // Canal de avisos de quem conectou antes desta versão (ou que expirou sem cron).
    void ensureWatch(userId).catch(() => undefined);
    res.json({ data: result });
  } catch (error) {
    next(error);
  }
}

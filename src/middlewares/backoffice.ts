import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { isBackofficeEmail } from "../lib/backoffice";
import { BackofficeAccount, type IBackofficeAccount } from "../models/Backoffice";

/** Sessão do backoffice: token próprio (o do sistema não serve aqui, nem este serve no sistema). */
const AUDIENCE = "noma-backoffice";

declare module "express-serve-static-core" {
  interface Request {
    backoffice?: IBackofficeAccount;
  }
}

export function backofficeToken(account: Pick<IBackofficeAccount, "email" | "sessionVersion">) {
  return jwt.sign({ email: account.email, v: account.sessionVersion }, env.jwtSecret, { audience: AUDIENCE, expiresIn: "12h" });
}

/** Só a sessão (serve também para quem ainda precisa trocar a senha temporária). */
export async function requireBackofficeSession(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    const payload = jwt.verify(token, env.jwtSecret, { audience: AUDIENCE }) as { email: string; v: number };
    const account = isBackofficeEmail(payload.email) ? await BackofficeAccount.findOne({ email: payload.email }).lean() : null;
    if (!account || account.sessionVersion !== payload.v) throw new Error("sessão inválida");
    req.backoffice = account;
  } catch {
    res.status(401).json({ error: "Sessão encerrada. Entre de novo." });
    return;
  }
  next();
}

export function requireBackoffice(req: Request, res: Response, next: NextFunction) {
  void requireBackofficeSession(req, res, () => {
    if (req.backoffice!.mustChangePassword) {
      res.status(403).json({ error: "Crie a sua nova senha para continuar.", code: "must_change_password" });
      return;
    }
    next();
  }).catch(next);
}

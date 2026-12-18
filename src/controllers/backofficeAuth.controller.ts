import crypto from "crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { isBackofficeEmail, newPasswordError } from "../lib/backoffice";
import { emailConfigured, sendMail } from "../lib/email";
import { clientIp, createRateLimiter } from "../lib/scriptShare";
import { backofficeToken } from "../middlewares/backoffice";
import { BackofficeAccount, BackofficeLog, hashPassword, type IBackofficeAccount } from "../models/Backoffice";
import User from "../models/User";
import { appUrl, hashToken } from "./auth.controller";

const MAX_FAILURES = 8;
const LOCK_MINUTES = 15;
const RESET_MINUTES = 60;
const limiter = createRateLimiter(10, 60_000);

const INVALID = "E-mail ou senha inválidos.";

function tooMany(req: Request, res: Response) {
  if (limiter.hit(clientIp(req.headers, req.ip))) return false;
  res.status(429).json({ error: "Muitas tentativas. Espere um minuto e tente de novo." });
  return true;
}

export const sessionJson = (account: Pick<IBackofficeAccount, "email" | "name" | "mustChangePassword">) => ({
  email: account.email,
  name: account.name,
  mustChangePassword: account.mustChangePassword,
});

/** Senha própria do backoffice ou, sem ela, a do usuário do sistema com o mesmo e-mail. */
async function passwordMatches(account: IBackofficeAccount, password: string) {
  if (account.password) return bcrypt.compare(password, account.password);
  const user = await User.findOne({ email: account.email, isActive: true }).select("+password");
  return Boolean(user && (await user.comparePassword(password)));
}

/** POST /backoffice/auth/login { email, password } */
export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    if (tooMany(req, res)) return;
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const account = isBackofficeEmail(email) ? await BackofficeAccount.findOne({ email }).select("+password").lean() : null;
    if (!account || !password) {
      res.status(401).json({ error: INVALID });
      return;
    }
    if (account.lockedUntil && account.lockedUntil.getTime() > Date.now()) {
      res.status(429).json({ error: `Acesso bloqueado por tentativas demais. Tente de novo em ${LOCK_MINUTES} minutos.` });
      return;
    }
    if (!(await passwordMatches(account, password))) {
      const failed = account.failedAttempts + 1;
      await BackofficeAccount.updateOne(
        { _id: account._id },
        failed >= MAX_FAILURES ? { $set: { failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } } : { $inc: { failedAttempts: 1 } },
      );
      res.status(401).json({ error: INVALID });
      return;
    }
    if (account.mustChangePassword && account.tempPasswordExpiresAt && account.tempPasswordExpiresAt.getTime() < Date.now()) {
      res.status(403).json({ error: "A senha temporária venceu. Use “Esqueci a senha” para criar a sua." });
      return;
    }
    await BackofficeAccount.updateOne({ _id: account._id }, { $set: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } });
    res.json({ data: { token: backofficeToken(account), account: sessionJson(account) } });
  } catch (error) {
    next(error);
  }
}

export function me(req: Request, res: Response) {
  res.json({ data: sessionJson(req.backoffice!) });
}

async function setPassword(account: IBackofficeAccount, password: string) {
  const saved = await BackofficeAccount.findOneAndUpdate(
    { _id: account._id },
    {
      $set: { password: await hashPassword(password), mustChangePassword: false, tempPasswordExpiresAt: null, failedAttempts: 0, lockedUntil: null },
      $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1 },
      $inc: { sessionVersion: 1 },
    },
    { returnDocument: "after" },
  ).lean();
  await BackofficeLog.create({ email: account.email, text: "Criou uma nova senha do backoffice" });
  return saved!;
}

/** POST /backoffice/auth/change-password { currentPassword, newPassword } — também no primeiro acesso. */
export async function changePassword(req: Request, res: Response, next: NextFunction) {
  try {
    if (tooMany(req, res)) return;
    const current = String(req.body?.currentPassword || "");
    const password = String(req.body?.newPassword || "");
    const account = (await BackofficeAccount.findById(req.backoffice!._id).select("+password").lean())!;
    if (!(await passwordMatches(account, current))) {
      res.status(400).json({ error: "A senha atual não confere." });
      return;
    }
    const invalid = newPasswordError(password, current);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    const saved = await setPassword(account, password);
    res.json({ data: { token: backofficeToken(saved), account: sessionJson(saved) } });
  } catch (error) {
    next(error);
  }
}

/** POST /backoffice/auth/forgot-password { email } — responde igual exista ou não o acesso. */
export async function forgotPassword(req: Request, res: Response, next: NextFunction) {
  try {
    if (tooMany(req, res)) return;
    if (!emailConfigured()) {
      res.status(503).json({ error: "O envio de e-mail não está configurado no servidor." });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const account = isBackofficeEmail(email) ? await BackofficeAccount.findOne({ email }).select("+resetTokenExpiresAt").lean() : null;
    const asked = account?.resetTokenExpiresAt ? account.resetTokenExpiresAt.getTime() - RESET_MINUTES * 60_000 : 0;
    if (account && Date.now() - asked > 2 * 60_000) {
      const token = crypto.randomBytes(32).toString("base64url");
      await BackofficeAccount.updateOne(
        { _id: account._id },
        { $set: { resetTokenHash: hashToken(token), resetTokenExpiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) } },
      );
      const link = `${appUrl(req)}/backoffice/redefinir-senha?token=${token}`;
      await sendMail({
        to: account.email,
        subject: "Nova senha do backoffice · Noma",
        text: `Abra o link para criar a sua senha do backoffice (vale por ${RESET_MINUTES} minutos):\n${link}\n\nSe não foi você, ignore este e-mail.`,
      });
    }
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

/** POST /backoffice/auth/reset-password { token, password } */
export async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    if (tooMany(req, res)) return;
    const token = String(req.body?.token || "");
    const password = String(req.body?.password || "");
    const invalid = newPasswordError(password);
    if (invalid) {
      res.status(400).json({ error: invalid });
      return;
    }
    const account = token
      ? await BackofficeAccount.findOne({ resetTokenHash: hashToken(token), resetTokenExpiresAt: { $gt: new Date() } }).lean()
      : null;
    if (!account || !isBackofficeEmail(account.email)) {
      res.status(400).json({ error: "Este link expirou ou já foi usado. Peça um novo." });
      return;
    }
    await setPassword(account, password);
    res.json({ data: { ok: true } });
  } catch (error) {
    next(error);
  }
}

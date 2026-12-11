import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { authorizationUrl, CA_API_URL, contaAzulConfig, ContaAzulError, exchangeCode } from "../lib/contaAzul";
import {
  clientForCurrentOrg,
  DEFAULT_OPTIONS,
  isConnected,
  optionsOf,
  PROVIDER,
  syncContaAzul,
  type ContaAzulOptions,
} from "../lib/contaAzulSync";
import { findIntegration, saveIntegration, secret } from "../lib/integrations";
import { currentOrgId, runWithOrg } from "../lib/tenant";
import User from "../models/User";

const STATE_PURPOSE = "contaazul";

function backToApp(res: Response, result: "conectado" | "erro" | "cancelado") {
  res.redirect(`${env.frontendUrl.replace(/\/+$/, "")}/financeiro?contaazul=${result}`);
}

/** GET /contaazul/status — situação da conexão (sem tokens). */
export async function contaAzulStatus(_req: Request, res: Response, next: NextFunction) {
  try {
    const config = contaAzulConfig();
    const doc = await findIntegration(PROVIDER);
    const stored = (doc?.config || {}) as Record<string, unknown>;
    const owner = stored.ownerId ? await User.findById(stored.ownerId).select("name").lean() : null;
    res.json({
      data: {
        configured: Boolean(config),
        connected: isConnected(doc),
        companyName: String(stored.companyName || ""),
        connectedAt: String(stored.connectedAt || ""),
        connectedBy: owner?.name || "",
        lastSync: stored.lastSync || null,
        options: doc ? optionsOf(doc) : DEFAULT_OPTIONS,
        redirectUri: config?.redirectUri || "",
      },
    });
  } catch (error) {
    next(error);
  }
}

/** GET /contaazul/connect → endereço de autorização da Conta Azul. */
export function contaAzulConnect(req: Request, res: Response) {
  const config = contaAzulConfig();
  if (!config) {
    res.status(503).json({ error: "Integração com a Conta Azul não configurada no servidor." });
    return;
  }
  const state = jwt.sign({ uid: String(req.user!._id), org: currentOrgId(), purpose: STATE_PURPOSE }, env.jwtSecret, { expiresIn: "10m" });
  res.json({ data: { url: authorizationUrl(config, state) } });
}

/** GET /contaazul/callback (público: a Conta Azul redireciona o navegador para cá com ?code&state). */
export async function contaAzulCallback(req: Request, res: Response) {
  const config = contaAzulConfig();
  if (!config) return backToApp(res, "erro");
  if (typeof req.query.error === "string") return backToApp(res, "cancelado");
  let payload: { uid?: string; org?: string; purpose?: string };
  try {
    payload = jwt.verify(String(req.query.state || ""), env.jwtSecret) as typeof payload;
    if (payload.purpose !== STATE_PURPOSE || !payload.uid || !payload.org) throw new Error("state inválido");
  } catch {
    return backToApp(res, "erro");
  }
  try {
    const tokens = await exchangeCode(config, String(req.query.code || ""));
    await runWithOrg(payload.org!, async () => {
      await saveIntegration(PROVIDER, {
        enabled: true,
        config: { accessExpiresAt: tokens.expiresAt, connectedAt: new Date().toISOString(), ownerId: payload.uid, lastSync: null, lastSuccessAt: "" },
        secrets: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken },
      });
      // Nome e id da empresa conectada (usado para revogar ao desconectar). Melhor esforço.
      try {
        const company = await clientForCurrentOrg(config).request<Record<string, unknown>>("GET", "/v1/pessoas/conta-conectada");
        await saveIntegration(PROVIDER, {
          config: {
            companyId: String(company.id || company.id_empresa || ""),
            companyName: String(company.nome_fantasia || company.razao_social || company.nome || ""),
          },
        });
      } catch (error) {
        console.error("[conta-azul] empresa conectada:", error instanceof Error ? error.message : error);
      }
      // Primeira importação logo após conectar.
      await syncContaAzul(payload.uid!).catch((error) => console.error("[conta-azul] 1ª sincronização:", error));
    });
    return backToApp(res, "conectado");
  } catch (error) {
    console.error("[conta-azul] conexão:", error instanceof Error ? error.message : error);
    return backToApp(res, "erro");
  }
}

/** PUT /contaazul/options — o que importar/enviar. */
export async function updateContaAzulOptions(req: Request, res: Response, next: NextFunction) {
  try {
    const body = (req.body || {}) as Partial<Record<keyof ContaAzulOptions, unknown>>;
    const doc = await findIntegration(PROVIDER);
    const current = optionsOf(doc);
    const next_: ContaAzulOptions = {
      importReceivables: typeof body.importReceivables === "boolean" ? body.importReceivables : current.importReceivables,
      importPayables: typeof body.importPayables === "boolean" ? body.importPayables : current.importPayables,
      autoSync: typeof body.autoSync === "boolean" ? body.autoSync : current.autoSync,
      pushNew: typeof body.pushNew === "boolean" ? body.pushNew : current.pushNew,
      accountId: typeof body.accountId === "string" ? body.accountId.trim().slice(0, 80) : current.accountId,
      cashbox: typeof body.cashbox === "string" ? body.cashbox.trim().slice(0, 60) : current.cashbox,
    };
    const saved = await saveIntegration(PROVIDER, { config: { options: next_ } });
    res.json({ data: optionsOf(saved) });
  } catch (error) {
    next(error);
  }
}

/** GET /contaazul/accounts — contas financeiras da Conta Azul (para escolher a do envio). */
export async function listContaAzulAccounts(_req: Request, res: Response, next: NextFunction) {
  try {
    const config = contaAzulConfig();
    const doc = await findIntegration(PROVIDER);
    if (!config || !isConnected(doc)) {
      res.json({ data: [] });
      return;
    }
    const items = await clientForCurrentOrg(config).listAll<{ id?: string; nome?: string; ativo?: boolean; conta_padrao?: boolean }>(
      "/v1/financeiro/contas-financeiras",
      {},
      100,
      5,
    );
    res.json({ data: items.filter((item) => item.id && item.ativo !== false).map((item) => ({ id: item.id, name: item.nome || "", isDefault: Boolean(item.conta_padrao) })) });
  } catch (error) {
    if (error instanceof ContaAzulError) {
      res.status(502).json({ error: error.message });
      return;
    }
    next(error);
  }
}

/** POST /contaazul/sync — sincroniza agora. */
export async function syncContaAzulNow(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await findIntegration(PROVIDER);
    const owner = String(((doc?.config || {}) as Record<string, unknown>).ownerId || req.user!._id);
    const result = await syncContaAzul(owner);
    res.status(result.ok ? 200 : 502).json(result.ok ? { data: result } : { error: result.message, data: result });
  } catch (error) {
    next(error);
  }
}

/** DELETE /contaazul — revoga o acesso na Conta Azul (melhor esforço) e apaga os tokens. */
export async function disconnectContaAzul(_req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await findIntegration(PROVIDER);
    const stored = (doc?.config || {}) as Record<string, unknown>;
    const access = secret(doc, "accessToken");
    if (access && stored.companyId) {
      await fetch(`${CA_API_URL}/oauth/connections/${encodeURIComponent(String(stored.companyId))}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${access}` },
      }).catch(() => undefined);
    }
    if (doc) {
      await saveIntegration(PROVIDER, {
        enabled: false,
        config: { companyId: "", companyName: "", connectedAt: "", accessExpiresAt: 0 },
        secrets: { accessToken: "", refreshToken: "" },
      });
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

import { MODULES, type ModuleKey } from "../types";
import type { AccessLevels } from "./access";

/** Tipo da conta: empresa (estrutura completa) ou pessoa física (espaço pessoal, com os módulos que a pessoa escolher). */
export const ORG_KINDS = ["empresa", "pessoal"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

/** Módulos que nunca são desligados (sem eles não dá para mudar a própria configuração). */
export const ALWAYS_ON_MODULES: ModuleKey[] = ["configuracoes"];

/** Sugestão para um espaço pessoal: rotina, finanças e projetos — sem a parte comercial. */
export const PERSONAL_DEFAULT_MODULES: ModuleKey[] = ["atividades", "agenda", "anotacoes", "projetos", "financeiro", "configuracoes"];

export interface OrgModuleConfig {
  kind?: string | null;
  modules?: readonly string[] | null;
}

export function sanitizeOrgKind(value: unknown): OrgKind {
  return value === "pessoal" ? "pessoal" : "empresa";
}

/** Mantém só chaves válidas (na ordem de MODULES) e sempre inclui os módulos obrigatórios. */
export function sanitizeOrgModules(value: unknown, fallback: readonly ModuleKey[] = PERSONAL_DEFAULT_MODULES): ModuleKey[] {
  const list = Array.isArray(value) ? value.map(String) : [...fallback];
  return MODULES.filter((key) => list.includes(key) || ALWAYS_ON_MODULES.includes(key));
}

/** Módulos ativos na conta: empresa = todos; pessoa física = os escolhidos (+ obrigatórios). */
export function orgEnabledModules(org: OrgModuleConfig | null | undefined): ModuleKey[] {
  if (!org || sanitizeOrgKind(org.kind) === "empresa") return [...MODULES];
  return sanitizeOrgModules(org.modules ?? PERSONAL_DEFAULT_MODULES);
}

/** Corta o acesso do usuário aos módulos que a conta não usa (o nível da pessoa continua valendo nos demais). */
export function maskLevelsByOrg(levels: AccessLevels, org: OrgModuleConfig | null | undefined): AccessLevels {
  const enabled = orgEnabledModules(org);
  return Object.fromEntries(MODULES.map((key) => [key, enabled.includes(key) ? levels[key] : "none"])) as AccessLevels;
}

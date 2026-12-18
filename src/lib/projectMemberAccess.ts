/**
 * O que cada pessoa da equipe enxerga num projeto (Equipe → "O que vê").
 *
 * Cada ferramenta é liberada sozinha: financeiro (valor do projeto), proposta, briefing, roteiro,
 * arquivos, anotacoes, cliente, negociacao, demandas (todas; sem ela, só as da pessoa) e
 * atualizacoes (atualizações do dia). Os grupos antigos "documentos" e "informacoes", já salvos
 * em projetos, continuam valendo e equivalem às ferramentas que reuniam.
 *
 * Sem entrada em `memberAccess` a pessoa vê tudo (comportamento de antes). Responsável,
 * supervisão e administradores da empresa sempre veem tudo.
 */

export const PROJECT_SECTIONS = [
  "financeiro",
  "proposta",
  "briefing",
  "roteiro",
  "arquivos",
  "anotacoes",
  "cliente",
  "negociacao",
  "demandas",
  "atualizacoes",
] as const;
export type ProjectSection = (typeof PROJECT_SECTIONS)[number];

export const ALL_SECTIONS: ProjectSection[] = [...PROJECT_SECTIONS];

/** Grupos salvos antes da permissão individual → ferramentas que eles liberavam. */
export const LEGACY_SECTIONS: Record<string, ProjectSection[]> = {
  documentos: ["proposta", "briefing", "roteiro", "arquivos"],
  informacoes: ["anotacoes", "cliente", "negociacao"],
};

/** Valores aceitos no banco (os atuais e os grupos antigos). */
export const STORED_SECTIONS = [...PROJECT_SECTIONS, ...Object.keys(LEGACY_SECTIONS)];

/** Lista salva (com grupos antigos ou não) → seções atuais, na ordem e sem repetir. */
export function expandSections(value: unknown[] | undefined): ProjectSection[] {
  const keys = new Set((value || []).map(String).flatMap((key) => LEGACY_SECTIONS[key] || [key]));
  return PROJECT_SECTIONS.filter((section) => keys.has(section));
}

export function isProjectSection(value: unknown): value is ProjectSection {
  return typeof value === "string" && (PROJECT_SECTIONS as readonly string[]).includes(value);
}

interface AccessEntry {
  userId: unknown;
  sections?: unknown[];
}

interface ProjectLike {
  ownerId?: unknown;
  supervisorId?: unknown;
  memberIds?: unknown[];
  memberAccess?: AccessEntry[];
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Lista enviada pela tela: só pessoas da equipe (não responsável/supervisão), seções válidas,
 * sem repetir. Quem fica com todas as seções sai da lista (= padrão).
 */
export function sanitizeMemberAccess(value: unknown, project: ProjectLike): { userId: string; sections: ProjectSection[] }[] {
  if (!Array.isArray(value)) return [];
  const members = new Set((project.memberIds || []).map(String));
  const privileged = new Set([project.ownerId, project.supervisorId].filter(Boolean).map(String));
  const seen = new Set<string>();
  const out: { userId: string; sections: ProjectSection[] }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const userId = typeof entry.userId === "string" && OBJECT_ID.test(entry.userId) ? entry.userId : "";
    if (!userId || seen.has(userId) || !members.has(userId) || privileged.has(userId)) continue;
    seen.add(userId);
    const raw = Array.isArray(entry.sections) ? entry.sections : [];
    const sections = expandSections(raw);
    if (sections.length === PROJECT_SECTIONS.length) continue;
    out.push({ userId, sections });
  }
  return out;
}

/** Responsável, supervisão ou administrador: sempre vê tudo. */
export function isProjectPrivileged(project: ProjectLike, userId: unknown, isAdmin: boolean) {
  if (isAdmin) return true;
  const id = String(userId);
  return String(project.ownerId) === id || (project.supervisorId ? String(project.supervisorId) === id : false);
}

/** Seções que a pessoa vê no projeto. */
export function sectionsFor(project: ProjectLike, userId: unknown, isAdmin: boolean): ProjectSection[] {
  if (isProjectPrivileged(project, userId, isAdmin)) return ALL_SECTIONS;
  const entry = (project.memberAccess || []).find((item) => String(item.userId) === String(userId));
  if (!entry) return ALL_SECTIONS;
  return expandSections(entry.sections);
}

export function canSee(sections: ProjectSection[], section: ProjectSection) {
  return sections.includes(section);
}

interface TaskLike {
  ownerId?: unknown;
  assigneeIds?: unknown[];
  steps?: { assigneeId?: unknown }[];
}

/** A demanda é "da pessoa": responsável, membro ou responsável por alguma etapa. */
export function isOwnTask(task: TaskLike, userId: unknown) {
  const id = String(userId);
  return (
    String(task.ownerId) === id ||
    (task.assigneeIds || []).some((item) => String(item) === id) ||
    (task.steps || []).some((step) => step.assigneeId && String(step.assigneeId) === id)
  );
}

/** Campos de cada seção removidos da resposta do projeto. */
const HIDDEN_FIELDS: Record<Exclude<ProjectSection, "demandas" | "atualizacoes">, string[]> = {
  financeiro: ["value"],
  proposta: ["proposalId"],
  briefing: ["briefingId"],
  roteiro: ["scriptId"],
  arquivos: ["files"],
  anotacoes: ["notes"],
  cliente: ["contactId", "companyId"],
  negociacao: ["leadId"],
};

/**
 * Remove do projeto (lista ou detalhe) o que a pessoa não vê, inclusive o roteiro e os arquivos
 * de cada demanda, e as demandas dos outros.
 */
export function stripProject<T extends Record<string, unknown>>(project: T, sections: ProjectSection[], userId: unknown): T {
  if (sections.length === PROJECT_SECTIONS.length) return project;
  const out: Record<string, unknown> = { ...project };
  for (const [section, fields] of Object.entries(HIDDEN_FIELDS)) {
    if (sections.includes(section as ProjectSection)) continue;
    for (const field of fields) delete out[field];
  }
  if (!sections.includes("proposta") && "proposal" in out) out.proposal = null;
  if (!sections.includes("briefing") && "briefing" in out) out.briefing = null;
  if (!sections.includes("roteiro") && "script" in out) out.script = null;
  if (!sections.includes("negociacao") && "lead" in out) out.lead = null;
  if (Array.isArray(out.tasks)) {
    let tasks = out.tasks as (TaskLike & Record<string, unknown>)[];
    if (!sections.includes("demandas")) tasks = tasks.filter((task) => isOwnTask(task, userId));
    tasks = tasks.map((task) => stripTaskDocuments(task, sections));
    out.tasks = tasks;
  }
  // Nunca mostra a configuração de acesso dos outros a quem tem restrição.
  delete out.memberAccess;
  return out as T;
}

/** Demanda sem o que a pessoa não vê: arquivos/anexos ("arquivos"), roteiro ("roteiro") e link do briefing. */
export function stripTaskDocuments<T extends Record<string, unknown>>(task: T, sections: ProjectSection[]): T {
  const out: Record<string, unknown> = { ...task };
  if (!sections.includes("arquivos")) {
    out.files = [];
    out.attachments = [];
  }
  if (!sections.includes("roteiro")) {
    delete out.scriptId;
    delete out.scriptUrl;
    if ("script" in out) out.script = null;
  }
  if (!sections.includes("briefing")) delete out.briefingUrl;
  return out as T;
}

/** Campos que a pessoa não pode alterar por não enxergar a seção (edição do projeto). */
export function stripHiddenBody(body: Record<string, unknown>, sections: ProjectSection[]): Record<string, unknown> {
  if (sections.length === PROJECT_SECTIONS.length) return body;
  const out = { ...body };
  for (const [section, fields] of Object.entries(HIDDEN_FIELDS)) {
    if (sections.includes(section as ProjectSection)) continue;
    for (const field of fields) delete out[field];
  }
  if (!sections.includes("cliente")) delete out.clientName;
  delete out.memberAccess;
  return out;
}

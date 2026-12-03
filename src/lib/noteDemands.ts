import { aiClient, FALLBACK_MODELS } from "./ai";

/*
 * Demandas de uma ata: o Claude lê a anotação e separa o que é tarefa a fazer
 * (o que, quem, até quando, prioridade). A pessoa revisa e cadastra cada uma como atividade.
 */

export type DemandPriority = "baixa" | "media" | "alta";
export type DemandConfidence = "baixa" | "media" | "alta";

export interface ExtractedDemand {
  title: string;
  context: string;
  responsible: string;
  /** YYYY-MM-DD ou vazio. */
  dueDate: string;
  priority: DemandPriority;
  confidence: DemandConfidence;
}

export class DemandsUnavailableError extends Error {}
/** O Claude recusou ou devolveu algo que não deu para ler. */
export class DemandsFailedError extends Error {}

/** Limite de texto enviado (folga grande: uma ata comum tem poucos milhares de caracteres). */
export const MAX_NOTE_CHARS = 200_000;

const LEVELS = ["baixa", "media", "alta"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const todayBR = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);

/** "quinta-feira, 03/12/2026 (2026-12-03)" — o dia da semana ajuda a resolver "sexta", "semana que vem". */
export function todayLabel(now = new Date()) {
  const weekday = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "long" }).format(now);
  const iso = todayBR(now);
  return `${weekday}, ${iso.split("-").reverse().join("/")} (${iso})`;
}

/** Texto da anotação (Markdown, às vezes com HTML do editor) sem marcação que não ajuda a IA. */
export function noteToPlainText(content: string) {
  return String(content || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const normalizeName = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Usuário da empresa com o nome citado na ata: nome completo igual, ou o primeiro nome
 * (ou o nome citado inteiro) batendo com um único usuário. Na dúvida, nenhum.
 */
export function matchUser<T extends { _id: unknown; name: string }>(name: string, users: T[]): T | undefined {
  const wanted = normalizeName(name);
  if (!wanted) return undefined;
  const exact = users.filter((user) => normalizeName(user.name) === wanted);
  if (exact.length === 1) return exact[0];
  const words = wanted.split(" ");
  const partial = users.filter((user) => {
    const parts = normalizeName(user.name).split(" ");
    // "Ana" → "Ana Souza"; "Ana Souza" → "Ana Paula Souza".
    return words.every((word) => parts.includes(word));
  });
  return partial.length === 1 ? partial[0] : undefined;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const text = typeof value === "string" ? value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim() : "";
  return (allowed as readonly string[]).includes(text) ? (text as T) : fallback;
}

/** AAAA-MM-DD que existe no calendário (2026-02-30 não). */
export function isRealDate(value: string) {
  if (!DATE.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const str = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Confere cada item que veio do Claude (datas inválidas viram vazio, sem título = descartado). */
export function normalizeDemands(raw: unknown): ExtractedDemand[] {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { demandas?: unknown }).demandas) ? (raw as { demandas: unknown[] }).demandas : [];
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const data = item as Record<string, unknown>;
    const title = str(data.titulo, 200);
    if (!title) return [];
    const dueDate = str(data.prazo, 20);
    return [
      {
        title,
        context: str(data.contexto, 1000),
        responsible: str(data.responsavel, 120),
        dueDate: isRealDate(dueDate) ? dueDate : "",
        priority: pick(data.prioridade, LEVELS, "media"),
        confidence: pick(data.confianca, LEVELS, "media"),
      },
    ];
  });
}

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    demandas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          titulo: { type: "string", description: "Ação curta no imperativo (ex.: 'Enviar orçamento revisado ao cliente')." },
          contexto: { type: "string", description: "Trecho da ata que originou a demanda, copiado como está (até 2 frases)." },
          responsavel: { type: "string", description: "Nome de quem ficou responsável, se a ata disser; senão vazio." },
          prazo: { type: "string", description: "Data limite AAAA-MM-DD se a ata indicar; senão vazio." },
          prioridade: { type: "string", enum: ["baixa", "media", "alta"] },
          confianca: { type: "string", enum: ["baixa", "media", "alta"], description: "Quão claro é que isso é uma demanda a cumprir." },
        },
        required: ["titulo", "contexto", "responsavel", "prazo", "prioridade", "confianca"],
        additionalProperties: false,
      },
    },
  },
  required: ["demandas"],
  additionalProperties: false,
};

export function systemPrompt(companyName: string) {
  return [
    `Você organiza atas e anotações de reunião da ${companyName || "empresa"} (produtora audiovisual), em português do Brasil.`,
    "Sua tarefa: separar todas as demandas da anotação, isto é, cada ação concreta que alguém ficou de fazer (tarefas, entregas, envios, retornos, agendamentos, pendências, próximos passos).",
    "Regras:",
    "- Não invente demandas. Só liste o que a anotação diz que precisa ser feito. Decisões já tomadas, informações, ideias soltas e coisas já concluídas não são demandas.",
    "- Uma demanda por ação. Se a mesma ação aparece mais de uma vez, liste uma só.",
    "- titulo: curto, no imperativo, entendível fora da ata (ex.: 'Enviar roteiro final para aprovação da Marina').",
    "- contexto: o trecho da anotação que originou a demanda, copiado como está.",
    "- responsavel: o nome de quem ficou com a demanda, só se a anotação disser. Se o nome bater com alguém da equipe listada, use o nome como está na lista. Senão, vazio.",
    "- prazo: só se a anotação indicar. Resolva datas relativas ('sexta', 'amanhã', 'semana que vem', 'até o dia 10') a partir da data de hoje informada, sempre para a próxima ocorrência futura, no formato AAAA-MM-DD. 'Semana que vem' sem dia = segunda-feira da próxima semana. Sem prazo, vazio.",
    "- prioridade: alta se a anotação indicar urgência ou prazo muito próximo; baixa se for algo opcional ou sem pressa; senão media.",
    "- confianca: alta quando é claramente uma tarefa combinada; media quando é provável; baixa quando é só uma sugestão que talvez vire tarefa.",
    "Se não houver nenhuma demanda, devolva a lista vazia.",
  ].join("\n");
}

export interface ExtractInput {
  title: string;
  content: string;
  companyName: string;
  /** Nomes da equipe (para o Claude usar o nome certo no responsável). */
  people: string[];
  now?: Date;
}

/** Pede ao Claude as demandas da anotação. Erros da API (chave inválida, limite) sobem para o controller. */
export async function extractDemands(input: ExtractInput): Promise<ExtractedDemand[]> {
  const ai = await aiClient();
  if (!ai) throw new DemandsUnavailableError("Configure a chave da Anthropic em Configurações → Integrações");

  const text = noteToPlainText(input.content);
  const user = [
    `Hoje é ${todayLabel(input.now)}.`,
    input.people.length ? `Equipe: ${input.people.join(", ")}.` : "Equipe: (não informada).",
    "",
    `<anotacao titulo="${input.title.replace(/"/g, "'")}">`,
    text,
    "</anotacao>",
  ].join("\n");

  const response = await ai.client.beta.messages.create(
    {
      model: ai.model,
      max_tokens: 16000,
      output_config: { effort: "medium", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      system: systemPrompt(input.companyName),
      messages: [{ role: "user", content: user }],
      ...(FALLBACK_MODELS.includes(ai.model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    },
    // Atas longas levam mais que o tempo padrão das outras chamadas.
    { timeout: 120_000 },
  );

  if (response.stop_reason === "refusal") throw new DemandsFailedError("O Claude não conseguiu analisar esta anotação.");
  if (response.stop_reason === "max_tokens") throw new DemandsFailedError("A anotação gerou demandas demais. Divida o texto e tente de novo.");
  const json = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim();
  try {
    return normalizeDemands(JSON.parse(json));
  } catch {
    throw new DemandsFailedError("Não foi possível ler a resposta do Claude. Tente de novo.");
  }
}

/** Texto da atividade criada a partir da demanda (com o caminho de volta para a anotação). */
export function taskNotes(input: { context: string; responsible: string; priority: DemandPriority; noteTitle: string; noteId: string }) {
  const label = { baixa: "baixa", media: "média", alta: "alta" }[input.priority];
  return [
    input.context ? `Trecho da ata: "${input.context}"` : "",
    input.responsible ? `Responsável citado: ${input.responsible}` : "",
    `Prioridade: ${label}`,
    `Origem: anotação "${input.noteTitle || "Sem título"}" — /anotacoes?nota=${input.noteId}`,
  ]
    .filter(Boolean)
    .join("\n");
}

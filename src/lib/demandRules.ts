import { localParts } from "./availability";
import { matchUser, noteToPlainText, type DemandConfidence, type DemandPriority, type ExtractedDemand, type ExtractInput } from "./noteDemands";

/*
 * Leitura local (sem IA e sem custo) das demandas de uma ata em português.
 * Regras simples e previsíveis, linha a linha:
 * - checklist aberto ("- [ ]", "[ ]", "☐"), marcadores ("Ação:", "TODO", "Pendente:", "Demanda:")
 *   e itens sob um título "Próximos passos" / "Encaminhamentos" / "Pendências"... → confiança alta;
 * - tópico (marcador ou número) que começa com verbo de ação ("Enviar...", "Revise...") e frases com
 *   compromisso ("Ana vai enviar", "Bruno ficou de revisar", "precisamos agendar") → confiança média;
 * - linha curta solta que começa com verbo, ou só uma menção "@nome" → confiança baixa.
 * Texto corrido sem sinal de ação não vira demanda.
 */

const MARKS = /[̀-ͯ]/g;

/** Minúsculas sem acento, com o MESMO comprimento do texto (posições batem com o original). */
export function fold(text: string) {
  let out = "";
  for (const char of text) {
    const base = char.normalize("NFD").replace(MARKS, "").toLowerCase();
    // Um caractere por posição (UTF-16): mantém o alinhamento com o texto original.
    out += base.length === char.length ? base : base.slice(0, char.length).padEnd(char.length, " ");
  }
  return out;
}

/* ---------- verbos ---------- */

const ACTION_VERBS = (
  "enviar reenviar mandar encaminhar fazer refazer criar revisar ajustar agendar reagendar remarcar marcar ligar preparar entregar gravar regravar " +
  "editar aprovar definir verificar checar conferir organizar publicar postar orcar cotar contratar comprar confirmar atualizar finalizar " +
  "concluir montar produzir escrever reescrever redigir elaborar levantar pesquisar buscar solicitar pedir cobrar pagar emitir assinar renovar " +
  "reservar alugar providenciar resolver corrigir alterar mudar trocar incluir adicionar remover tirar testar validar apresentar compartilhar subir " +
  "exportar renderizar decupar roteirizar filmar fotografar captar mixar legendar traduzir transcrever analisar avaliar estudar planejar programar " +
  "convidar avisar informar comunicar responder retornar contatar contactar falar conversar alinhar reunir negociar fechar cadastrar registrar " +
  "documentar levar trazer separar instalar configurar implementar desenvolver desenhar acompanhar garantir cuidar tratar mapear listar calcular " +
  "faturar cancelar liberar gerar formalizar orientar treinar briefar ver lembrar consultar visitar procurar escolher selecionar entrar baixar"
).split(" ");

const IRREGULAR: Record<string, string[]> = {
  fazer: ["faca", "facam"],
  refazer: ["refaca"],
  trazer: ["traga"],
  ver: ["veja"],
  pedir: ["peca"],
  levar: ["leve"],
  subir: ["suba"],
  falar: ["fale"],
};

/** Imperativo ("envie", "revise", "ligue", "marque") a partir do infinitivo. */
function imperatives(verb: string): string[] {
  if (IRREGULAR[verb]) return IRREGULAR[verb];
  const stem = verb.slice(0, -2);
  const end = verb.slice(-2);
  if (end === "ar") {
    if (stem.endsWith("c")) return [`${stem.slice(0, -1)}que`];
    if (stem.endsWith("g")) return [`${stem}ue`];
    return [`${stem}e`, `${stem}em`];
  }
  if (end === "er" || end === "ir") return [`${stem}a`];
  return [];
}

const INFINITIVES = new Set(ACTION_VERBS);
const IMPERATIVES = new Set(ACTION_VERBS.flatMap(imperatives).filter((form) => !INFINITIVES.has(form)));

/** Depois de "vai", "ficou de", "precisa"...: qualquer infinitivo serve, menos os de ligação. */
const NOT_ACTION = new Set(["ser", "estar", "ter", "haver", "ficar", "poder", "querer", "ir", "vir", "dar", "parecer", "acontecer", "continuar", "saber", "achar", "gostar"]);
const isInfinitive = (word: string) => INFINITIVES.has(word) || (/^[a-z]{3,}(ar|er|ir)$/.test(word) && !NOT_ACTION.has(word));

/** O texto começa com verbo de ação? ("Ajuste de cor aprovado" é substantivo, não ordem.) */
function startsWithVerb(folded: string) {
  const match = folded.match(/^([a-z]+)(?:-[a-z]+)?(?:\s+([a-z]+))?/);
  if (!match) return false;
  const [, word, next] = match;
  if (INFINITIVES.has(word)) return true;
  return IMPERATIVES.has(word) && !["de", "do", "da", "dos", "das", "no", "na", "foi", "ficou", "esta", "e"].includes(next || "");
}

/* ---------- datas (sempre em horário de Brasília) ---------- */

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const valid = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
function addDays(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const MONTHS = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEKDAYS = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
const PREP = "(?:(?:ate|para|pra|no|na|em|prazo:?|entrega:?)\\s+(?:(?:o|a)\\s+)?)?";

interface DateRule {
  re: RegExp;
  resolve: (match: RegExpMatchArray, today: { date: string; weekday: number }) => string;
}

const DATE_RULES: DateRule[] = [
  {
    // 15/12, 15/12/2026, 15/12/26 (sem ano: a próxima ocorrência)
    re: new RegExp(`${PREP}(?:dia\\s+)?\\b(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?\\b`),
    resolve: (m, today) => dayMonth(Number(m[1]), Number(m[2]), m[3], today.date),
  },
  {
    re: new RegExp(`${PREP}(?:dia\\s+)?\\b(\\d{1,2})\\s+de\\s+(${MONTHS.join("|")})(?:\\s+de\\s+(\\d{4}))?\\b`),
    resolve: (m, today) => dayMonth(Number(m[1]), MONTHS.indexOf(m[2]) + 1, m[3], today.date),
  },
  { re: new RegExp(`${PREP}\\bdepois de amanha\\b`), resolve: (_m, today) => addDays(today.date, 2) },
  { re: new RegExp(`${PREP}\\bamanha\\b`), resolve: (_m, today) => addDays(today.date, 1) },
  { re: new RegExp(`${PREP}\\bhoje\\b`), resolve: (_m, today) => today.date },
  {
    re: new RegExp(`${PREP}\\b(?:proxima\\s+semana|semana\\s+que\\s+vem)\\b`),
    resolve: (_m, today) => addDays(today.date, ((8 - today.weekday) % 7) || 7),
  },
  {
    // "segunda" sozinha pode ser ordinal ("segunda versão"): exige preposição, "-feira" ou "que vem".
    re: /(?:\b(?:ate|para|pra|na|no|nesta|nessa|essa|esta|proxima|dia)\s+(?:a\s+)?(?:proxima\s+)?(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:[- ]feira)?|\b(segunda|terca|quarta|quinta|sexta)[- ]feira|\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:[- ]feira)?\s+que\s+vem|\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?=\s*(?:[.,;)!]|$)))\b/,
    resolve: (m, today) => {
      const target = WEEKDAYS.indexOf(m[1] || m[2] || m[3] || m[4]);
      return addDays(today.date, ((target - today.weekday + 7) % 7) || 7);
    },
  },
  {
    re: new RegExp(`${PREP}\\b(?:fim|final)\\s+d[oe]\\s+mes\\b|${PREP}\\b(?:fim|final)\\s+deste\\s+mes\\b`),
    resolve: (_m, today) => {
      const [y, mo] = today.date.split("-").map(Number);
      return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    },
  },
  {
    re: new RegExp(`${PREP}\\b(?:fim|final)\\s+(?:da|desta)\\s+semana\\b`),
    resolve: (_m, today) => addDays(today.date, today.weekday <= 5 ? 5 - today.weekday : 12 - today.weekday),
  },
  {
    re: new RegExp(`${PREP}\\b(?:fim|final)\\s+do\\s+ano\\b`),
    resolve: (_m, today) => `${today.date.slice(0, 4)}-12-31`,
  },
  {
    re: new RegExp(`${PREP}\\bem\\s+(\\d{1,2})\\s+dias\\b`),
    resolve: (m, today) => addDays(today.date, Number(m[1])),
  },
  {
    // "dia 10": este mês se ainda não passou, senão o próximo.
    re: new RegExp(`${PREP}\\bdia\\s+(\\d{1,2})\\b(?!\\s*/)`),
    resolve: (m, today) => {
      const [y, mo, d] = today.date.split("-").map(Number);
      const day = Number(m[1]);
      if (day >= d && valid(y, mo, day)) return iso(y, mo, day);
      const next = mo === 12 ? [y + 1, 1] : [y, mo + 1];
      return valid(next[0], next[1], day) ? iso(next[0], next[1], day) : "";
    },
  },
];

function dayMonth(day: number, month: number, year: string | undefined, today: string) {
  if (year) {
    const y = year.length === 2 ? 2000 + Number(year) : Number(year);
    return valid(y, month, day) ? iso(y, month, day) : "";
  }
  const thisYear = Number(today.slice(0, 4));
  for (const y of [thisYear, thisYear + 1]) {
    if (valid(y, month, day) && iso(y, month, day) >= today) return iso(y, month, day);
  }
  return "";
}

/* ---------- prioridade ---------- */

const HIGH = /\(?\s*(?:\burgente\b|\burgencia\b|\bprioridade\s+(?:maxima|alta)\b|\balta\s+prioridade\b|\bprioritari[oa]\b|\basap\b|!{2,}|\bo\s+quanto\s+antes\b|\bo\s+mais\s+rapido\s+possivel\b|\bcritico\b)\s*\)?/;
const LOW = /\(?\s*(?:\bse\s+possivel\b|\bquando\s+der\b|\bsem\s+pressa\b|\bprioridade\s+baixa\b|\bbaixa\s+prioridade\b|\bse\s+der\s+tempo\b|\bopcional\b)\s*\)?/;
const MEDIUM = /\(?\s*\bprioridade\s+media\b\s*\)?/;

/* ---------- estrutura da linha ---------- */

const BULLET = /^\s*(?:[-*+•▪◦‣–—]|\d{1,2}[.)]|[a-z][)])\s+/;
const CHECKBOX = /^\s*(?:[-*+]\s+)?(?:\[( |x)\]|(☐|□)|(☑|✅|✔|✓))\s*/;
const MARKER = /^\s*(?:acao|acoes|action|to-?do|pendente|pendencia|demanda|tarefa|encaminhamento|follow-?up|proximo passo|proximos passos)\s*[:\-–—]\s*/;
const SECTION = /^(?:proximos?\s+passos|acoes|acoes\s+(?:combinadas|definidas)|encaminhamentos|pendencias|pendentes|tarefas|demandas|to-?dos?|a\s+fazer|para\s+fazer|action\s+items|next\s+steps|follow-?ups?|responsabilidades|combinados)\b/;
const DONE = /(?:✅|✔|☑|\((?:feito|ok|concluido|concluida|resolvido|entregue)\)|\s[-–—]\s*(?:feito|concluido|ok)\s*$)/;

const COMMIT = new RegExp(
  "\\b(?:vai|vao|ira|irao|vou|vamos|ficou\\s+de|ficaram\\s+de|fica\\s+de|ficamos\\s+de|precisa|precisam|precisamos|deve|devem|devemos|devera|deverao|" +
    "tem\\s+que|tem\\s+de|temos\\s+que|vai\\s+ter\\s+que|vai\\s+precisar|se\\s+comprometeu\\s+a|e\\s+preciso|falta|faltam|ficou\\s+responsavel\\s+por)" +
    "\\s+(?:(?:tambem|ainda|depois|logo|ja|so|mesmo)\\s+)?([a-z]+)\\b",
  "g",
);

const NAME = /([A-ZÀ-Ý][a-zà-ÿ]+(?:\s+(?:d[aeo]s?\s+)?[A-ZÀ-Ý][a-zà-ÿ]+){0,2})/;

/** Palavras com maiúscula que abrem frase e não são gente. */
const NOT_NAMES = new Set(
  "o a os as na no nas nos ela ele elas eles eu nos voce voces depois entao tambem ontem hoje amanha agora logo ja ainda ai dai por para com isso isto alem quem alguem todos todo toda equipe gente pessoal".split(" "),
);

/** Quem é o sujeito do compromisso ("... a Ana vai enviar"): nome da equipe ou palavra com maiúscula. */
function subjectName(subject: string, people: Person[]) {
  const words = subject.trim().split(/\s+/).slice(-4).filter(Boolean);
  // Nome da equipe (com até 3 palavras), do fim para o começo.
  for (let size = 3; size >= 1; size -= 1) {
    for (let start = words.length - size; start >= 0; start -= 1) {
      const chunk = words.slice(start, start + size).join(" ").replace(/[^\p{L}\s]/gu, "");
      if (/^\p{Lu}/u.test(chunk) && !NOT_NAMES.has(fold(chunk))) {
        const user = matchUser(chunk, people);
        if (user) return user.name;
      }
    }
  }
  const capital = words
    .map((word) => word.replace(/[^\p{L}]/gu, ""))
    .filter((word) => /^\p{Lu}\p{Ll}+$/u.test(word) && !NOT_NAMES.has(fold(word)));
  return capital.length ? capital[capital.length - 1] : "";
}

interface Person {
  _id: string;
  name: string;
}

interface Candidate {
  demand: ExtractedDemand;
  order: number;
}

const LEVEL_RANK: Record<DemandConfidence, number> = { baixa: 0, media: 1, alta: 2 };

/** Ponto de partida: HTML do editor vira Markdown simples (itens de lista e checklist). */
function toLines(content: string) {
  const html = String(content || "")
    .replace(/<li[^>]*data-checked="true"[^>]*>/gi, "\n- [x] ")
    .replace(/<li[^>]*data-checked="false"[^>]*>/gi, "\n- [ ] ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<h[1-6][^>]*>/gi, "\n# ");
  return noteToPlainText(html)
    .normalize("NFC")
    .split("\n")
    .map((line) =>
      line
        .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__|~~|`)/g, "")
        .replace(/\s+$/, ""),
    );
}

/** Tira do texto os trechos que casam com a regra (procurada no texto sem acento). */
function cut(text: string, re: RegExp) {
  const found = fold(text).match(re);
  if (!found || found.index === undefined) return { text, match: null as RegExpMatchArray | null };
  return { text: `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`, match: found };
}

function cleanTitle(text: string) {
  let title = text
    .replace(/\(\s*[,;]?\s*\)|\[\s*\]/g, " ")
    .replace(/\s+([,;:.!?)])/g, "$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s{2,}/g, " ")
    .trim();
  for (let i = 0; i < 4; i += 1) {
    const before = title;
    title = title
      .replace(/^[\s,;:.\-–—)]+/, "")
      .replace(/[\s,;:\-–—(]+$/, "")
      .replace(/\s+\((?:[^)]*)$/, "")
      .replace(/[.!]+$/, "");
    const folded = fold(title);
    const tail = folded.match(/\s+(?:ate|para|pra|no|na|em|de|com|e|o|a|os|as|dia|prazo|resp|responsavel|ate o dia)$/);
    if (tail?.index !== undefined) title = title.slice(0, tail.index);
    if (title === before) break;
  }
  if (title.length > 120) title = `${title.slice(0, 117).replace(/\s+\S*$/, "")}…`;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function personName(raw: string, people: Person[]) {
  const name = raw.replace(/[._-]+/g, " ").trim();
  if (!name) return "";
  const user = matchUser(name, people);
  if (user) return user.name;
  return name.replace(/(^|\s)(\p{L})/gu, (_all, space: string, letter: string) => space + letter.toUpperCase());
}

/** Analisa um trecho (item de lista ou frase); devolve a demanda ou nada. */
function analyze(
  raw: string,
  info: { bullet: boolean; strong: boolean; section: boolean; owner: string },
  people: Person[],
  today: { date: string; weekday: number },
): ExtractedDemand | null {
  const context = raw.trim().replace(/^\s*(?:[-*+•]\s+)?(?:\[[ xX]\]\s*)?/, "").slice(0, 1000);
  let text = raw.trim();
  let responsible = info.owner;
  let mention = false;

  // Responsável explícito: "responsável: Ana", "resp.: Ana"
  const resp = text.match(/\(?\s*\b(?:respons[aá]vel|resp\.?)\s*[:\-–]\s*(@?[\p{L}.]+(?:\s+[A-ZÀ-Ý][\p{L}]+){0,2})\s*\)?/iu);
  if (resp?.index !== undefined) {
    responsible = personName(resp[1].replace(/^@/, ""), people);
    text = `${text.slice(0, resp.index)} ${text.slice(resp.index + resp[0].length)}`;
  }
  // Menções "@ana"
  const mentions = [...text.matchAll(/(^|[\s(,])@([\p{L}][\p{L}\d._-]*)/gu)];
  if (mentions.length) {
    mention = true;
    if (!responsible) responsible = personName(mentions[0][2], people);
    text = text.replace(/(^|[\s(,])@([\p{L}][\p{L}\d._-]*)/gu, "$1");
  }
  // "Ana: enviar o roteiro" / "Ana - enviar o roteiro" (só se for alguém da equipe)
  const prefix = text.match(new RegExp(`^${NAME.source}\\s*[:\\-–—]\\s+(.+)$`, "u"));
  if (prefix) {
    const user = matchUser(prefix[1], people);
    if (user) {
      if (!responsible) responsible = user.name;
      text = prefix[2];
    }
  }

  // Data e prioridade (tiradas do título)
  let dueDate = "";
  for (const rule of DATE_RULES) {
    const result = cut(text, rule.re);
    if (result.match) {
      dueDate = rule.resolve(result.match, today);
      text = result.text;
      break;
    }
  }
  let priority: DemandPriority = "media";
  for (const [re, level] of [
    [HIGH, "alta"],
    [LOW, "baixa"],
    [MEDIUM, "media"],
  ] as const) {
    const result = cut(text, re);
    if (result.match) {
      if (priority === "media") priority = level;
      text = result.text;
    }
  }
  if (priority === "media" && dueDate && dueDate <= addDays(today.date, 1)) priority = "alta";

  // Compromisso: "Ana vai enviar", "Bruno ficou de revisar", "precisamos agendar"
  let commitment = false;
  const folded = fold(text);
  for (const match of folded.matchAll(COMMIT)) {
    const verb = match[1];
    if (!isInfinitive(verb)) continue;
    const before = folded.slice(0, match.index);
    if (/\b(?:nao|ninguem|nunca|jamais|nem)\s+(?:\S+\s+)?$/.test(before)) continue;
    // Só a frase em que o compromisso aparece.
    const verbAt = match.index! + match[0].length - verb.length;
    const subjectText = text.slice(0, match.index).split(/[.;!?]\s+|,\s+(?=[A-ZÀ-Ý])/).pop() || "";
    if (!responsible) responsible = subjectName(subjectText, people);
    text = text.slice(verbAt);
    commitment = true;
    break;
  }

  // "com a Ana", "— Ana", "(Ana)" no fim: só nomes da equipe
  if (!responsible) {
    const tail = text.match(new RegExp(`(?:\\bcom\\s+(?:[oa]\\s+)?|[–—-]\\s*|\\(\\s*)${NAME.source}\\s*\\)?\\s*[.,;]?\\s*$`, "u"));
    const user = tail ? matchUser(tail[1], people) : undefined;
    if (tail?.index !== undefined && user) {
      responsible = user.name;
      text = text.slice(0, tail.index);
    } else {
      const withName = text.match(new RegExp(`\\bcom\\s+(?:[oa]\\s+)?${NAME.source}`, "u"));
      const other = withName ? matchUser(withName[1], people) : undefined;
      if (other) responsible = other.name;
    }
  }

  const verbLed = startsWithVerb(fold(text.trim().replace(/^[^\p{L}]+/u, "")));
  // Frase solta com verbo de ligação ("Fazer vídeo é a prioridade") é comentário, não ordem.
  const statement = /(?:^|\s)(?:é|foi|era|será|está|estava|seria|são|foram)(?=\s|$)/iu.test(text);
  // Sob "Próximos passos", item sem verbo que já fala no passado ("Ajuste de cor aprovado") é registro, não demanda.
  if (info.section && !verbLed && !commitment && /\b(?:aprovad|feit|concluid|entregu|enviad|finalizad|resolvid|definid|fechad|decidid)[oa]s?\b/.test(fold(text))) return null;
  let confidence: DemandConfidence;
  if (info.strong) confidence = "alta";
  else if (commitment || (info.bullet && verbLed)) confidence = "media";
  else if (verbLed && !statement && raw.trim().length <= 120 && !raw.trim().endsWith("?")) confidence = "baixa";
  else if (mention) confidence = "baixa";
  else return null;

  const title = cleanTitle(text);
  if (title.replace(/[^\p{L}\d]/gu, "").length < 3) return null;
  return { title, context, responsible, dueDate, priority, confidence };
}

const STOP = new Set(["o", "a", "os", "as", "de", "do", "da", "dos", "das", "para", "pra", "com", "e", "um", "uma", "no", "na", "em", "ao"]);
const tokens = (title: string) => new Set(fold(title).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((word) => word && !STOP.has(word)));

function similar(a: Set<string>, b: Set<string>) {
  const common = [...a].filter((word) => b.has(word)).length;
  const union = new Set([...a, ...b]).size;
  if (!union) return true;
  if (common / union >= 0.8) return true;
  const small = Math.min(a.size, b.size);
  return small >= 3 && common === small;
}

/** Junta repetições (fica a de maior confiança, completando responsável e prazo). */
function dedupe(list: Candidate[]) {
  const kept: { demand: ExtractedDemand; keys: Set<string>; order: number }[] = [];
  for (const item of list) {
    const keys = tokens(item.demand.title);
    const twin = kept.find((other) => similar(other.keys, keys));
    if (!twin) {
      kept.push({ demand: item.demand, keys, order: item.order });
      continue;
    }
    const [best, rest] = LEVEL_RANK[item.demand.confidence] > LEVEL_RANK[twin.demand.confidence] ? [item.demand, twin.demand] : [twin.demand, item.demand];
    twin.demand = {
      ...best,
      responsible: best.responsible || rest.responsible,
      dueDate: best.dueDate || rest.dueDate,
      priority: best.priority !== "media" ? best.priority : rest.priority,
    };
  }
  return kept.sort((a, b) => a.order - b.order).map((item) => item.demand);
}

/** Até quantas demandas uma leitura devolve. */
const MAX_DEMANDS = 100;

/** Demandas da ata sem IA. Mesmo formato da leitura com o Claude. */
export function extractDemandsLocal(input: Pick<ExtractInput, "content" | "people" | "now">): ExtractedDemand[] {
  const now = input.now || new Date();
  const today = localParts(now.getTime());
  const people: Person[] = input.people.map((name) => ({ _id: name, name }));
  const found: Candidate[] = [];
  // Seção de ações ("Próximos passos") e dono do bloco ("Ana:" sozinho numa linha).
  let actionSection = false;
  let owner = "";

  toLines(input.content).forEach((line, index) => {
    if (!line.trim()) return;
    const folded = fold(line);

    // Títulos: "## Próximos passos", "Próximos passos:", "**Encaminhamentos**" (já sem **)
    const heading = folded.match(/^\s*#{1,6}\s+(.+)$/) || (!BULLET.test(line) && !CHECKBOX.test(line) ? folded.match(/^\s*([^:]{2,50}):\s*$/) : null);
    if (heading) {
      const label = heading[1].trim().replace(/[:\s]+$/, "");
      const offset = folded.indexOf(heading[1]);
      const user = matchUser(line.slice(offset, offset + heading[1].length).replace(/[:\s]+$/, ""), people);
      if (user) {
        owner = user.name;
        return;
      }
      actionSection = SECTION.test(label);
      owner = "";
      return;
    }

    let rest = line;
    let strong = actionSection;
    let bullet = false;
    let explicit = false;

    const box = fold(rest).match(CHECKBOX);
    if (box) {
      if (box[1] === "x" || box[3]) return; // já feito
      strong = true;
      explicit = true;
      bullet = true;
      rest = rest.slice(box[0].length);
    } else {
      const mark = fold(rest).match(BULLET);
      if (mark) {
        bullet = true;
        rest = rest.slice(mark[0].length);
        const inner = fold(rest).match(CHECKBOX);
        if (inner) {
          if (inner[1] === "x" || inner[3]) return;
          strong = true;
          explicit = true;
          rest = rest.slice(inner[0].length);
        }
      } else if (/^\s*#/.test(line)) return;
    }
    if (DONE.test(fold(rest))) return;

    const marker = fold(rest).match(MARKER) || (/^\s*TODO\b[:\s-]*/.test(rest) ? rest.match(/^\s*TODO\b[:\s-]*/) : null);
    if (marker) {
      strong = true;
      explicit = true;
      rest = rest.slice(marker[0].length);
    }
    if (!rest.trim()) return;

    // Item de lista é uma demanda só; texto corrido vai frase por frase.
    const pieces = bullet || strong ? [rest] : rest.split(/(?<=[.!?;])\s+(?=[A-ZÀ-Ý@"“])/u);
    pieces.forEach((piece) => {
      const demand = analyze(piece, { bullet, strong, section: actionSection && !explicit, owner: bullet || strong ? owner : "" }, people, today);
      if (demand) found.push({ demand, order: index });
    });
  });

  return dedupe(found).slice(0, MAX_DEMANDS);
}

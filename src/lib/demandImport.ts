/*
 * Importar demandas de planilha para um projeto (CSV, Excel .xlsx ou link do Google Planilhas).
 *
 * O servidor lê o arquivo (ou baixa o CSV do Google), devolve a tabela com as colunas
 * reconhecidas e, na prévia e na importação, valida cada linha: título, descrição, prazo,
 * responsável (nome ou e-mail), etapa do projeto (nome ou número), etapas da demanda
 * separadas por ";", link do briefing, link dos vídeos e link da entrega final (http/https) e,
 * opcionalmente, o modelo de demanda de cada linha (coluna "Modelo").
 */
import { liftLegacyLinks } from "./taskFields";
import { inflateRawSync } from "node:zlib";

/** Máximo de linhas por importação. */
export const DEMAND_IMPORT_MAX_ROWS = 500;
/** Tamanho máximo do arquivo/planilha (5 MB). */
export const DEMAND_IMPORT_MAX_BYTES = 5 * 1024 * 1024;

export const DEMAND_IMPORT_FIELDS = ["title", "notes", "dueDate", "owner", "phase", "steps", "briefingUrl", "videosUrl", "finalUrl", "template"] as const;
export type DemandImportField = (typeof DEMAND_IMPORT_FIELDS)[number];
export type DemandImportMapping = Record<DemandImportField, number>;

/** Nomes de cabeçalho reconhecidos (sem acento, minúsculas). */
const ALIASES: Record<DemandImportField, string[]> = {
  title: ["titulo", "título", "demanda", "nome", "tarefa", "atividade", "title", "nome da demanda", "titulo da demanda"],
  notes: ["descricao", "observacoes", "observacao", "obs", "detalhes", "notas", "description", "notes"],
  dueDate: ["prazo", "data", "entrega", "data de entrega", "prazo de entrega", "vencimento", "due date", "deadline"],
  owner: ["responsavel", "responsaveis", "dono", "e-mail", "email", "pessoa", "owner", "assignee", "quem"],
  phase: ["etapa", "fase", "etapa do projeto", "fase do projeto", "coluna", "phase", "stage"],
  steps: ["etapas da demanda", "checklist", "etapas", "subtarefas", "passos", "steps", "itens"],
  briefingUrl: ["link do briefing", "links do briefing", "link briefing", "briefing", "url do briefing", "briefing url", "briefing link"],
  videosUrl: ["link dos videos", "links dos videos", "link do video", "link de video", "link dos video", "videos", "video", "url dos videos", "video url", "videos link"],
  finalUrl: [
    "link da entrega final",
    "links da entrega final",
    "link entrega final",
    "link de entrega final",
    "link da entrega",
    "link de entrega",
    "link entrega",
    "entrega final",
    "url da entrega final",
    "url da entrega",
    "final delivery",
    "delivery link",
  ],
  template: ["modelo", "modelo da demanda", "modelo de demanda", "cartao modelo", "demanda modelo", "template"],
};

/** Campos extras gravados na demanda como "Campos adicionados" (aparecem como links clicáveis). */
export const DEMAND_IMPORT_LINK_LABELS = { briefingUrl: "Link do briefing", videosUrl: "Link dos vídeos", finalUrl: "Link da entrega final" } as const;
export const DEMAND_IMPORT_LINK_FIELDS = ["briefingUrl", "videosUrl", "finalUrl"] as const;

export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/* ---------- Leitura: CSV ---------- */

export interface TableRow {
  /** Linha na planilha (para o usuário achar). */
  line: number;
  cells: string[];
}

/** Texto do arquivo: UTF-8, ou Latin-1/Windows-1252 (CSV salvo pelo Excel em português). */
export function decodeText(buffer: Buffer): string {
  const utf8 = buffer.toString("utf8");
  return (utf8.includes("�") ? buffer.toString("latin1") : utf8).replace(/^﻿/, "");
}

/** Separador mais provável (; , ou tab): o que mais aparece fora de aspas nas primeiras linhas. */
function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((item) => item.trim()).slice(0, 10);
  let best = ",";
  let bestCount = 0;
  for (const candidate of [";", ",", "\t"]) {
    for (const line of lines) {
      let count = 0;
      let quoted = false;
      for (const char of line) {
        if (char === '"') quoted = !quoted;
        else if (!quoted && char === candidate) count += 1;
      }
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
  }
  return best;
}

/** CSV em linhas e células (aspas, aspas duplas escapadas e quebras de linha dentro de aspas). */
export function parseCsv(text: string): TableRow[] {
  const delimiter = detectDelimiter(text);
  const rows: TableRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else {
        if (char === "\n") line += 1;
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (char === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      cells.push(cell);
      rows.push({ cells, line: rowLine });
      cells = [];
      cell = "";
      line += 1;
      rowLine = line;
    } else cell += char;
  }
  if (cell || cells.length) {
    cells.push(cell);
    rows.push({ cells, line: rowLine });
  }
  return rows.map((row) => ({ ...row, cells: row.cells.map((item) => item.trim()) })).filter((row) => row.cells.some(Boolean));
}

/* ---------- Leitura: Excel (.xlsx) ---------- */

/** Arquivos de um .zip (só os nomes pedidos), com limite de tamanho descompactado. */
export function unzip(buffer: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Arquivo Excel inválido.");
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Arquivo Excel inválido.");
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (!wanted(name)) continue;
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw new Error("Arquivo Excel inválido.");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + compressed);
    if (method === 0) files.set(name, Buffer.from(data));
    else if (method === 8) files.set(name, inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 }));
  }
  return files;
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Texto de um nó com <t> (texto simples ou rico); ignora a fonética (<rPh>). */
function xmlText(fragment: string): string {
  const clean = fragment.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
  let out = "";
  for (const match of clean.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)) out += match[1];
  return decodeXml(out);
}

function attr(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match ? decodeXml(match[1]) : "";
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() || "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Número de série do Excel (dias desde 30/12/1899) em AAAA-MM-DD. */
export function excelSerialToDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return "";
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000).toISOString().slice(0, 10);
}

/** Formatos de data embutidos do Excel (sem os só de hora). */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** Índices de estilo (atributo `s` da célula) que são datas. */
function dateStyles(stylesXml: string): Set<number> {
  const custom = new Map<number, string>();
  for (const match of stylesXml.matchAll(/<(?:\w+:)?numFmt\b([^>]*)\/?>/g)) custom.set(Number(attr(match[1], "numFmtId")), attr(match[1], "formatCode"));
  const isDate = (id: number) => {
    if (BUILTIN_DATE_FORMATS.has(id)) return true;
    const code = custom.get(id);
    if (!code) return false;
    const plain = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").toLowerCase();
    return /[dy]/.test(plain);
  };
  const result = new Set<number>();
  const xfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml)?.[1] || "";
  let index = 0;
  for (const match of xfs.matchAll(/<(?:\w+:)?xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)) {
    if (isDate(Number(attr(match[1], "numFmtId")))) result.add(index);
    index += 1;
  }
  return result;
}

/** Primeira aba de um .xlsx em linhas e células (datas viram AAAA-MM-DD). */
export function readXlsx(buffer: Buffer): TableRow[] {
  const files = unzip(buffer, (name) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(name));
  const workbook = files.get("xl/workbook.xml")?.toString("utf8") || "";
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  const firstSheet = /<(?:\w+:)?sheet\b([^>]*)\/?>/.exec(workbook);
  const relId = firstSheet ? attr(firstSheet[1], "r:id") : "";
  let target = "";
  for (const match of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    if (attr(match[1], "Id") === relId) target = attr(match[1], "Target");
  }
  const sheetPath = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`) : "";
  const sheetName = files.has(sheetPath) ? sheetPath : [...files.keys()].filter((name) => name.startsWith("xl/worksheets/")).sort()[0];
  const sheet = sheetName ? files.get(sheetName)?.toString("utf8") : "";
  if (!sheet) throw new Error("Não encontramos nenhuma aba nessa planilha.");

  const shared: string[] = [];
  const sharedXml = files.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  for (const match of sharedXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)) shared.push(xmlText(match[1]));
  const dates = dateStyles(files.get("xl/styles.xml")?.toString("utf8") || "");

  const rows: TableRow[] = [];
  let lastRow = 0;
  for (const rowMatch of sheet.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const line = Number(attr(rowMatch[1], "r")) || lastRow + 1;
    lastRow = line;
    const cells: string[] = [];
    let nextColumn = 0;
    for (const cellMatch of (rowMatch[2] || "").matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || "";
      const ref = attr(attrs, "r");
      const column = ref ? columnIndex(ref) : nextColumn;
      nextColumn = column + 1;
      const type = attr(attrs, "t");
      const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") value = xmlText(inner);
      else if (type === "b") value = raw === "1" ? "VERDADEIRO" : "FALSO";
      else if (raw !== undefined) {
        value = decodeXml(raw);
        const style = Number(attr(attrs, "s"));
        if (type !== "str" && type !== "e" && dates.has(style) && value) value = excelSerialToDate(Number(value)) || value;
      }
      while (cells.length < column) cells.push("");
      cells[column] = value.trim();
    }
    if (cells.some(Boolean)) rows.push({ line, cells });
  }
  return rows;
}

/** Lê o arquivo enviado (CSV/TSV/TXT ou XLSX). */
export function readTableFile(fileName: string, buffer: Buffer): TableRow[] {
  if (/\.(xls|ods|numbers)$/i.test(fileName)) throw new Error("Formato não suportado: salve a planilha como .xlsx ou .csv.");
  const isZip = buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
  if (/\.xlsx$/i.test(fileName) || isZip) return readXlsx(buffer);
  return parseCsv(decodeText(buffer));
}

/* ---------- Google Planilhas ---------- */

/**
 * Link de uma planilha do Google → link de exportação em CSV da aba indicada (gid).
 * Aceita o link de edição/compartilhamento e o de "publicar na Web". Devolve "" se não for do Google.
 */
export function googleSheetCsvUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return "";
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com") return "";
  // Sem gid no link, o Google exporta a primeira aba (o gid dela nem sempre é 0).
  const gid = /^\d+$/.test(url.searchParams.get("gid") || "") ? url.searchParams.get("gid")! : /gid=(\d+)/.exec(url.hash)?.[1] || "";
  const tab = gid ? `&gid=${gid}` : "";
  const published = /^\/spreadsheets\/d\/e\/([\w-]+)/.exec(url.pathname);
  if (published) return `https://docs.google.com/spreadsheets/d/e/${published[1]}/pub?output=csv${tab}`;
  const id = /^\/spreadsheets\/d\/([\w-]{20,})/.exec(url.pathname)?.[1];
  if (!id) return "";
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${tab}`;
}

/* ---------- Colunas ---------- */

/** Coluna de cada campo pelo nome do cabeçalho (nomes exatos primeiro, depois o mais parecido). */
export function detectDemandMapping(headers: string[]): DemandImportMapping {
  const mapping = Object.fromEntries(DEMAND_IMPORT_FIELDS.map((field) => [field, -1])) as DemandImportMapping;
  const folded = headers.map(fold);
  const used = new Set<number>();
  // "Etapas da demanda" antes de "Etapa" (o nome mais específico ganha).
  // Links antes de Descrição/Título (ex.: "Link do briefing" não é a descrição).
  // "Link da entrega final" antes do Prazo ("entrega" sozinho é prazo).
  const order: DemandImportField[] = ["steps", "briefingUrl", "videosUrl", "finalUrl", "template", "title", "notes", "dueDate", "owner", "phase"];
  for (const field of order) {
    const aliases = ALIASES[field].map(fold);
    const index = folded.findIndex((header, i) => !used.has(i) && aliases.includes(header));
    if (index >= 0) {
      mapping[field] = index;
      used.add(index);
    }
  }
  folded.forEach((header, index) => {
    if (used.has(index) || !header) return;
    let best: { field: DemandImportField; size: number } | null = null;
    for (const field of order) {
      if (mapping[field] >= 0) continue;
      for (const alias of ALIASES[field].map(fold)) {
        if (alias.length > 3 && header.includes(alias) && (!best || alias.length > best.size)) best = { field, size: alias.length };
      }
    }
    if (best) {
      mapping[best.field] = index;
      used.add(index);
    }
  });
  return mapping;
}

/** Cabeçalho: a primeira das 10 primeiras linhas em que reconhecemos o título (senão, a primeira). */
export function splitHeader(rows: TableRow[]) {
  let headerIndex = rows.slice(0, 10).findIndex((row) => detectDemandMapping(row.cells).title >= 0);
  if (headerIndex < 0) headerIndex = 0;
  const headers = (rows[headerIndex]?.cells || []).map((header, index) => header || `Coluna ${index + 1}`);
  return { headers, body: rows.slice(headerIndex + 1), mapping: detectDemandMapping(rows[headerIndex]?.cells || []) };
}

/** Mapeamento enviado pelo navegador: só índices válidos e sem repetir coluna. */
export function sanitizeMapping(value: unknown, columns: number): DemandImportMapping {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const used = new Set<number>();
  const mapping = {} as DemandImportMapping;
  for (const field of DEMAND_IMPORT_FIELDS) {
    const index = Math.round(Number(raw[field]));
    const ok = Number.isInteger(index) && index >= 0 && index < columns && !used.has(index);
    mapping[field] = ok ? index : -1;
    if (ok) used.add(index);
  }
  return mapping;
}

/* ---------- Validação das linhas ---------- */

/** Prazo: dd/mm/aaaa, dd/mm/aa, dd-mm-aaaa, aaaa-mm-dd ou número de série do Excel. */
export function parseImportDate(value: string): { date: string; error?: string } {
  const text = value.trim();
  if (!text) return { date: "" };
  let year = 0;
  let month = 0;
  let day = 0;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(text);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(text))) {
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (year < 100) year += 2000;
  } else if (/^\d{4,6}(?:[.,]\d+)?$/.test(text)) {
    const date = excelSerialToDate(Number(text.replace(",", ".")));
    return date ? { date } : { date: "", error: `Prazo inválido: "${text}"` };
  } else return { date: "", error: `Prazo inválido: "${text}" (use dd/mm/aaaa)` };
  const check = new Date(Date.UTC(year, month - 1, day));
  if (month < 1 || month > 12 || check.getUTCDate() !== day || year < 2000 || year > 2100) return { date: "", error: `Prazo inválido: "${text}"` };
  return { date: check.toISOString().slice(0, 10) };
}

export interface ImportPerson {
  _id: string;
  name: string;
  email?: string;
}

export interface ImportPhase {
  _id: string;
  name: string;
}

/** Link opcional: vazio ou http(s) válido (até 2000 caracteres). */
export function parseImportLink(value: string, label: string): { url: string; error?: string } {
  const text = value.trim();
  if (!text) return { url: "" };
  const candidate = /^www\./i.test(text) ? `https://${text}` : text;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { url: "", error: `${label} inválido: "${text.slice(0, 60)}" (use http:// ou https://)` };
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname || /\s/.test(candidate)) {
    return { url: "", error: `${label} inválido: "${text.slice(0, 60)}" (use http:// ou https://)` };
  }
  if (candidate.length > 2000) return { url: "", error: `${label} muito longo (máximo 2000 caracteres)` };
  return { url: candidate };
}

/** Pessoa pelo e-mail, nome completo ou, se for única, pelo primeiro nome / começo do nome. */
export function matchPerson(value: string, people: ImportPerson[]): ImportPerson | null {
  const key = fold(value);
  if (!key) return null;
  const byEmail = people.find((person) => person.email && fold(person.email) === key);
  if (byEmail) return byEmail;
  const exact = people.filter((person) => fold(person.name) === key);
  if (exact.length === 1) return exact[0];
  const partial = people.filter((person) => {
    const name = fold(person.name);
    return name.startsWith(`${key} `) || name.split(" ")[0] === key;
  });
  return partial.length === 1 ? partial[0] : null;
}

/** Etapa do projeto pelo nome ("Edição"), pelo número ("2") ou pelos dois ("2. Aprovação interna"). */
export function matchPhase(value: string, phases: ImportPhase[]): ImportPhase | null {
  const key = fold(value);
  if (!key) return null;
  const exact = phases.find((phase) => fold(phase.name) === key);
  if (exact) return exact;
  const numbered = /^(\d{1,2})(?:\s*[.)\-:]\s*(.*))?$/.exec(key);
  if (numbered) {
    const byIndex = phases[Number(numbered[1]) - 1];
    if (byIndex && (!numbered[2] || fold(byIndex.name) === numbered[2])) return byIndex;
    if (numbered[2]) return phases.find((phase) => fold(phase.name) === numbered[2]) || null;
  }
  return null;
}

/** "Roteiro; Gravação; Edição" → etapas da demanda (também aceita uma por linha). */
export function splitSteps(value: string): string[] {
  return value
    .split(/[;\n]/)
    .map((item) => item.trim().replace(/^[-•*]\s*/, ""))
    .filter(Boolean)
    .map((item) => item.slice(0, 300))
    .slice(0, 100);
}

export interface DemandImportRow {
  line: number;
  title: string;
  notes: string;
  dueDate: string;
  ownerId: string;
  ownerName: string;
  /** Demais responsáveis ("Lai e Ícaro" → Lai responsável, Ícaro na equipe da demanda). */
  assigneeIds: string[];
  phaseId: string;
  phaseName: string;
  steps: string[];
  briefingUrl: string;
  videosUrl: string;
  finalUrl: string;
  /** Modelo de demanda aplicado (o padrão da importação ou o da coluna "Modelo"). */
  templateId: string;
  templateName: string;
  /** As etapas vieram do modelo (a linha não tinha "Etapas da demanda"). */
  stepsFromTemplate: boolean;
  /** Marcada para importar (seleção da prévia). */
  selected: boolean;
  errors: string[];
}

/** Modelo de demanda que a importação pode aplicar (demanda salva como modelo ou demanda de um modelo de cartão). */
export interface ImportTemplate {
  id: string;
  /** Nome exibido ("Reels" ou "Reels · Modelo Mensal"). */
  name: string;
  /** Nomes aceitos na coluna "Modelo" (título da demanda, nome exibido...). */
  keys: string[];
  source: "demand" | "card";
  notes: string;
  type: string;
  deliveryType: string;
  format: string;
  materialsUrl: string;
  referenceUrl: string;
  customFields: { label: string; value: string }[];
  attachments: { name: string; url: string }[];
  useStandardCard: boolean;
  steps: string[];
}

/** Modelo pelo nome escrito na planilha (sem acento/caixa); demandas-modelo antes das de cartão. */
export function matchTemplate(value: string, templates: ImportTemplate[]): ImportTemplate | null {
  const key = fold(value);
  if (!key) return null;
  return templates.find((template) => [template.name, ...template.keys].some((name) => fold(name) === key)) || null;
}

/**
 * Campos da demanda criada: o modelo (descrição, tipo, cartão, campos e etapas) com os valores
 * da linha por cima. Etapas da demanda na linha SUBSTITUEM as do modelo; links da planilha
 * substituem o campo de mesmo nome do modelo. Nunca vira modelo (isTemplate: false).
 */
export function importedTaskFields(row: DemandImportRow, template: ImportTemplate | null, defaults: { deliveryType: string; format: string }) {
  // Links da planilha vão para os links fixos da demanda (briefing, vídeos, vídeo final); os campos
  // extras de link do modelo também (a planilha tem preferência).
  const fromTemplate = liftLegacyLinks({}, (template?.customFields || []).map((field) => ({ label: field.label, value: field.value })));
  const lifted = {
    links: {
      ...fromTemplate.links,
      ...(row.briefingUrl ? { briefingUrl: row.briefingUrl } : {}),
      ...(row.videosUrl ? { videosUrl: row.videosUrl } : {}),
      ...(row.finalUrl ? { finalUrl: row.finalUrl } : {}),
    },
  };
  const customFields = fromTemplate.customFields;
  return {
    title: row.title,
    notes: row.notes || template?.notes || "",
    type: template?.type || "",
    dueDate: row.dueDate,
    deliveryType: template?.deliveryType || defaults.deliveryType || "",
    format: template?.format || defaults.format || "",
    materialsUrl: template?.materialsUrl || "",
    referenceUrl: template?.referenceUrl || "",
    customFields,
    ...lifted.links,
    attachments: (template?.attachments || []).map((file) => ({ name: file.name, url: file.url })),
    useStandardCard: template ? template.useStandardCard !== false : true,
    steps: row.steps.map((text) => ({ text, done: false })),
    isTemplate: false,
  };
}

/** "Lai e Ícaro", "Lai, Ícaro", "Lai / Ícaro" → ["Lai", "Ícaro"]. */
export function splitPeople(value: string): string[] {
  return value
    .split(/\s*(?:[,;/&+]|\s+e\s+)\s*/i)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/** Chave para comparar títulos (sem acento, caixa e espaços extras). */
export function titleKey(value: string): string {
  return fold(value).replace(/\s+/g, " ").trim();
}

/**
 * Valida as linhas com o mapeamento escolhido. Responsável vazio = quem importa; etapa vazia = sem etapa.
 * Títulos que já existem no projeto (`existingTitles`) ou repetidos na planilha não são criados de novo.
 */
export function normalizeDemandRows(
  rows: TableRow[],
  mapping: DemandImportMapping,
  people: ImportPerson[],
  phases: ImportPhase[],
  existingTitles: Iterable<string> = [],
  options: {
    templates?: ImportTemplate[];
    /** Modelo aplicado a todas as linhas (a coluna "Modelo" de cada linha tem preferência). */
    defaultTemplateId?: string;
    /** Linhas marcadas para importar (null = todas). Títulos repetidos só contam entre as marcadas. */
    selected?: Set<number> | null;
  } = {},
): DemandImportRow[] {
  const existing = new Set([...existingTitles].map(titleKey));
  const seen = new Set<string>();
  const templates = options.templates || [];
  const fallback = options.defaultTemplateId ? templates.find((template) => template.id === options.defaultTemplateId) || null : null;
  const cell = (row: TableRow, field: DemandImportField) => (mapping[field] >= 0 ? String(row.cells[mapping[field]] ?? "").trim() : "");
  return rows.map((row) => {
    const errors: string[] = [];
    const selected = !options.selected || options.selected.has(row.line);
    const title = cell(row, "title").replace(/\s+/g, " ").slice(0, 200);
    if (!title) errors.push("Sem título");
    const key = titleKey(title);
    if (key && existing.has(key)) errors.push("Já existe uma demanda com este título no projeto (não será criada de novo)");
    else if (key && selected && seen.has(key)) errors.push("Título repetido na planilha (só a primeira linha marcada será criada)");
    if (key && selected) seen.add(key);
    const due = parseImportDate(cell(row, "dueDate"));
    if (due.error) errors.push(due.error);
    const ownerText = cell(row, "owner");
    // Nome completo primeiro (pode conter " e "); senão, vários nomes separados.
    const whole = ownerText ? matchPerson(ownerText, people) : null;
    const names = whole ? [] : splitPeople(ownerText);
    const found: ImportPerson[] = whole ? [whole] : [];
    for (const name of names) {
      const person = matchPerson(name, people);
      if (!person) errors.push(`Responsável não encontrado: "${name}"`);
      else if (!found.some((item) => item._id === person._id)) found.push(person);
    }
    const owner = found[0] || null;
    const phaseText = cell(row, "phase");
    const phase = phaseText ? matchPhase(phaseText, phases) : null;
    if (phaseText && !phase) errors.push(`Etapa não existe no projeto: "${phaseText}"`);
    const briefing = parseImportLink(cell(row, "briefingUrl"), "Link do briefing");
    if (briefing.error) errors.push(briefing.error);
    const videos = parseImportLink(cell(row, "videosUrl"), "Link dos vídeos");
    if (videos.error) errors.push(videos.error);
    const final = parseImportLink(cell(row, "finalUrl"), "Link da entrega final");
    if (final.error) errors.push(final.error);
    const templateText = cell(row, "template");
    const rowTemplate = templateText ? matchTemplate(templateText, templates) : null;
    if (templateText && !rowTemplate) errors.push(`Modelo não encontrado: "${templateText.slice(0, 60)}"`);
    const template = rowTemplate || (templateText ? null : fallback);
    const ownSteps = splitSteps(cell(row, "steps"));
    const stepsFromTemplate = !ownSteps.length && Boolean(template?.steps.length);
    return {
      line: row.line,
      title,
      notes: cell(row, "notes").slice(0, 5000),
      dueDate: due.date,
      ownerId: owner?._id || "",
      ownerName: found.map((person) => person.name).join(", "),
      assigneeIds: found.slice(1).map((person) => person._id),
      phaseId: phase?._id || "",
      phaseName: phase?.name || "",
      steps: stepsFromTemplate ? [...template!.steps] : ownSteps,
      briefingUrl: briefing.url,
      videosUrl: videos.url,
      finalUrl: final.url,
      templateId: template?.id || "",
      templateName: template?.name || "",
      stepsFromTemplate,
      selected,
      errors,
    };
  });
}

/** Linhas que chegam do navegador ({ line, cells }), limpas. */
export function sanitizeTableRows(value: unknown): TableRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is { line?: unknown; cells?: unknown } => Boolean(item) && typeof item === "object")
    .map((item, index) => ({
      line: Number.isInteger(item.line) && Number(item.line) > 0 ? Number(item.line) : index + 2,
      cells: Array.isArray(item.cells) ? item.cells.slice(0, 50).map((cell) => (cell === null || cell === undefined ? "" : String(cell).slice(0, 5000))) : [],
    }));
}

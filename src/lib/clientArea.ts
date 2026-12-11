import crypto from "crypto";

/*
 * Regras da Área do cliente (/cliente/<token>): status, quem está com a vez,
 * o que precisa da atenção do cliente e o que pode ser feito em cada situação.
 * Funções puras (sem banco) para ficarem fáceis de testar.
 */

export const SCRIPT_STATUSES = ["aguardando", "alteracao", "elaboracao", "aprovado"] as const;
export type ScriptStatus = (typeof SCRIPT_STATUSES)[number];
/** Ordem da lista de roteiros: Aguardando você, Alteração pedida, Em elaboração, Aprovado. */
export const SCRIPT_ORDER: Record<ScriptStatus, number> = { aguardando: 0, alteracao: 1, elaboracao: 2, aprovado: 3 };

export const CHANGE_PARTS = ["geral", "gancho", "desenvolvimento", "prova", "chamada"] as const;
export type ChangePart = (typeof CHANGE_PARTS)[number];
export const CHANGE_PART_LABELS: Record<ChangePart, string> = {
  geral: "Geral",
  gancho: "Gancho",
  desenvolvimento: "Desenvolvimento",
  prova: "Prova",
  chamada: "Chamada final",
};

/** Status gravados. "Aguardando roteiros" é calculado (agendada/remarcada com roteiro pendente). */
export const RECORDING_STATUSES = ["agendada", "remarcada", "confirmada", "remarcacao_pedida", "realizada"] as const;
export type RecordingStatus = (typeof RECORDING_STATUSES)[number];
export type RecordingDisplayStatus = RecordingStatus | "aguardando_roteiros";

export const DELIVERY_STATUSES = ["revisar", "ajuste", "aprovado"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DECISION_STATUSES = ["alinhado", "conversar"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export const MEETING_TASK_OWNERS = ["clinica", "noma"] as const;
export type MeetingTaskOwner = (typeof MEETING_TASK_OWNERS)[number];
/** "aprovar_roteiros" se marca sozinha quando não há roteiro esperando o cliente. */
export const MEETING_TASK_KINDS = ["manual", "aprovar_roteiros"] as const;
export type MeetingTaskKind = (typeof MEETING_TASK_KINDS)[number];

export const VIDEO_STEPS = ["Roteiro", "Gravação", "Edição", "Revisão", "Entregue"] as const;
export type VideoTurn = "cliente" | "noma" | "concluido";

/* ------------------------------ Link ------------------------------ */

export const AREA_TOKEN_PATTERN = /^[A-Za-z0-9_-]{24,64}$/;

/** Token aleatório (32 caracteres base64url, 192 bits). */
export function newAreaToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export function isAreaToken(value: unknown): value is string {
  return typeof value === "string" && AREA_TOKEN_PATTERN.test(value);
}

/* ------------------------------ Roteiros ------------------------------ */

/** Só roteiro enviado ao cliente pode ser aprovado (em elaboração não). */
export function canApproveScript(status: ScriptStatus) {
  return status === "aguardando";
}

/** Pedir alteração: roteiro enviado ou com alteração já pedida (pode somar pedidos). */
export function canRequestScriptChange(status: ScriptStatus) {
  return status === "aguardando" || status === "alteracao";
}

export function validChangeRequest(part: unknown, text: unknown): { part: ChangePart; text: string } | null {
  const clean = typeof text === "string" ? text.trim().slice(0, 4000) : "";
  if (!clean) return null;
  const p = typeof part === "string" && (CHANGE_PARTS as readonly string[]).includes(part) ? (part as ChangePart) : "geral";
  return { part: p, text: clean };
}

export function sortScripts<T extends { status: ScriptStatus; updatedAt?: Date | string }>(list: T[]) {
  return [...list].sort(
    (a, b) => SCRIPT_ORDER[a.status] - SCRIPT_ORDER[b.status] || new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );
}

/* ------------------------------ Gravações ------------------------------ */

export interface RecordingScriptRef {
  id: string;
  code: string;
  title: string;
  status: ScriptStatus;
}

/**
 * Situação da gravação para o cliente. Regra principal: só confirma quando todos os
 * roteiros do dia estão aprovados; enquanto isso aparece "Aguardando roteiros".
 */
export function recordingState(status: RecordingStatus, scripts: RecordingScriptRef[]) {
  const pendingScripts = scripts.filter((script) => script.status !== "aprovado");
  const open = status === "agendada" || status === "remarcada";
  const displayStatus: RecordingDisplayStatus = open && pendingScripts.length ? "aguardando_roteiros" : status;
  return {
    displayStatus,
    pendingScripts,
    canConfirm: open && pendingScripts.length === 0,
    canReschedule: open || status === "confirmada",
    done: status === "realizada",
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

/** Pedido de remarcação: nova data obrigatória (hoje ou depois), horário e motivo opcionais. */
export function validRescheduleRequest(body: unknown, today: string): { date: string; time: string; reason: string } | string {
  const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const date = typeof data.date === "string" ? data.date.trim() : "";
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return "Escolha a nova data.";
  if (date < today) return "Escolha uma data a partir de hoje.";
  const time = typeof data.time === "string" ? data.time.trim() : "";
  if (time && !TIME_RE.test(time)) return "Horário inválido.";
  const reason = typeof data.reason === "string" ? data.reason.trim().slice(0, 1000) : "";
  return { date, time, reason };
}

/* ------------------------------ Entregas ------------------------------ */

/** Depois de aprovado ou em ajuste, não dá mais para comentar nem apagar comentários. */
export function deliveryOpen(status: DeliveryStatus) {
  return status === "revisar";
}

/** "Enviar ajustes" exige ao menos um comentário num momento do vídeo. */
export function canRequestDeliveryChanges(delivery: { status: DeliveryStatus; comments: unknown[] }) {
  return deliveryOpen(delivery.status) && delivery.comments.length > 0;
}

export function validTimecodeComment(seconds: unknown, text: unknown): { seconds: number; text: string } | null {
  const clean = typeof text === "string" ? text.trim().slice(0, 2000) : "";
  const value = typeof seconds === "number" ? seconds : Number(seconds);
  if (!clean || !Number.isFinite(value) || value < 0 || value > 86400) return null;
  return { seconds: Math.round(value * 10) / 10, text: clean };
}

export function formatTimecode(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/* ------------------------------ Atas ------------------------------ */

export interface MeetingTaskLike {
  owner: MeetingTaskOwner;
  kind: MeetingTaskKind;
  done: boolean;
}

/** O cliente só marca as tarefas dele (Clínica) que são manuais. */
export function clientCanToggleTask(task: MeetingTaskLike) {
  return task.owner === "clinica" && task.kind === "manual";
}

/** "Aprovar roteiros" se marca sozinha quando nenhum roteiro espera o cliente. */
export function meetingTaskDone(task: MeetingTaskLike, scriptsAwaitingClient: number) {
  return task.kind === "aprovar_roteiros" ? scriptsAwaitingClient === 0 : task.done;
}

/** Ata nova (não confirmada) ou com tarefa do cliente pendente conta como atenção. */
export function meetingPendingForClient(
  meeting: { published: boolean; acknowledgedAt?: Date | string | null; tasks: MeetingTaskLike[] },
  scriptsAwaitingClient: number,
) {
  if (!meeting.published) return 0;
  const tasks = meeting.tasks.filter((task) => task.owner === "clinica" && !meetingTaskDone(task, scriptsAwaitingClient)).length;
  return tasks + (meeting.acknowledgedAt ? 0 : 1);
}

/* ------------------------------ Vídeos ------------------------------ */

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Etapa (0–4) pelo nome da etapa do projeto; -1 quando o nome não diz nada. */
export function phaseStep(name: string | undefined | null) {
  const text = fold(name || "");
  if (!text) return -1;
  if (/entreg|conclu|publica|finaliz/.test(text)) return 4;
  if (/revis|aprova/.test(text)) return 3;
  if (/edic|edit|ajuste|pos-?produ|montag/.test(text)) return 2;
  if (/grava|capta|filmag/.test(text)) return 1;
  if (/roteir|briefing|pre-?produ|planej|ideia/.test(text)) return 0;
  return -1;
}

export interface VideoInput {
  phaseName?: string;
  taskDone?: boolean;
  scriptStatus?: ScriptStatus | null;
  /** Gravação do vídeo (a mais recente) e se o cliente já pode confirmá-la. */
  recordingStatus?: RecordingStatus | null;
  recordingCanConfirm?: boolean;
  deliveryStatus?: DeliveryStatus | null;
}

/** Etapa atual, quem está com a vez e o próximo passo de um vídeo. */
export function videoProgress(input: VideoInput): { step: number; turn: VideoTurn; next: string } {
  let linked = 0;
  if (input.deliveryStatus === "aprovado" || input.taskDone) linked = 4;
  else if (input.deliveryStatus === "revisar") linked = 3;
  else if (input.deliveryStatus === "ajuste" || input.recordingStatus === "realizada") linked = 2;
  else if (input.scriptStatus === "aprovado") linked = 1;
  // Entrega em ajuste fica em Edição e entrega para revisar fica em Revisão, mesmo que a etapa do projeto já esteja à frente.
  const cap = input.taskDone ? 4 : input.deliveryStatus === "ajuste" ? 2 : input.deliveryStatus === "revisar" ? 3 : 4;
  const byPhase = Math.min(phaseStep(input.phaseName), cap);
  const step = Math.max(linked, byPhase);

  if (step >= 4) return { step: 4, turn: "concluido", next: "Vídeo entregue" };
  if (step === 3) {
    return input.deliveryStatus === "revisar"
      ? { step, turn: "cliente", next: "Revisar o vídeo e aprovar ou pedir ajustes" }
      : { step, turn: "noma", next: "A Noma está preparando o vídeo para você revisar" };
  }
  if (step === 2) {
    return { step, turn: "noma", next: input.deliveryStatus === "ajuste" ? "A Noma está fazendo os ajustes pedidos" : "A Noma está editando o vídeo" };
  }
  if (step === 1) {
    if (input.recordingCanConfirm) return { step, turn: "cliente", next: "Confirmar a data da gravação" };
    if (input.recordingStatus) return { step, turn: "noma", next: "Gravação agendada" };
    return { step, turn: "noma", next: "A Noma vai agendar a gravação" };
  }
  if (input.scriptStatus === "aguardando") return { step: 0, turn: "cliente", next: "Ler e aprovar o roteiro" };
  if (input.scriptStatus === "alteracao") return { step: 0, turn: "noma", next: "A Noma está ajustando o roteiro" };
  return { step: 0, turn: "noma", next: "A Noma está escrevendo o roteiro" };
}

/* ------------------------------ Atenção ------------------------------ */

export type AttentionKind = "script" | "recording" | "delivery" | "meeting";

export interface AttentionItem {
  kind: AttentionKind;
  id: string;
  title: string;
  subtitle: string;
  action: string;
}

/** Contagem por aba (badges) e total. */
export function attentionCounts(items: AttentionItem[]) {
  const by = (kind: AttentionKind) => items.filter((item) => item.kind === kind).length;
  return { total: items.length, roteiros: by("script"), gravacoes: by("recording"), reunioes: by("meeting"), entregas: by("delivery") };
}

/** Mês (YYYY-MM) de uma data, no fuso do Brasil. */
export function monthKey(date: Date | string = new Date()) {
  const value = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(value);
}

export function todayKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** URL http(s) simples (links de vídeo e arquivos informados pela equipe). */
export function cleanUrl(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^https?:\/\/[^\s"'<>]+$/i.test(text) && text.length <= 2048 ? text : "";
}

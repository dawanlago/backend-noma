/**
 * Feed "Atividade da equipe" do painel: junta eventos recentes de várias fontes
 * (atividades/demandas, histórico das negociações, notas compartilhadas, timers e
 * atualizações de projeto) num formato único. As funções aqui são puras: a consulta
 * ao banco (e o alcance de cada usuário) fica no controller.
 */

export type ActivityModule = "Projetos" | "Atividades" | "CRM" | "Notas" | "Tempo";

export type ActivityKind = "task_created" | "task_done" | "task_moved" | "lead" | "note" | "time" | "project_update";

export interface ActivityEvent {
  id: string;
  kind: ActivityKind;
  module: ActivityModule;
  /** Frase pronta para mostrar ("Fulano moveu "X" para Aprovação"). */
  text: string;
  actorName: string;
  actorId?: string;
  at: Date;
  link?: string;
}

const MIN_GAP_MS = 60_000;

const clip = (value: string, max = 80) => {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

const firstName = (name: string) => String(name || "").trim().split(/\s+/)[0] || "";

const toDate = (value: unknown) => (value instanceof Date ? value : value ? new Date(String(value)) : null);

/* -------------------------------------------------------------------------- */
/* Atividades e demandas                                                        */
/* -------------------------------------------------------------------------- */

export interface FeedTask {
  _id: unknown;
  title: string;
  ownerId?: unknown;
  projectId?: unknown;
  phaseId?: unknown;
  done?: boolean;
  doneAt?: Date | string;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface FeedProject {
  _id: unknown;
  name: string;
  phases?: { _id: unknown; name: string }[];
}

/**
 * Até três eventos por atividade: criada, concluída e "movida" (alterada depois de criada,
 * com a etapa atual do projeto). O modelo não guarda quem fez cada alteração, então o autor
 * mostrado é o responsável pela atividade.
 */
export function taskEvents(
  tasks: FeedTask[],
  projects: Map<string, FeedProject>,
  userNames: Map<string, string>,
  since: Date,
): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  for (const task of tasks) {
    const id = String(task._id);
    const actorId = task.ownerId ? String(task.ownerId) : undefined;
    const actorName = (actorId && userNames.get(actorId)) || "";
    const who = firstName(actorName) || "Alguém";
    const project = task.projectId ? projects.get(String(task.projectId)) : undefined;
    const module: ActivityModule = project ? "Projetos" : "Atividades";
    const link = project ? `/projetos/${String(task.projectId)}?demanda=${id}` : `/atividades?tarefa=${id}`;
    const title = clip(task.title, 60);
    const createdAt = toDate(task.createdAt);
    const updatedAt = toDate(task.updatedAt);
    const doneAt = toDate(task.doneAt);
    const phase = project && task.phaseId ? (project.phases || []).find((item) => String(item._id) === String(task.phaseId)) : undefined;

    if (createdAt && createdAt >= since) {
      events.push({
        id: `task-created-${id}`,
        kind: "task_created",
        module,
        text: project ? `${who} criou "${title}" em ${clip(project.name, 40)}` : `${who} criou "${title}"`,
        actorName,
        actorId,
        at: createdAt,
        link,
      });
    }
    if (task.done && doneAt && doneAt >= since) {
      events.push({ id: `task-done-${id}`, kind: "task_done", module, text: `${who} concluiu "${title}"`, actorName, actorId, at: doneAt, link });
    }
    // Alterada depois de criada (e não é só a conclusão): mostra onde a demanda está agora.
    const touchedLater = updatedAt && createdAt && updatedAt.getTime() - createdAt.getTime() > MIN_GAP_MS;
    const notJustDone = !doneAt || !updatedAt || Math.abs(updatedAt.getTime() - doneAt.getTime()) > MIN_GAP_MS;
    if (!task.done && phase && touchedLater && notJustDone && updatedAt >= since) {
      events.push({
        id: `task-moved-${id}`,
        kind: "task_moved",
        module,
        text: `${who} moveu "${title}" para ${clip(phase.name, 30)}`,
        actorName,
        actorId,
        at: updatedAt,
        link,
      });
    }
  }
  return events;
}

/* -------------------------------------------------------------------------- */
/* Negociações (histórico do card)                                              */
/* -------------------------------------------------------------------------- */

export interface FeedLead {
  _id: unknown;
  name: string;
  history?: { at: Date | string; text: string; userName: string }[];
}

export function leadEvents(leads: FeedLead[], since: Date): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  for (const lead of leads) {
    (lead.history || []).forEach((entry, index) => {
      const at = toDate(entry.at);
      if (!at || at < since) return;
      events.push({
        id: `lead-${String(lead._id)}-${index}`,
        kind: "lead",
        module: "CRM",
        text: `Lead "${clip(lead.name, 40)}": ${clip(entry.text, 70)}`,
        actorName: entry.userName || "",
        at,
        link: `/crm/${String(lead._id)}`,
      });
    });
  }
  return events;
}

/* -------------------------------------------------------------------------- */
/* Notas, timers e atualizações de projeto                                       */
/* -------------------------------------------------------------------------- */

export interface FeedNote {
  _id: unknown;
  title?: string;
  kind?: string;
  ownerId?: unknown;
  createdAt?: Date | string;
}

export function noteEvents(notes: FeedNote[], userNames: Map<string, string>, since: Date): ActivityEvent[] {
  return notes.flatMap((note) => {
    const at = toDate(note.createdAt);
    if (!at || at < since) return [];
    const actorId = note.ownerId ? String(note.ownerId) : undefined;
    const actorName = (actorId && userNames.get(actorId)) || "";
    const label = note.kind === "parecer" ? "Parecer" : "Nota";
    const title = clip(note.title || "", 50);
    const published = note.kind === "parecer" ? "publicado" : "publicada";
    return [
      {
        id: `note-${String(note._id)}`,
        kind: "note" as const,
        module: "Notas" as const,
        text: title && title !== "Sem título" ? `${label} "${title}" ${published}` : `${label} do dia ${published}`,
        actorName,
        actorId,
        at,
        link: `/anotacoes/${String(note._id)}`,
      },
    ];
  });
}

export interface FeedTimeEntry {
  _id: unknown;
  userId?: unknown;
  userName?: string;
  projectId?: unknown;
  label?: string;
  description?: string;
  startedAt?: Date | string;
}

export function timeEvents(entries: FeedTimeEntry[], projects: Map<string, FeedProject>, since: Date): ActivityEvent[] {
  return entries.flatMap((entry) => {
    const at = toDate(entry.startedAt);
    if (!at || at < since) return [];
    const project = entry.projectId ? projects.get(String(entry.projectId)) : undefined;
    const target = project?.name || entry.label || entry.description || "";
    const who = firstName(entry.userName || "") || "Alguém";
    return [
      {
        id: `time-${String(entry._id)}`,
        kind: "time" as const,
        module: "Tempo" as const,
        text: target ? `${who} iniciou o timer em ${clip(target, 50)}` : `${who} iniciou o timer`,
        actorName: entry.userName || "",
        actorId: entry.userId ? String(entry.userId) : undefined,
        at,
        link: "/registro-de-tempo",
      },
    ];
  });
}

export interface FeedProjectUpdate {
  _id: unknown;
  projectId: unknown;
  taskId?: unknown;
  userId?: unknown;
  userName?: string;
  text: string;
  createdAt?: Date | string;
}

export function projectUpdateEvents(updates: FeedProjectUpdate[], projects: Map<string, FeedProject>, since: Date): ActivityEvent[] {
  return updates.flatMap((update) => {
    const at = toDate(update.createdAt);
    const project = projects.get(String(update.projectId));
    if (!at || at < since || !project) return [];
    return [
      {
        id: `update-${String(update._id)}`,
        kind: "project_update" as const,
        module: "Projetos" as const,
        text: `Atualização em ${clip(project.name, 40)}: ${clip(update.text, 70)}`,
        actorName: update.userName || "",
        actorId: update.userId ? String(update.userId) : undefined,
        at,
        link: `/projetos/${String(update.projectId)}${update.taskId ? `?demanda=${String(update.taskId)}` : ""}`,
      },
    ];
  });
}

/** Junta as fontes, remove repetidos, ordena do mais recente e corta no limite. */
export function mergeFeed(sources: ActivityEvent[][], limit: number): ActivityEvent[] {
  const seen = new Set<string>();
  return sources
    .flat()
    .filter((event) => {
      if (seen.has(event.id) || Number.isNaN(event.at.getTime())) return false;
      seen.add(event.id);
      return true;
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, Math.max(0, limit));
}

/** `?limit=` saneado (padrão 20, máximo 100). */
export function feedLimit(value: unknown) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number <= 0) return 20;
  return Math.min(number, 100);
}

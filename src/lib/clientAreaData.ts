import { Types } from "mongoose";
import {
  ClientActivity,
  ClientDelivery,
  ClientMeeting,
  ClientMessage,
  ClientRecording,
  ClientScript,
  type IClientArea,
  type IClientDelivery,
  type IClientMeeting,
  type IClientRecording,
  type IClientScript,
} from "../models/ClientArea";
import Project from "../models/Project";
import Task from "../models/Task";
import TaskLabel from "../models/TaskLabel";
import { notify } from "./notifications";
import {
  VIDEO_STEPS,
  attentionCounts,
  canApproveScript,
  canRequestDeliveryChanges,
  canRequestScriptChange,
  clientCanToggleTask,
  deliveryOpen,
  meetingPendingForClient,
  meetingTaskDone,
  monthKey,
  phaseStep,
  recordingState,
  sortScripts,
  todayKey,
  videoProgress,
  type AttentionItem,
  type RecordingScriptRef,
} from "./clientArea";

/* Monta tudo o que a área mostra (para o link do cliente e para a gestão interna). */

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
export function shortDate(date: string) {
  const [, m, d] = date.split("-");
  return m && d ? `${Number(d)} ${MONTHS[Number(m) - 1] || ""}` : date;
}

/** Projetos do cliente: os escolhidos ou, sem escolha, todos do contato/empresa (menos cancelados). */
export async function areaProjects(area: Pick<IClientArea, "projectIds" | "contactId" | "companyId">) {
  if (area.projectIds?.length) {
    return Project.find({ _id: { $in: area.projectIds } }).select("name clientName phases ownerId status").lean();
  }
  const or: Record<string, unknown>[] = [];
  if (area.contactId) or.push({ contactId: area.contactId });
  if (area.companyId) or.push({ companyId: area.companyId });
  if (!or.length) return [];
  return Project.find({ $or: or, status: { $ne: "cancelado" } }).select("name clientName phases ownerId status").lean();
}

/** Quem recebe os avisos da área: responsável pela área e responsáveis pelos projetos. */
export async function areaTeam(area: IClientArea) {
  const projects = await areaProjects(area);
  return [area.ownerId, ...projects.map((project) => project.ownerId)];
}

export async function logActivity(areaId: Types.ObjectId, text: string, kind = "") {
  await ClientActivity.create({ areaId, text: text.slice(0, 500), kind });
}

export async function notifyTeam(area: IClientArea, title: string, body = "") {
  await notify(await areaTeam(area), { type: "client_area", title, body, link: `/area-do-cliente/${area._id}` });
}

const iso = (value?: Date | string | null) => (value ? new Date(value).toISOString() : null);

export function scriptRef(script: IClientScript): RecordingScriptRef {
  return { id: String(script._id), code: script.code, title: script.title, status: script.status };
}

/** Roteiros do dia da gravação: os ligados direto e os das demandas gravadas. */
export function recordingScripts(recording: Pick<IClientRecording, "scriptIds" | "taskIds">, scripts: IClientScript[]) {
  const direct = new Set(recording.scriptIds.map(String));
  const tasks = new Set(recording.taskIds.map(String));
  return scripts.filter((script) => direct.has(String(script._id)) || (script.taskId && tasks.has(String(script.taskId))));
}

/** Estado do vídeo para o cliente (etapa, vez, próximo passo). */
interface Snapshot {
  internal: boolean;
}

export async function buildSnapshot(area: IClientArea, { internal }: Snapshot) {
  const projects = await areaProjects(area);
  const phaseNames = new Map<string, string>();
  for (const project of projects) for (const phase of project.phases || []) phaseNames.set(String(phase._id), phase.name);
  const hidden = new Set((area.hiddenTaskIds || []).map(String));

  const [tasks, scripts, recordings, deliveries, meetings, activities, messages] = await Promise.all([
    projects.length
      ? Task.find({ projectId: { $in: projects.map((project) => project._id) }, isTemplate: { $ne: true } })
          .select("title phaseId projectId done doneAt dueDate createdAt")
          .sort({ dueDate: 1, createdAt: 1 })
          .lean()
      : [],
    ClientScript.find({ areaId: area._id }).sort({ updatedAt: -1 }),
    ClientRecording.find({ areaId: area._id }).sort({ date: 1, time: 1 }),
    ClientDelivery.find({ areaId: area._id }).sort({ createdAt: -1 }),
    ClientMeeting.find({ areaId: area._id, ...(internal ? {} : { published: true }) }).sort({ date: -1, createdAt: -1 }),
    ClientActivity.find({ areaId: area._id }).sort({ createdAt: -1 }).limit(internal ? 30 : 20).lean(),
    ClientMessage.find({ areaId: area._id }).sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const visibleTasks = tasks.filter((task) => !hidden.has(String(task._id)));
  const taskTitle = new Map(tasks.map((task) => [String(task._id), task.title]));

  const scriptsAwaiting = scripts.filter((script) => script.status === "aguardando").length;

  /* Roteiros */
  const scriptList = sortScripts(scripts).map((script) => ({
    id: String(script._id),
    code: script.code,
    title: script.title,
    status: script.status,
    taskId: script.taskId ? String(script.taskId) : null,
    videoTitle: script.taskId ? taskTitle.get(String(script.taskId)) || "" : "",
    hasContent: Boolean(script.scriptId) || script.sections.length > 0,
    canApprove: canApproveScript(script.status),
    canRequestChange: canRequestScriptChange(script.status),
    requests: script.requests.map((request) => ({
      id: String(request._id),
      part: request.part,
      text: request.text,
      from: request.from,
      authorName: request.authorName,
      at: iso(request.at),
    })),
    approvedAt: iso(script.approvedAt),
    updatedAt: iso(script.updatedAt),
    ...(internal ? { scriptId: script.scriptId ? String(script.scriptId) : null, sections: script.sections.map((s) => ({ id: String(s._id), title: s.title, text: s.text })) } : {}),
  }));

  /* Gravações */
  const today = todayKey();
  const recordingList = recordings.map((recording) => {
    const dayScripts = recordingScripts(recording, scripts).map(scriptRef);
    const state = recordingState(recording.status, dayScripts);
    return {
      id: String(recording._id),
      title: recording.title,
      date: recording.date,
      time: recording.time,
      location: recording.location,
      status: recording.status,
      displayStatus: state.displayStatus,
      canConfirm: state.canConfirm,
      canReschedule: state.canReschedule,
      pendingScripts: state.pendingScripts.map((script) => ({ id: script.id, code: script.code, title: script.title })),
      videos: recording.taskIds.map((id) => ({ id: String(id), title: taskTitle.get(String(id)) || "Vídeo" })),
      scripts: dayScripts,
      history: recording.history.map((entry) => ({ status: entry.status, note: entry.note, at: iso(entry.at), by: entry.by })),
      rescheduleRequest: recording.rescheduleRequest?.date
        ? { date: recording.rescheduleRequest.date, time: recording.rescheduleRequest.time, reason: recording.rescheduleRequest.reason, at: iso(recording.rescheduleRequest.at) }
        : null,
      teamReply: recording.teamReply,
      ...(internal ? { taskIds: recording.taskIds.map(String), scriptIds: recording.scriptIds.map(String) } : {}),
    };
  });

  /* Entregas */
  const deliveryList = deliveries.map((delivery) => ({
    id: String(delivery._id),
    taskId: delivery.taskId ? String(delivery.taskId) : null,
    title: delivery.title,
    version: delivery.version,
    videoUrl: delivery.videoUrl,
    // O arquivo final só aparece depois de aprovado.
    downloadUrl: delivery.status === "aprovado" || internal ? delivery.downloadUrl : "",
    hasDownload: Boolean(delivery.downloadUrl),
    status: delivery.status,
    canComment: deliveryOpen(delivery.status),
    canRequestChanges: canRequestDeliveryChanges(delivery),
    canApprove: deliveryOpen(delivery.status),
    comments: [...delivery.comments]
      .sort((a, b) => a.seconds - b.seconds)
      .map((comment) => ({ id: String(comment._id), seconds: comment.seconds, text: comment.text, at: iso(comment.at) })),
    decidedAt: iso(delivery.decidedAt),
    createdAt: iso(delivery.createdAt),
  }));

  /* Atas */
  const meetingList = meetings.map((meeting) => ({
    id: String(meeting._id),
    title: meeting.title,
    date: meeting.date,
    summary: meeting.summary,
    decisions: meeting.decisions.map((decision) => ({ id: String(decision._id), text: decision.text, status: decision.status })),
    tasks: meeting.tasks.map((task) => ({
      id: String(task._id),
      text: task.text,
      owner: task.owner,
      kind: task.kind,
      dueDate: task.dueDate,
      done: meetingTaskDone(task, scriptsAwaiting),
      canToggle: clientCanToggleTask(task),
    })),
    pendingForClient: meetingPendingForClient(meeting, scriptsAwaiting),
    published: meeting.published,
    publishedAt: iso(meeting.publishedAt),
    acknowledgedAt: iso(meeting.acknowledgedAt),
    ...(internal ? { noteId: meeting.noteId ? String(meeting.noteId) : null } : {}),
  }));

  /* Vídeos */
  const scriptByTask = new Map<string, IClientScript>();
  for (const script of scripts) if (script.taskId && !scriptByTask.has(String(script.taskId))) scriptByTask.set(String(script.taskId), script);
  const deliveryByTask = new Map<string, IClientDelivery>();
  for (const delivery of deliveries) {
    if (!delivery.taskId) continue;
    const key = String(delivery.taskId);
    const current = deliveryByTask.get(key);
    if (!current || delivery.version > current.version) deliveryByTask.set(key, delivery);
  }
  const recordingByTask = new Map<string, (typeof recordingList)[number]>();
  for (const recording of recordingList) for (const video of recording.videos) recordingByTask.set(video.id, recording);

  const videos = visibleTasks.map((task) => {
    const key = String(task._id);
    const script = scriptByTask.get(key);
    const delivery = deliveryByTask.get(key);
    const recording = recordingByTask.get(key);
    const progress = videoProgress({
      phaseName: task.phaseId ? phaseNames.get(String(task.phaseId)) : "",
      taskDone: task.done,
      scriptStatus: script?.status || null,
      recordingStatus: recording?.status || null,
      recordingCanConfirm: recording?.canConfirm || false,
      deliveryStatus: delivery?.status || null,
    });
    return {
      id: key,
      title: task.title,
      dueDate: task.dueDate,
      step: progress.step,
      stepLabel: VIDEO_STEPS[progress.step],
      turn: progress.turn,
      next: progress.next,
      scriptId: script ? String(script._id) : null,
      recordingId: recording?.id || null,
      deliveryId: delivery ? String(delivery._id) : null,
      videoUrl: delivery?.videoUrl || "",
      doneAt: iso(task.doneAt || (delivery?.status === "aprovado" ? delivery.decidedAt : null)),
      createdAt: iso(task.createdAt),
      ...(internal ? { phaseName: task.phaseId ? phaseNames.get(String(task.phaseId)) || "" : "", phaseStep: phaseStep(task.phaseId ? phaseNames.get(String(task.phaseId)) : "") } : {}),
    };
  });

  /* Atenção */
  const attention: AttentionItem[] = [];
  for (const script of scriptList.filter((item) => item.status === "aguardando")) {
    attention.push({ kind: "script", id: script.id, title: `Aprovar o roteiro ${script.code || script.title}`, subtitle: script.code ? script.title : script.videoTitle, action: "Ler roteiro" });
  }
  for (const recording of recordingList.filter((item) => item.canConfirm)) {
    attention.push({
      kind: "recording",
      id: recording.id,
      title: `Confirmar a gravação de ${shortDate(recording.date)}`,
      subtitle: [recording.title, recording.time].filter(Boolean).join(", "),
      action: "Confirmar",
    });
  }
  for (const delivery of deliveryList.filter((item) => item.status === "revisar")) {
    attention.push({ kind: "delivery", id: delivery.id, title: `Revisar o vídeo ${delivery.title}`, subtitle: `Versão ${delivery.version}`, action: "Assistir" });
  }
  for (const meeting of meetingList.filter((item) => item.published && item.pendingForClient > 0)) {
    attention.push({
      kind: "meeting",
      id: meeting.id,
      title: meeting.acknowledgedAt ? `Tarefas da ata de ${shortDate(meeting.date)}` : `Confirmar a ata de ${shortDate(meeting.date)}`,
      subtitle: meeting.title,
      action: "Abrir ata",
    });
  }

  /* Seu mês em vídeos */
  const month = monthKey();
  const monthVideos = videos.filter(
    (video) => video.dueDate.startsWith(month) || video.step < 4 || (video.doneAt && monthKey(video.doneAt) === month),
  );
  const byStep = VIDEO_STEPS.map((_, index) => monthVideos.filter((video) => video.step === index).length);

  /* Próxima gravação: a primeira ainda não realizada, de hoje em diante (senão a próxima em aberto). */
  const openRecordings = recordingList.filter((recording) => recording.status !== "realizada");
  const nextRecording = openRecordings.find((recording) => recording.date >= today) || openRecordings[openRecordings.length - 1] || null;

  const publishedMeetings = meetingList.filter((meeting) => meeting.published);
  const lastMeeting = publishedMeetings[0] || null;

  return {
    area: {
      id: String(area._id),
      name: area.name,
      sigla: area.sigla,
      plan: area.plan,
      teamContacts: area.teamContacts.map((contact) => ({ id: String(contact._id), role: contact.role, name: contact.name, phone: contact.phone, email: contact.email })),
      materials: area.materials.map((material) => ({
        id: String(material._id),
        title: material.title,
        description: material.description,
        status: material.status,
        files: material.files.map((file) => ({ id: String(file._id), name: file.name, url: file.url, at: iso(file.at) })),
        sentAt: iso(material.sentAt),
        receivedAt: iso(material.receivedAt),
      })),
    },
    attention,
    counts: attentionCounts(attention),
    home: {
      nextRecording,
      month: { key: month, total: monthVideos.length, delivered: byStep[4], byStep, videos: monthVideos.map((video) => ({ id: video.id, step: video.step })) },
      lastMeeting: lastMeeting ? { id: lastMeeting.id, title: lastMeeting.title, date: lastMeeting.date, pending: lastMeeting.pendingForClient } : null,
    },
    videos,
    scripts: scriptList,
    recordings: recordingList,
    deliveries: deliveryList,
    meetings: meetingList,
    activities: activities.slice(0, internal ? 30 : 20).map((activity) => ({ id: String(activity._id), text: activity.text, at: iso(activity.createdAt) })),
    messages: [...messages].reverse().map((message) => ({
      id: String(message._id),
      from: message.from,
      text: message.text,
      authorName: message.authorName,
      at: iso(message.createdAt),
      ...(internal ? { readAt: iso(message.readAt) } : {}),
    })),
  };
}

/* ------------------------------ Efeitos nas demandas ------------------------------ */

/**
 * Leva a demanda à etapa do projeto que corresponde ao passo (Gravação, Edição, Entregue)
 * e registra um comentário. Sem etapa correspondente, só comenta.
 */
export async function moveTaskToStep(area: IClientArea, taskId: Types.ObjectId | undefined | null, step: number, comment: string, options: { done?: boolean; label?: string } = {}) {
  if (!taskId) return null;
  const task = await Task.findById(taskId);
  if (!task || !task.projectId) return null;
  const project = await Project.findById(task.projectId).select("phases").lean();
  const phase = project?.phases?.find((item) => phaseStep(item.name) === step);
  if (phase) task.phaseId = phase._id;
  if (options.done !== undefined && options.done) task.status = "done";
  if (options.done === false && task.status === "done") task.status = "doing";
  if (options.label) {
    const name = options.label;
    let label = await TaskLabel.findOne({ name });
    if (!label) label = await TaskLabel.create({ name, color: "coral" });
    if (!task.labelIds.some((id) => String(id) === String(label!._id))) task.labelIds.push(label._id);
  }
  task.comments.push({ userId: area.ownerId, userName: `Área do cliente · ${area.name}`, text: comment.slice(0, 5000), at: new Date() } as never);
  await task.save();
  return task;
}

export type { IClientMeeting, IClientRecording, IClientDelivery, IClientScript };
export { attentionCounts };

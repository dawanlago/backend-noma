import { Types } from "mongoose";
import {
  ClientActivity,
  ClientApproval,
  ClientArea,
  ClientDelivery,
  ClientMeeting,
  ClientMessage,
  ClientRecording,
  ClientScript,
  type IClientApproval,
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
  APPROVAL_KIND_LABELS,
  attentionCounts,
  autoStageId,
  canDecideApproval,
  cardApprovalState,
  decisionTarget,
  defaultStages,
  deliveryApprovalState,
  displayStageId,
  scriptApprovalState,
  videoStageList,
  type ApprovalState,
  type ClientDecision,
  type VideoStage,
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
  type VideoTurn,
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

/* ------------------------------ Etapas ------------------------------ */

/** Etapas da área; áreas antigas (sem etapas) ganham as cinco padrão na primeira leitura. */
export async function areaStages(area: IClientArea): Promise<VideoStage[]> {
  if (!area.videoStages?.length) {
    area.set("videoStages", defaultStages());
    await ClientArea.updateOne({ _id: area._id, "videoStages.0": { $exists: false } }, { $set: { videoStages: area.videoStages } });
    const fresh = await ClientArea.findById(area._id).select("videoStages").lean();
    if (fresh?.videoStages?.length) area.set("videoStages", fresh.videoStages);
  }
  return area.videoStages.map((item) => ({
    id: String(item._id),
    name: item.name,
    clientTurn: Boolean(item.clientTurn),
    phaseName: item.phaseName || "",
    kind: item.kind || "",
    optional: Boolean(item.optional),
  }));
}

function cardOf(area: IClientArea, taskId: string) {
  return (area.videoCards || []).find((card) => String(card.taskId) === taskId) || null;
}

interface VideoSignals {
  phaseName: string;
  taskDone: boolean;
  script?: Pick<IClientScript, "status" | "updatedAt" | "approvedAt"> | null;
  delivery?: Pick<IClientDelivery, "status" | "createdAt" | "decidedAt"> | null;
  recording?: { status: IClientRecording["status"]; canConfirm: boolean } | null;
  approvals: Pick<IClientApproval, "status" | "createdAt" | "decidedAt" | "kind" | "title">[];
}

/** Etapa (configurável), vez, próximo passo e selo de aprovação de um vídeo. */
export function resolveVideo(area: IClientArea, stages: VideoStage[], taskId: string, signals: VideoSignals) {
  const card = cardOf(area, taskId);
  const list = videoStageList(stages, card?.stageIds?.map(String));
  const legacy = videoProgress({
    phaseName: signals.phaseName,
    taskDone: signals.taskDone,
    scriptStatus: signals.script?.status || null,
    recordingStatus: signals.recording?.status || null,
    recordingCanConfirm: signals.recording?.canConfirm || false,
    deliveryStatus: signals.delivery?.status || null,
  });
  const auto = autoStageId(list, { phaseName: signals.phaseName, legacyStep: legacy.step, done: signals.taskDone });
  const placement = card ? { stageId: card.stageId ? String(card.stageId) : null, autoStageId: card.autoStageId ? String(card.autoStageId) : null } : null;
  const stageId = displayStageId(list, auto, placement);
  const index = Math.max(0, list.findIndex((item) => item.id === stageId));
  const current = list[index]!;
  const done = index === list.length - 1;

  const pendingApproval = signals.approvals.find((item) => canDecideApproval(item.status));
  let turn: VideoTurn;
  let next: string;
  if (done) {
    turn = "concluido";
    next = `${current.name}: concluído`;
  } else if (signals.script?.status === "aguardando") {
    turn = "cliente";
    next = "Ler e aprovar o roteiro";
  } else if (signals.delivery?.status === "revisar") {
    turn = "cliente";
    next = "Revisar o vídeo e aprovar ou pedir ajustes";
  } else if (pendingApproval) {
    turn = "cliente";
    next = `Aprovar ${pendingApproval.kind === "imagem" ? "a imagem" : "o material"}: ${pendingApproval.title}`;
  } else if (signals.recording?.canConfirm) {
    turn = "cliente";
    next = "Confirmar a data da gravação";
  } else if (current.kind && current.id === auto && legacy.step < 4 && current.kind === ["roteiro", "gravacao", "edicao", "revisao"][legacy.step]) {
    // Etapa padrão sem colocação manual: mantém o texto de sempre.
    turn = legacy.turn;
    next = legacy.next;
  } else if (current.clientTurn) {
    turn = "cliente";
    next = `Etapa ${current.name}: aguardando você`;
  } else {
    turn = "noma";
    next = `A Noma está na etapa ${current.name}`;
  }

  const approval: ApprovalState | null = cardApprovalState([
    ...(signals.script ? [{ state: scriptApprovalState(signals.script.status), at: signals.script.approvedAt || signals.script.updatedAt }] : []),
    ...(signals.delivery ? [{ state: deliveryApprovalState(signals.delivery.status), at: signals.delivery.decidedAt || signals.delivery.createdAt }] : []),
    ...signals.approvals.map((item) => ({ state: item.status, at: item.decidedAt || item.createdAt })),
  ]);

  return { list, auto, stageId, index, current, done, turn, next, approval, card };
}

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
  const stages = await areaStages(area);

  const [tasks, scripts, recordings, deliveries, meetings, activities, messages, approvals] = await Promise.all([
    projects.length
      ? Task.find({ projectId: { $in: projects.map((project) => project._id) }, isTemplate: { $ne: true } })
          .select("title phaseId projectId done doneAt dueDate createdAt deliveryType")
          .sort({ dueDate: 1, createdAt: 1 })
          .lean()
      : [],
    ClientScript.find({ areaId: area._id }).sort({ updatedAt: -1 }),
    ClientRecording.find({ areaId: area._id }).sort({ date: 1, time: 1 }),
    ClientDelivery.find({ areaId: area._id }).sort({ createdAt: -1 }),
    ClientMeeting.find({ areaId: area._id, ...(internal ? {} : { published: true }) }).sort({ date: -1, createdAt: -1 }),
    ClientActivity.find({ areaId: area._id }).sort({ createdAt: -1 }).limit(internal ? 30 : 20).lean(),
    ClientMessage.find({ areaId: area._id }).sort({ createdAt: -1 }).limit(100).lean(),
    ClientApproval.find({ areaId: area._id }).sort({ createdAt: -1 }).limit(300).lean(),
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
  // Com versão mais nova do mesmo vídeo, a anterior não espera mais resposta do cliente.
  const newest = new Map<string, number>();
  deliveries.forEach((item) => {
    if (item.taskId) newest.set(String(item.taskId), Math.max(newest.get(String(item.taskId)) || 0, item.version));
  });
  const superseded = (item: { taskId?: unknown; version: number }) => Boolean(item.taskId) && item.version < (newest.get(String(item.taskId)) || 0);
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
    superseded: superseded(delivery),
    canComment: deliveryOpen(delivery.status) && !superseded(delivery),
    canRequestChanges: canRequestDeliveryChanges(delivery) && !superseded(delivery),
    canApprove: deliveryOpen(delivery.status) && !superseded(delivery),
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

  const approvalsByTask = new Map<string, IClientApproval[]>();
  for (const approval of approvals) {
    if (!approval.taskId) continue;
    const key = String(approval.taskId);
    approvalsByTask.set(key, [...(approvalsByTask.get(key) || []), approval as IClientApproval]);
  }

  const videos = visibleTasks.map((task) => {
    const key = String(task._id);
    const script = scriptByTask.get(key);
    const delivery = deliveryByTask.get(key);
    const recording = recordingByTask.get(key);
    const phaseName = task.phaseId ? phaseNames.get(String(task.phaseId)) || "" : "";
    const video = resolveVideo(area, stages, key, {
      phaseName,
      taskDone: task.done,
      script: script || null,
      delivery: delivery || null,
      recording: recording ? { status: recording.status, canConfirm: recording.canConfirm } : null,
      approvals: approvalsByTask.get(key) || [],
    });
    return {
      id: key,
      title: task.title,
      dueDate: task.dueDate,
      step: video.index,
      stepCount: video.list.length,
      stepLabel: video.current.name,
      stageId: video.stageId,
      stages: video.list.map((item) => ({ id: item.id, name: item.name })),
      done: video.done,
      turn: video.turn,
      next: video.next,
      approval: video.approval,
      scriptId: script ? String(script._id) : null,
      recordingId: recording?.id || null,
      deliveryId: delivery ? String(delivery._id) : null,
      videoUrl: delivery?.videoUrl || "",
      doneAt: iso(task.doneAt || (delivery?.status === "aprovado" ? delivery.decidedAt : null)),
      createdAt: iso(task.createdAt),
      ...(internal
        ? {
            projectId: task.projectId ? String(task.projectId) : null,
            deliveryType: (task as { deliveryType?: string }).deliveryType || "",
            phaseName,
            phaseStep: phaseStep(phaseName),
            autoStageId: video.auto,
            manual: video.stageId !== video.auto,
            stageIds: (video.card?.stageIds || []).map(String),
            scriptStatus: script?.status || null,
            deliveryStatus: delivery?.status || null,
          }
        : {}),
    };
  });

  /* Materiais e imagens para aprovar */
  const approvalList = approvals.map((approval) => ({
    id: String(approval._id),
    taskId: approval.taskId ? String(approval.taskId) : null,
    videoTitle: approval.taskId ? taskTitle.get(String(approval.taskId)) || "" : "",
    kind: approval.kind,
    title: approval.title,
    note: approval.note,
    url: approval.url,
    status: approval.status,
    clientComment: approval.clientComment,
    canDecide: canDecideApproval(approval.status),
    sentByName: approval.sentByName,
    decidedAt: iso(approval.decidedAt),
    createdAt: iso(approval.createdAt),
  }));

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
  for (const delivery of deliveryList.filter((item) => item.canApprove)) {
    attention.push({ kind: "delivery", id: delivery.id, title: `Revisar o vídeo ${delivery.title}`, subtitle: `Versão ${delivery.version}`, action: "Assistir" });
  }
  for (const approval of approvalList.filter((item) => item.canDecide)) {
    attention.push({
      kind: "approval",
      id: approval.id,
      title: `Aprovar ${approval.kind === "imagem" ? "a imagem" : "o material"} ${approval.title}`,
      subtitle: approval.videoTitle || APPROVAL_KIND_LABELS[approval.kind],
      action: "Ver",
    });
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
    (video) => video.dueDate.startsWith(month) || !video.done || (video.doneAt && monthKey(video.doneAt) === month),
  );
  // Contagem por etapa da área (a etapa final conta todos os concluídos, mesmo de vídeos com etapas próprias).
  const lastStage = stages[stages.length - 1];
  const byStage = stages.map((item) => ({
    id: item.id,
    name: item.name,
    count: monthVideos.filter((video) => (item === lastStage ? video.done : !video.done && video.stageId === item.id)).length,
  }));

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
      cover: area.cover || "",
      startDate: area.startDate || "",
      deliveryDate: area.deliveryDate || "",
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
      month: {
        key: month,
        total: monthVideos.length,
        delivered: monthVideos.filter((video) => video.done).length,
        byStage,
        videos: monthVideos.map((video) => ({ id: video.id, step: video.step, stepCount: video.stepCount, done: video.done })),
      },
      lastMeeting: lastMeeting ? { id: lastMeeting.id, title: lastMeeting.title, date: lastMeeting.date, pending: lastMeeting.pendingForClient } : null,
    },
    stages: stages.map((item) => ({ id: item.id, name: item.name, clientTurn: item.clientTurn, ...(internal ? { phaseName: item.phaseName, kind: item.kind, optional: item.optional } : {}) })),
    videos,
    approvals: approvalList,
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

/* ------------------------------ Quadro: mover cartões ------------------------------ */

const foldText = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

/** Demanda da área (dos projetos vinculados), ou null. */
export async function areaTask(area: IClientArea, taskId: unknown) {
  if (typeof taskId !== "string" && !(taskId instanceof Types.ObjectId)) return null;
  if (!Types.ObjectId.isValid(String(taskId))) return null;
  const projects = await areaProjects(area);
  const task = await Task.findOne({ _id: String(taskId), projectId: { $in: projects.map((project) => project._id) }, isTemplate: { $ne: true } });
  return task;
}

/** Estado atual do cartão de uma demanda (mesma regra do snapshot). */
export async function taskStage(area: IClientArea, taskId: Types.ObjectId | string) {
  const key = String(taskId);
  const [stages, task, scripts, deliveries, recordings, approvals] = await Promise.all([
    areaStages(area),
    Task.findById(key).select("phaseId projectId done").lean(),
    ClientScript.find({ areaId: area._id }).sort({ updatedAt: -1 }),
    ClientDelivery.find({ areaId: area._id, taskId: key }).sort({ version: -1 }).limit(1),
    ClientRecording.find({ areaId: area._id, taskIds: key }).sort({ date: 1, time: 1 }),
    ClientApproval.find({ areaId: area._id, taskId: key }).lean(),
  ]);
  if (!task) return null;
  const project = task.projectId ? await Project.findById(task.projectId).select("phases").lean() : null;
  const phaseName = (task.phaseId && project?.phases?.find((phase) => String(phase._id) === String(task.phaseId))?.name) || "";
  const recording = recordings[recordings.length - 1];
  const recordingInfo = recording ? { status: recording.status, canConfirm: recordingState(recording.status, recordingScripts(recording, scripts).map(scriptRef)).canConfirm } : null;
  return resolveVideo(area, stages, key, {
    phaseName,
    taskDone: task.done,
    script: scripts.find((script) => String(script.taskId) === key) || null,
    delivery: deliveries[0] || null,
    recording: recordingInfo,
    approvals: approvals as IClientApproval[],
  });
}

/** Etapa do projeto que corresponde à etapa da área: pelo nome ligado ou pelo tipo (Gravação, Edição...). */
export function phaseForStage(phases: { _id: Types.ObjectId; name: string }[], stage: VideoStage) {
  if (stage.phaseName) {
    const wanted = foldText(stage.phaseName);
    const byName = phases.find((phase) => foldText(phase.name) === wanted);
    if (byName) return byName;
  }
  if (stage.kind) {
    const index = ["roteiro", "gravacao", "edicao", "revisao", "entregue"].indexOf(stage.kind);
    return phases.find((phase) => phaseStep(phase.name) === index) || null;
  }
  return null;
}

/**
 * Coloca o cartão numa etapa: move a demanda para a etapa do projeto ligada, conclui na última etapa
 * (e reabre ao sair dela), comenta na demanda e grava a colocação com a etapa automática do momento.
 */
export async function placeCard(
  area: IClientArea,
  taskId: Types.ObjectId | string,
  stageId: string,
  options: { comment?: string; label?: string; authorName?: string } = {},
) {
  const task = await Task.findById(String(taskId));
  if (!task) return null;
  const stages = await areaStages(area);
  const card = cardOf(area, String(task._id));
  const list = videoStageList(stages, card?.stageIds?.map(String));
  const target = list.find((item) => item.id === stageId) || stages.find((item) => item.id === stageId);
  if (!target) return null;
  const last = list[list.length - 1]!;

  const project = task.projectId ? await Project.findById(task.projectId).select("phases").lean() : null;
  const phase = project?.phases ? phaseForStage(project.phases, target) : null;
  if (phase) task.phaseId = phase._id;
  if (target.id === last.id) task.status = "done";
  else if (task.status === "done") task.status = "doing";
  if (options.label) {
    const name = options.label;
    let label = await TaskLabel.findOne({ name });
    if (!label) label = await TaskLabel.create({ name, color: "coral" });
    if (!task.labelIds.some((id) => String(id) === String(label!._id))) task.labelIds.push(label._id);
  }
  if (options.comment) {
    task.comments.push({ userId: area.ownerId, userName: options.authorName || `Área do cliente · ${area.name}`, text: options.comment.slice(0, 5000), at: new Date() } as never);
  }
  await task.save();

  // Etapa escolhida fora da lista do vídeo passa a fazer parte dela.
  const extraIds = card?.stageIds?.length && !card.stageIds.some((id) => String(id) === target.id) ? [...card.stageIds.map(String), target.id] : null;
  const fresh = await taskStage(area, task._id);
  const auto = fresh?.auto || target.id;
  const entry = {
    taskId: task._id,
    stageIds: (extraIds || card?.stageIds?.map(String) || []).map((id) => new Types.ObjectId(id)),
    stageId: new Types.ObjectId(target.id),
    autoStageId: new Types.ObjectId(auto),
    movedAt: new Date(),
  };
  const updated = await ClientArea.updateOne({ _id: area._id, "videoCards.taskId": task._id }, { $set: { "videoCards.$": entry } });
  if (!updated.matchedCount) await ClientArea.updateOne({ _id: area._id }, { $push: { videoCards: entry } });
  const cards = (area.videoCards || []).filter((item) => String(item.taskId) !== String(task._id));
  area.set("videoCards", [...cards, entry]);
  return { task, stage: target };
}

/** Etapa do cartão agora (antes de uma decisão mudar os sinais automáticos). */
export async function cardStageNow(area: IClientArea, taskId: Types.ObjectId | string | undefined | null) {
  if (!taskId) return null;
  const state = await taskStage(area, taskId);
  return state ? state.stageId : null;
}

/**
 * Decisão do cliente: aprovado → próxima etapa; ajustes → etapa anterior, com o comentário na demanda.
 * `fromStageId` = etapa do cartão antes da decisão.
 */
export async function decideCard(
  area: IClientArea,
  taskId: Types.ObjectId | string | undefined | null,
  fromStageId: string | null,
  decision: ClientDecision,
  comment: string,
  options: { label?: string } = {},
) {
  if (!taskId || !fromStageId) return null;
  const stages = await areaStages(area);
  const card = cardOf(area, String(taskId));
  const list = videoStageList(stages, card?.stageIds?.map(String));
  return placeCard(area, taskId, decisionTarget(list, fromStageId, decision), { comment, label: options.label });
}

export type { IClientMeeting, IClientRecording, IClientDelivery, IClientScript };
export { attentionCounts };

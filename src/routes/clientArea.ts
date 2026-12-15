import { Router } from "express";
import { requireModule } from "../middlewares/auth";
import {
  acknowledgePublicMeeting,
  addPublicDeliveryComment,
  addPublicMaterialFile,
  approvePublicApproval,
  approvePublicDelivery,
  approvePublicScript,
  confirmPublicRecording,
  deletePublicDeliveryComment,
  getPublicArea,
  getPublicAreaScript,
  postPublicMessage,
  publicArea,
  requestPublicApprovalChanges,
  requestPublicDeliveryChanges,
  requestPublicScriptChange,
  reschedulePublicRecording,
  signPublicAreaUpload,
  togglePublicMeetingTask,
} from "../controllers/clientArea.controller";
import {
  createAreaDelivery,
  createAreaMeeting,
  createAreaRecording,
  createAreaScript,
  createClientArea,
  deleteAreaApproval,
  deleteAreaDelivery,
  deleteAreaMeeting,
  deleteAreaRecording,
  deleteAreaScript,
  deleteClientArea,
  getClientArea,
  listClientAreas,
  markAreaMessagesRead,
  receiveAreaMaterial,
  regenerateClientAreaToken,
  replyAreaMessage,
  sendAreaVideoForApproval,
  updateAreaDelivery,
  updateAreaMeeting,
  updateAreaRecording,
  updateAreaScript,
  updateAreaVideo,
  updateClientArea,
} from "../controllers/clientAreaAdmin.controller";

/** Área do cliente: link público por token (sem login). */
export const publicRouter = Router();
const base = "/public/client-area/:token";
publicRouter.get(base, publicArea, getPublicArea);
publicRouter.get(`${base}/scripts/:id`, publicArea, getPublicAreaScript);
publicRouter.post(`${base}/scripts/:id/approve`, publicArea, approvePublicScript);
publicRouter.post(`${base}/scripts/:id/changes`, publicArea, requestPublicScriptChange);
publicRouter.post(`${base}/recordings/:id/confirm`, publicArea, confirmPublicRecording);
publicRouter.post(`${base}/recordings/:id/reschedule`, publicArea, reschedulePublicRecording);
publicRouter.post(`${base}/meetings/:id/ack`, publicArea, acknowledgePublicMeeting);
publicRouter.post(`${base}/meetings/:id/tasks/:taskId`, publicArea, togglePublicMeetingTask);
publicRouter.post(`${base}/deliveries/:id/comments`, publicArea, addPublicDeliveryComment);
publicRouter.delete(`${base}/deliveries/:id/comments/:commentId`, publicArea, deletePublicDeliveryComment);
publicRouter.post(`${base}/deliveries/:id/request-changes`, publicArea, requestPublicDeliveryChanges);
publicRouter.post(`${base}/deliveries/:id/approve`, publicArea, approvePublicDelivery);
publicRouter.post(`${base}/approvals/:id/approve`, publicArea, approvePublicApproval);
publicRouter.post(`${base}/approvals/:id/changes`, publicArea, requestPublicApprovalChanges);
publicRouter.post(`${base}/uploads/sign`, publicArea, signPublicAreaUpload);
publicRouter.post(`${base}/materials/:id/files`, publicArea, addPublicMaterialFile);
publicRouter.post(`${base}/messages`, publicArea, postPublicMessage);

/** Gestão interna (módulo Projetos). */
export const privateRouter = Router();
const access = requireModule("projetos");
privateRouter.get("/client-areas", access, listClientAreas);
privateRouter.post("/client-areas", access, createClientArea);
privateRouter.get("/client-areas/:id", access, getClientArea);
privateRouter.patch("/client-areas/:id", access, updateClientArea);
privateRouter.delete("/client-areas/:id", access, deleteClientArea);
privateRouter.post("/client-areas/:id/token", access, regenerateClientAreaToken);
privateRouter.post("/client-areas/:id/scripts", access, createAreaScript);
privateRouter.patch("/client-areas/:id/scripts/:scriptId", access, updateAreaScript);
privateRouter.delete("/client-areas/:id/scripts/:scriptId", access, deleteAreaScript);
privateRouter.post("/client-areas/:id/recordings", access, createAreaRecording);
privateRouter.patch("/client-areas/:id/recordings/:recordingId", access, updateAreaRecording);
privateRouter.delete("/client-areas/:id/recordings/:recordingId", access, deleteAreaRecording);
privateRouter.post("/client-areas/:id/deliveries", access, createAreaDelivery);
privateRouter.patch("/client-areas/:id/deliveries/:deliveryId", access, updateAreaDelivery);
privateRouter.delete("/client-areas/:id/deliveries/:deliveryId", access, deleteAreaDelivery);
privateRouter.post("/client-areas/:id/meetings", access, createAreaMeeting);
privateRouter.patch("/client-areas/:id/meetings/:meetingId", access, updateAreaMeeting);
privateRouter.delete("/client-areas/:id/meetings/:meetingId", access, deleteAreaMeeting);
privateRouter.patch("/client-areas/:id/videos/:taskId", access, updateAreaVideo);
privateRouter.post("/client-areas/:id/videos/:taskId/send", access, sendAreaVideoForApproval);
privateRouter.delete("/client-areas/:id/approvals/:approvalId", access, deleteAreaApproval);
privateRouter.post("/client-areas/:id/materials/:materialId/receive", access, receiveAreaMaterial);
privateRouter.post("/client-areas/:id/messages", access, replyAreaMessage);
privateRouter.post("/client-areas/:id/messages/read", access, markAreaMessagesRead);

import { Router } from "express";
import { requireModule } from "../middlewares/auth";
import {
  createReference,
  createWorkTool,
  deleteReference,
  deleteWorkTool,
  listReferences,
  listWorkTools,
  updateReference,
  updateWorkTool,
} from "../controllers/baseLibrary.controller";
import { createEquipment, deleteEquipment, listEquipment, updateEquipment } from "../controllers/equipment.controller";

/** Base de dados operacional: ferramentas de uso e banco de referências (módulo "base"). */
export const privateRouter = Router();
const access = requireModule("base");

privateRouter.get("/work-tools", access, listWorkTools);
privateRouter.post("/work-tools", access, createWorkTool);
privateRouter.patch("/work-tools/:id", access, updateWorkTool);
privateRouter.delete("/work-tools/:id", access, deleteWorkTool);

privateRouter.get("/references", access, listReferences);
privateRouter.post("/references", access, createReference);
privateRouter.patch("/references/:id", access, updateReference);
privateRouter.delete("/references/:id", access, deleteReference);

privateRouter.get("/equipment", access, listEquipment);
privateRouter.post("/equipment", access, createEquipment);
privateRouter.patch("/equipment/:id", access, updateEquipment);
privateRouter.delete("/equipment/:id", access, deleteEquipment);

import type { NextFunction, Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import { equipmentSummary, sanitizeEquipment } from "../lib/equipment";
import { todayBR } from "../lib/lateCharge";
import Equipment from "../models/Equipment";

/* Inventário de equipamentos (módulo "base"): da equipe, quem tem o módulo vê e edita todos. */

const missing = (res: Response) => void res.status(404).json({ error: "Equipamento não encontrado." });

/** GET /equipment — lista + patrimônio e contagens. */
export async function listEquipment(_req: Request, res: Response, next: NextFunction) {
  try {
    const data = await Equipment.find().sort({ category: 1, name: 1 }).lean();
    res.json({ data, summary: equipmentSummary(data, todayBR()) });
  } catch (error) {
    next(error);
  }
}

export async function createEquipment(req: Request, res: Response, next: NextFunction) {
  try {
    const result = sanitizeEquipment(req.body);
    if (result.error !== undefined) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await Equipment.create({ ...result.data, ownerId: req.user!._id });
    res.status(201).json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function updateEquipment(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isValidObjectId(req.params.id)) return missing(res);
    const result = sanitizeEquipment(req.body, true);
    if (result.error !== undefined) {
      res.status(400).json({ error: result.error });
      return;
    }
    const doc = await Equipment.findByIdAndUpdate(req.params.id, { $set: result.data }, { new: true, runValidators: true });
    if (!doc) return missing(res);
    res.json({ data: doc.toJSON() });
  } catch (error) {
    next(error);
  }
}

export async function deleteEquipment(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = isValidObjectId(req.params.id) ? await Equipment.findByIdAndDelete(req.params.id) : null;
    if (!doc) return missing(res);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

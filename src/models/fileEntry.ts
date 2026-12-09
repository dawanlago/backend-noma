import { Schema, type Types } from "mongoose";

/**
 * Arquivo ou link guardado num projeto ou numa demanda ("Arquivos").
 * `file` = enviado ao Cloudinary (abre por /files/open-url); `link` = Google Apresentações/Docs/Drive ou outro site.
 */
export interface IFileEntry {
  _id: Types.ObjectId;
  name: string;
  url: string;
  kind: "file" | "link";
  mime: string;
  size: number;
  /** Só arquivos enviados: para apagar do Cloudinary. */
  publicId: string;
  resourceType: "image" | "raw" | "";
  uploadedBy?: Types.ObjectId;
  uploadedByName: string;
  createdAt: Date;
}

export const FileEntrySchema = new Schema<IFileEntry>({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  url: { type: String, trim: true, default: "", maxlength: 2000 },
  kind: { type: String, enum: ["file", "link"], default: "file" },
  mime: { type: String, trim: true, default: "", maxlength: 120 },
  size: { type: Number, min: 0, default: 0 },
  publicId: { type: String, trim: true, default: "" },
  resourceType: { type: String, enum: ["image", "raw", ""], default: "" },
  uploadedBy: { type: Schema.Types.ObjectId, ref: "User" },
  uploadedByName: { type: String, trim: true, default: "" },
  createdAt: { type: Date, default: () => new Date() },
});

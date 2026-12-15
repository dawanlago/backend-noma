import { Schema, models, model, type Document, type Model, type Types } from "mongoose";
import { tenantPlugin } from "../lib/tenant";
import { LINK_PROVIDERS, REFERENCE_TYPES, type LinkProvider, type ReferenceType } from "../lib/baseLibrary";

/** "Banco de referências": vídeo, imagem, roteiro, áudio ou site de inspiração. */
export interface IReference extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  title: string;
  type: ReferenceType;
  url: string;
  /** Serviço reconhecido pelo link (youtube, instagram...). */
  provider: LinkProvider;
  /** Miniatura montada pelo link (YouTube/Drive); a imagem enviada tem prioridade na tela. */
  thumbnail: string;
  /** Imagem enviada ao Cloudinary (pasta "arquivos"). */
  image: string;
  tags: string[];
  /** Cliente (empresa da base). */
  clientId?: Types.ObjectId | null;
  projectId?: Types.ObjectId | null;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

const ReferenceSchema = new Schema<IReference>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true },
    type: { type: String, enum: REFERENCE_TYPES, default: "video" },
    url: { type: String, trim: true, default: "" },
    provider: { type: String, enum: LINK_PROVIDERS, default: "" },
    thumbnail: { type: String, default: "" },
    image: { type: String, default: "" },
    tags: { type: [String], default: [] },
    clientId: { type: Schema.Types.ObjectId, ref: "Company", default: null },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", default: null },
    notes: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

ReferenceSchema.index({ orgId: 1, createdAt: -1 });
ReferenceSchema.index({ orgId: 1, tags: 1 });

ReferenceSchema.plugin(tenantPlugin);

const Reference: Model<IReference> = models.Reference || model<IReference>("Reference", ReferenceSchema);

export default Reference;

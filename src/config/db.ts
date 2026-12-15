import mongoose from "mongoose";
import { env } from "./env";

let connecting: Promise<typeof mongoose> | null = null;

/**
 * Conexão única por processo. Na Vercel cada instância (serverless) reaproveita a mesma
 * conexão entre as requisições enquanto estiver "quente"; aqui só garantimos que duas
 * requisições simultâneas na partida não abram duas conexões.
 *
 * `autoIndex: false`: sem isso o Mongoose dispara um createIndex por índice de cada modelo
 * (~130) a cada partida a frio, abrindo dezenas de conexões em paralelo. Os índices são
 * criados uma vez por deploy em `bootstrapApp` (ver `ensureAllIndexes`).
 */
export async function connectToDatabase() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (!connecting) {
    connecting = mongoose
      .connect(env.mongodbUri, {
        autoIndex: false,
        // Coleções nascem no primeiro insert; não precisa de um createCollection por modelo a cada partida.
        autoCreate: false,
        // Serverless: poucas conexões por instância bastam e poupam o limite do cluster.
        maxPoolSize: 10,
        minPoolSize: 1,
        serverSelectionTimeoutMS: 10_000,
        // Fecha conexões ociosas antes do Atlas/NAT derrubá-las (evita erro na 1ª consulta após pausa).
        maxIdleTimeMS: 60_000,
      })
      .catch((error) => {
        connecting = null;
        throw error;
      });
  }
  await connecting;
  console.log(`MongoDB connected: ${mongoose.connection.name}`);

  return mongoose.connection;
}

/** Cria (se faltarem) os índices de todos os modelos registrados, em paralelo entre coleções. */
export async function ensureAllIndexes() {
  await Promise.all(
    mongoose.modelNames().map((name) =>
      mongoose
        .model(name)
        .createIndexes()
        .catch((error: unknown) => console.error(`[indices:${name}]`, error)),
    ),
  );
}

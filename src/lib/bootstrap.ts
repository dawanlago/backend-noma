import mongoose from "mongoose";
import { connectToDatabase, ensureAllIndexes } from "../config/db";
import Company from "../models/Company";
import Organization from "../models/Organization";
import { deactivateEmptyDuplicates, ensurePrimaryOrganization, migrateToOrganizations } from "./organizations";
import { migrateDealsAndProducts } from "./dealMigrations";
import { migrateContacts } from "./contactMigrations";
import { migrateLeadContacts } from "./leadContacts";
import { migrateNoteShares } from "./noteMigrations";
import { seedAdminUser } from "./seedAdmin";
import { seedBackofficeAccounts } from "./seedBackoffice";
import { runWithOrg } from "./tenant";
import {
  migrateFinanceCashbox,
  migrateLeadLastContact,
  migrateLeadStageDates,
  migrateLegacyData,
  migrateNewModules,
  seedFunnelAndMigrateLeads,
  seedOptionLists,
} from "./seedDefaults";

let started: Promise<void> | null = null;

/**
 * Identificador do deploy atual na Vercel (vazio fora dela). Com ele, as migrações e a
 * criação de índices rodam uma vez por deploy, e não a cada partida a frio de função:
 * antes eram ~190 idas ao banco (vários segundos) na primeira requisição de cada instância.
 */
export function deploymentKey(source: NodeJS.ProcessEnv = process.env): string {
  return source.VERCEL_DEPLOYMENT_ID || source.VERCEL_GIT_COMMIT_SHA || source.VERCEL_URL || "";
}

const BOOTSTRAP_RUNS = "bootstrap_runs";

async function alreadyBootstrapped(key: string) {
  if (!key) return false;
  const found = await mongoose.connection.db!.collection(BOOTSTRAP_RUNS).findOne({ _id: key as never }, { projection: { _id: 1 } });
  return Boolean(found);
}

async function markBootstrapped(key: string) {
  if (!key) return;
  await mongoose.connection
    .db!.collection(BOOTSTRAP_RUNS)
    .updateOne({ _id: key as never }, { $set: { at: new Date() } }, { upsert: true })
    .catch((error) => console.error("[bootstrap:marcador]", error));
}

export function bootstrapApp() {
  if (!started) {
    started = (async () => {
      await connectToDatabase();
      const key = deploymentKey();
      if (await alreadyBootstrapped(key)) return;
      await runMigrations();
      await markBootstrapped(key);
    })().catch((error) => {
      started = null;
      throw error;
    });
  }

  return started;
}

/** Índices, seeds e migrações idempotentes (uma vez por deploy; localmente, a cada início). */
async function runMigrations() {
  await ensureAllIndexes();
  // Separação por empresa: os dados de antes ficam na primeira empresa.
  const primary = await ensurePrimaryOrganization();
  await deactivateEmptyDuplicates(primary).catch((error) => console.error("[empresas:duplicada]", error));
  await seedAdminUser();
  await seedBackofficeAccounts();
  // As migrações de dados antigos só valem para a primeira empresa.
  await runWithOrg(primary._id, async () => {
    await seedOptionLists();
    await migrateLegacyData();
    await seedFunnelAndMigrateLeads();
    await migrateNewModules();
    await migrateFinanceCashbox().catch((error) => console.error("[migracao:finance-cashbox-v1]", error));
    await migrateLeadStageDates().catch((error) => console.error("[migracao:lead-stage-dates-v1]", error));
    await migrateLeadLastContact().catch((error) => console.error("[migracao:lead-last-contact-v1]", error));
    await migrateToOrganizations(primary).catch((error) => console.error("[migracao:empresas]", error));
  });
  // Listas de opções novas chegam a todas as empresas.
  const others = await Organization.find({ _id: { $ne: primary._id } }).select("_id").lean();
  for (const org of others) await runWithOrg(org._id, seedOptionLists);
  // Quem criou a negociação e linhas de custo dos produtos: vale para todas as empresas que já existiam.
  for (const org of [primary, ...others]) {
    await runWithOrg(org._id, migrateDealsAndProducts).catch((error) => console.error("[migracao:negociacoes-produtos]", error));
  }
  // Contatos de antes: telefone normalizado (duplicados) e lista de empresas vinculadas.
  for (const org of [primary, ...others]) {
    await runWithOrg(org._id, migrateContacts).catch((error) => console.error("[migracao:contact-links-v1]", error));
  }
  // Negociações de antes: o contato único vira a lista de contatos (vários por negociação).
  for (const org of [primary, ...others]) {
    await runWithOrg(org._id, migrateLeadContacts).catch((error) => console.error("[migracao:lead-contacts-v1]", error));
  }
  // Anotações compartilhadas de antes: viram "só visualizar".
  for (const org of [primary, ...others]) {
    await runWithOrg(org._id, migrateNoteShares).catch((error) => console.error("[migracao:note-share-permission-v1]", error));
  }
  // Remove o índice único antigo de CNPJ: agora ele é opcional.
  await Company.syncIndexes();
}

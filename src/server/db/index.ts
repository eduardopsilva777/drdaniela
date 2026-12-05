import "server-only";

import { notFound } from "next/navigation";

import { getServerEnv } from "@/server/env";
import type { Clinic } from "@/server/tenancy/clinics";
import { getRequestClinic } from "@/server/tenancy/request";

import { createPrismaClient, type DbClient } from "./prisma";

export type { DbClient, DbExecutor } from "./prisma";

const globalForDb = globalThis as unknown as { __crmPrisma?: DbClient; __clinniClinicDbs?: Map<string, DbClient> };

/**
 * Em produção o Prisma não imprime erros por conta própria: essas mensagens
 * podem repetir os argumentos da consulta (nomes, telefones) e não passam pela
 * redação. Os erros continuam sendo lançados e são registrados pelo logger da
 * aplicação, que mascara dados pessoais; `errorFormat: "minimal"` evita que a
 * mensagem do erro carregue a consulta formatada.
 */
function clientOptions() {
  const env = getServerEnv();
  const production = env.NODE_ENV === "production";
  return {
    log: env.NODE_ENV === "development" ? (["warn", "error"] as const) : production ? ([] as const) : (["error"] as const),
    errorFormat: production ? ("minimal" as const) : ("colorless" as const),
  };
}

/**
 * Banco da instalação de uma clínica só (schema de DATABASE_URL). Instância
 * única por processo, reutilizada entre recargas do servidor de desenvolvimento
 * para não esgotar conexões.
 */
export function getDefaultDb(): DbClient {
  if (!globalForDb.__crmPrisma) {
    const { log, errorFormat } = clientOptions();
    globalForDb.__crmPrisma = createPrismaClient(getServerEnv().DATABASE_URL, { log: [...log], errorFormat });
  }
  return globalForDb.__crmPrisma;
}

/** Banco de uma clínica do cadastro: um cliente (e um pool pequeno) por schema. */
export function getClinicDb(clinic: Pick<Clinic, "schemaName">): DbClient {
  // Instalação antiga adotada como clínica: os dados continuam em `public`.
  if (clinic.schemaName === "public") return getDefaultDb();
  const clients = (globalForDb.__clinniClinicDbs ??= new Map());
  let client = clients.get(clinic.schemaName);
  if (!client) {
    const env = getServerEnv();
    const { log, errorFormat } = clientOptions();
    client = createPrismaClient(env.DATABASE_URL, {
      log: [...log],
      errorFormat,
      schema: clinic.schemaName,
      maxConnections: env.CLINIC_DB_POOL_MAX,
    });
    clients.set(clinic.schemaName, client);
  }
  return client;
}

/**
 * Banco da requisição atual. Com várias clínicas, é o schema da clínica do
 * endereço acessado; endereço sem clínica ativa responde 404 — nunca cai no
 * banco de outra clínica.
 */
export async function getDb(): Promise<DbClient> {
  const target = await getRequestClinic();
  if (target.kind === "single") return getDefaultDb();
  if (target.kind === "clinic") return getClinicDb(target.clinic);
  notFound();
}

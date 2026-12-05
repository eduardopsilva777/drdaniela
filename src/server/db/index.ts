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

// -----------------------------------------------------------------------------
// Cloudflare Workers (OpenNext + Hyperdrive)
// -----------------------------------------------------------------------------

/** Contexto da requisição que o OpenNext publica no escopo global (sem importar o pacote dele). */
interface CloudflareRequestContext {
  env: Record<string, unknown>;
  ctx: object;
}

function cloudflareRequest(): { ctx: object; connectionString: string } | null {
  const context = (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] as
    | CloudflareRequestContext
    | undefined;
  const hyperdrive = context?.env.HYPERDRIVE as { connectionString?: string } | undefined;
  return context && hyperdrive?.connectionString ? { ctx: context.ctx, connectionString: hyperdrive.connectionString } : null;
}

/**
 * No Workers, uma conexão aberta numa requisição não pode ser usada em outra.
 * Por isso cada requisição tem os próprios clientes, e quem mantém o pool de
 * conexões com o PostgreSQL é o Hyperdrive. Os clientes são esquecidos junto
 * com a requisição.
 */
const workerClients = new WeakMap<object, Map<string, DbClient>>();

function getWorkerDb(request: { ctx: object; connectionString: string }, schema: string | null): DbClient {
  let clients = workerClients.get(request.ctx);
  if (!clients) {
    clients = new Map();
    workerClients.set(request.ctx, clients);
  }
  const key = schema ?? "";
  let client = clients.get(key);
  if (!client) {
    const { log, errorFormat } = clientOptions();
    client = createPrismaClient(request.connectionString, {
      log: [...log],
      errorFormat,
      maxConnections: 5,
      ...(schema ? { schema } : {}),
    });
    clients.set(key, client);
  }
  return client;
}

/**
 * Banco da instalação de uma clínica só (schema de DATABASE_URL). Instância
 * única por processo, reutilizada entre recargas do servidor de desenvolvimento
 * para não esgotar conexões. No Cloudflare, a conexão vem do Hyperdrive.
 */
export function getDefaultDb(): DbClient {
  const worker = cloudflareRequest();
  if (worker) return getWorkerDb(worker, null);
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
  const worker = cloudflareRequest();
  if (worker) return getWorkerDb(worker, clinic.schemaName);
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

import "server-only";

import { headers } from "next/headers";
import pg from "pg";
import { cache } from "react";

import { getServerEnv } from "@/server/env";

import { clinicTargetFromHost, findClinicBySlug, listClinics, type Clinic } from "./clinics";

/**
 * Clínica da requisição atual, descoberta pelo endereço acessado.
 *
 * - `single`: instalação de uma clínica só (CLINNI_BASE_DOMAIN vazio) — tudo como antes.
 * - `clinic`: endereço de uma clínica ativa do cadastro.
 * - `root`: domínio principal (sem clínica): só rotas gerais, como o agendador.
 * - `unknown`: endereço fora do domínio, clínica inexistente ou desativada.
 */
export type RequestClinic =
  | { kind: "single" }
  | { kind: "clinic"; clinic: Clinic }
  | { kind: "root" }
  | { kind: "unknown" };

interface CachedLookup {
  clinic: Clinic | null;
  expiresAt: number;
}

const globalForTenancy = globalThis as unknown as {
  __clinniRegistryPool?: pg.Pool;
  /** Endereços de clínicas cadastradas. */
  __clinniClinicLookups?: Map<string, CachedLookup>;
  /** Endereços sem clínica (separados: endereços aleatórios não expulsam os reais). */
  __clinniMissingLookups?: Map<string, CachedLookup>;
};

/** Limites da memória de endereços. Ao passar, sai o usado há mais tempo. */
const MAX_CLINIC_LOOKUPS = 1_000;
const MAX_MISSING_LOOKUPS = 1_000;

/** Quanto tempo o cadastro fica em memória: desativar uma clínica vale em até 30 s. */
const LOOKUP_TTL_MS = 30_000;

export function isMultiClinic(): boolean {
  return Boolean(getServerEnv().CLINNI_BASE_DOMAIN);
}

/** Conexão pequena e exclusiva para ler o cadastro de clínicas. */
export function getRegistryPool(): pg.Pool {
  if (!globalForTenancy.__clinniRegistryPool) {
    const url = new URL(getServerEnv().DATABASE_URL);
    url.searchParams.delete("schema");
    globalForTenancy.__clinniRegistryPool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  }
  return globalForTenancy.__clinniRegistryPool;
}

/** Guarda no fim do Map (ordem de inserção = ordem de uso) e corta o mais antigo. */
function remember(map: Map<string, CachedLookup>, slug: string, value: CachedLookup, max: number) {
  map.delete(slug);
  map.set(slug, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}

async function lookupClinic(slug: string): Promise<Clinic | null> {
  const known = (globalForTenancy.__clinniClinicLookups ??= new Map());
  const missing = (globalForTenancy.__clinniMissingLookups ??= new Map());
  const now = Date.now();
  for (const [map, max] of [
    [known, MAX_CLINIC_LOOKUPS],
    [missing, MAX_MISSING_LOOKUPS],
  ] as const) {
    const cached = map.get(slug);
    if (cached && cached.expiresAt > now) {
      remember(map, slug, cached, max);
      return cached.clinic;
    }
  }
  const clinic = await findClinicBySlug(getRegistryPool(), slug);
  // Endereços inexistentes também ficam em memória (evita consultas repetidas),
  // numa lista à parte: uma enxurrada de endereços aleatórios só expulsa outros
  // endereços inexistentes, nunca as clínicas de verdade.
  const entry = { clinic, expiresAt: Date.now() + LOOKUP_TTL_MS };
  if (clinic) {
    missing.delete(slug);
    remember(known, slug, entry, MAX_CLINIC_LOOKUPS);
  } else {
    known.delete(slug);
    remember(missing, slug, entry, MAX_MISSING_LOOKUPS);
  }
  return clinic;
}

/**
 * Endereço acessado: o primeiro X-Forwarded-Host, senão o Host.
 *
 * O X-Forwarded-Host vale sempre (não só com TRUST_PROXY) porque o próprio
 * Next.js depende dele: depois de uma Server Action com `redirect()`, a página
 * de destino é buscada numa requisição interna com Host `localhost`, e só o
 * X-Forwarded-Host guarda o endereço da clínica. Forjar esse cabeçalho não dá
 * acesso a nada: equivale a abrir o endereço da outra clínica, cujas sessões e
 * contas são conferidas no banco DELA; e um navegador não envia esse cabeçalho
 * a pedido de outro site sem autorização (CORS).
 */
export function requestHost(headerList: Headers): string | null {
  const forwarded = headerList.get("x-forwarded-host")?.split(",")[0]?.trim();
  return forwarded || headerList.get("host");
}

/** Resolve a clínica a partir de um endereço (usado também por rotas que recebem o `Request`). */
export async function resolveClinicForHost(host: string | null): Promise<RequestClinic> {
  const baseDomain = getServerEnv().CLINNI_BASE_DOMAIN;
  if (!baseDomain) return { kind: "single" };
  const target = clinicTargetFromHost(host, baseDomain);
  if (target.kind !== "clinic") return target;
  const clinic = await lookupClinic(target.slug);
  return clinic?.isActive ? { kind: "clinic", clinic } : { kind: "unknown" };
}

/** Clínica da requisição atual (memorizada durante a renderização). */
export const getRequestClinic = cache(async (): Promise<RequestClinic> => {
  if (!isMultiClinic()) return { kind: "single" };
  return resolveClinicForHost(requestHost(await headers()));
});

export async function listActiveClinics(): Promise<Clinic[]> {
  return listClinics(getRegistryPool(), { activeOnly: true });
}

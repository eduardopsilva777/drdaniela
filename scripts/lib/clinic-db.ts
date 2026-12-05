import pg from "pg";

import { createPrismaClient, type DbClient } from "../../src/server/db/prisma";
import { findClinicBySlug } from "../../src/server/tenancy/clinics";

/**
 * Banco usado por um comando de linha.
 * - `--clinic <endereço>`: o schema daquela clínica (multi-clínica).
 * - Sem `--clinic`: o schema de DATABASE_URL (instalação de uma clínica só).
 *   Com CLINNI_BASE_DOMAIN definido, `--clinic` é obrigatório, para nenhum
 *   comando gravar no lugar errado por esquecimento.
 */
export async function openScriptDb(clinicSlug: string | undefined): Promise<{ db: DbClient; label: string }> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL não definida.");

  if (!clinicSlug) {
    if (process.env.CLINNI_BASE_DOMAIN?.trim()) {
      throw new Error("Várias clínicas ativas (CLINNI_BASE_DOMAIN): informe a clínica com --clinic <endereço>.");
    }
    return { db: createPrismaClient(databaseUrl), label: "instalação única" };
  }

  const url = new URL(databaseUrl);
  url.searchParams.delete("schema");
  const registry = new pg.Client({ connectionString: url.toString() });
  await registry.connect();
  try {
    const clinic = await findClinicBySlug(registry, clinicSlug.trim().toLowerCase());
    if (!clinic) throw new Error(`Clínica "${clinicSlug}" não encontrada (veja: npm run clinic:list).`);
    if (!clinic.isActive) console.warn(`Atenção: a clínica "${clinic.slug}" está desativada.`);
    const db = clinic.schemaName === "public" ? createPrismaClient(databaseUrl) : createPrismaClient(databaseUrl, { schema: clinic.schemaName });
    return { db, label: `${clinic.name} (${clinic.slug})` };
  } finally {
    await registry.end();
  }
}

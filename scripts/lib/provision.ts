import { spawnSync } from "node:child_process";
import path from "node:path";

import pg from "pg";

import {
  clinicSchemaName,
  ensureClinicRegistry,
  findClinicBySlug,
  isValidClinicSlug,
  quoteSchema,
  registerClinic,
  schemaExists,
  withSchema,
  type Clinic,
} from "../../src/server/tenancy/clinics";

/** Conexão ao banco sem o parâmetro `schema` (o cadastro fica no schema `clinni`). */
export async function connectRegistry(databaseUrl: string): Promise<pg.Client> {
  const url = new URL(databaseUrl);
  url.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  return client;
}

/**
 * Aplica as migrations do Prisma no schema de uma clínica (`prisma migrate
 * deploy` com a URL apontando para o schema). Nunca cria migrations novas.
 */
export function migrateSchema(databaseUrl: string, schemaName: string, options: { quiet?: boolean } = {}): void {
  const cli = path.join(process.cwd(), "node_modules", "prisma", "build", "index.js");
  const result = spawnSync(process.execPath, [cli, "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: withSchema(databaseUrl, schemaName) },
    stdio: options.quiet ? "pipe" : "inherit",
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail = options.quiet ? `\n${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd() : "";
    throw new Error(`As migrations falharam no schema ${schemaName}.${detail}`);
  }
}

/**
 * Cria uma clínica nova: schema próprio, estrutura completa do CRM e cadastro.
 * Se algo falhar depois de criar o schema, o schema recém-criado (vazio de
 * dados) é removido, para a tentativa poder ser repetida.
 */
export async function provisionClinic(
  databaseUrl: string,
  input: { slug: string; name: string },
  options: { quiet?: boolean } = {},
): Promise<Clinic> {
  const slug = input.slug.trim().toLowerCase();
  if (!isValidClinicSlug(slug)) {
    throw new Error("Endereço inválido: use letras minúsculas, números e hífen (2 a 40 caracteres), sem nomes reservados como www ou api.");
  }
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new Error("O nome da clínica deve ter entre 2 e 120 caracteres.");
  const schemaName = clinicSchemaName(slug);

  const db = await connectRegistry(databaseUrl);
  let createdSchema = false;
  try {
    await ensureClinicRegistry(db);
    if (await findClinicBySlug(db, slug)) throw new Error(`Já existe uma clínica com o endereço "${slug}".`);
    if (await schemaExists(db, schemaName)) {
      throw new Error(`O schema ${schemaName} já existe no banco sem estar no cadastro. Confira antes de continuar (nada foi alterado).`);
    }
    await db.query(`CREATE SCHEMA ${quoteSchema(schemaName)}`);
    createdSchema = true;
    migrateSchema(databaseUrl, schemaName, options);
    return await registerClinic(db, { slug, name, schemaName });
  } catch (error) {
    if (createdSchema) await db.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schemaName)} CASCADE`);
    throw error;
  } finally {
    await db.end();
  }
}

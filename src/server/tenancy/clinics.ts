import type pg from "pg";

/**
 * Cadastro central das clínicas (multi-clínica por espaço próprio).
 *
 * Cada clínica tem um schema próprio no PostgreSQL (`clinic_<endereço>`) com
 * TODAS as tabelas do CRM — nada é compartilhado entre clínicas. O cadastro
 * abaixo, no schema `clinni`, só diz qual endereço usa qual schema.
 *
 * Sem `server-only` de propósito: também é usado pelos scripts de linha de
 * comando (criar clínica, migrar todas) e pelos testes.
 */

export const CONTROL_SCHEMA = "clinni";

/** Endereço da clínica: o subdomínio (ex.: `bellavita` em bellavita.clinni.com.br). */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;
const SCHEMA_PATTERN = /^clinic_[a-z0-9_]{1,55}$/;

/** Endereços que nunca podem ser de uma clínica. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "www",
  "app",
  "api",
  "admin",
  "painel",
  "suporte",
  "ajuda",
  "status",
  "mail",
  "email",
  "smtp",
  "ftp",
  "clinni",
  "wysex",
  "localhost",
]);

export interface Clinic {
  id: string;
  slug: string;
  name: string;
  /** Schema do PostgreSQL com os dados da clínica. `public` só para a instalação antiga adotada. */
  schemaName: string;
  isActive: boolean;
  createdAt: Date;
}

/** Algo que executa SQL: `pg.Pool`, `pg.Client` ou `pg.PoolClient`. */
export type Queryable = Pick<pg.Pool, "query">;

export function isValidClinicSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !slug.includes("--") && !RESERVED_SLUGS.has(slug);
}

export function isValidClinicSchema(schemaName: string): boolean {
  return schemaName === "public" || SCHEMA_PATTERN.test(schemaName);
}

/** Schema de uma clínica nova: `clinic_` + endereço com `_` no lugar de `-`. */
export function clinicSchemaName(slug: string): string {
  if (!isValidClinicSlug(slug)) throw new Error("Endereço de clínica inválido.");
  return `clinic_${slug.replace(/-/g, "_")}`;
}

/** Nome de schema seguro para usar em SQL (já validado pelo padrão acima). */
export function quoteSchema(schemaName: string): string {
  if (!isValidClinicSchema(schemaName)) throw new Error("Schema de clínica inválido.");
  return `"${schemaName}"`;
}

export type HostTarget =
  /** O domínio principal (sem clínica): ex.: clinni.com.br. */
  | { kind: "root" }
  | { kind: "clinic"; slug: string }
  /** Endereço que não pertence ao domínio da Clinni ou com formato inválido. */
  | { kind: "unknown" };

/**
 * Descobre a clínica pelo endereço acessado.
 * `bellavita.clinni.com.br` → clínica `bellavita`; `clinni.com.br` ou
 * `www.clinni.com.br` → domínio principal. Em desenvolvimento, com o domínio
 * `localhost`, vale `bellavita.localhost:3000`.
 */
export function clinicTargetFromHost(host: string | null | undefined, baseDomain: string): HostTarget {
  if (!host) return { kind: "unknown" };
  const hostname = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const base = baseDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!hostname || !base) return { kind: "unknown" };
  if (hostname === base || hostname === `www.${base}`) return { kind: "root" };
  if (!hostname.endsWith(`.${base}`)) return { kind: "unknown" };
  const label = hostname.slice(0, -(base.length + 1));
  if (label.includes(".") || !isValidClinicSlug(label)) return { kind: "unknown" };
  return { kind: "clinic", slug: label };
}

/** Mesma URL de conexão, apontando para outro schema (usado pelo Prisma CLI). */
export function withSchema(connectionString: string, schemaName: string): string {
  if (!isValidClinicSchema(schemaName)) throw new Error("Schema de clínica inválido.");
  const url = new URL(connectionString);
  url.searchParams.set("schema", schemaName);
  return url.toString();
}

// -----------------------------------------------------------------------------
// Cadastro (schema `clinni`)
// -----------------------------------------------------------------------------

/**
 * Cria o cadastro, se ainda não existir. Idempotente.
 * A extensão `btree_gist` (exigida pela agenda) fica em `public`, compartilhada:
 * se fosse criada dentro do schema de uma clínica, sumiria junto com ele.
 */
export async function ensureClinicRegistry(db: Queryable): Promise<void> {
  await db.query(`CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public`);
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${CONTROL_SCHEMA}`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS ${CONTROL_SCHEMA}.clinics (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug varchar(40) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$'),
      name varchar(120) NOT NULL CHECK (length(btrim(name)) >= 2),
      schema_name varchar(63) NOT NULL UNIQUE CHECK (schema_name = 'public' OR schema_name ~ '^clinic_[a-z0-9_]+$'),
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
}

interface ClinicRow {
  id: string;
  slug: string;
  name: string;
  schema_name: string;
  is_active: boolean;
  created_at: Date;
}

const COLUMNS = "id, slug, name, schema_name, is_active, created_at";

function toClinic(row: ClinicRow): Clinic {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    schemaName: row.schema_name,
    isActive: row.is_active,
    createdAt: row.created_at,
  };
}

/** Erro do PostgreSQL "tabela não existe" (cadastro ainda não criado). */
function isMissingRegistry(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error.code === "42P01" || error.code === "3F000");
}

export async function findClinicBySlug(db: Queryable, slug: string): Promise<Clinic | null> {
  if (!isValidClinicSlug(slug)) return null;
  try {
    const result = await db.query<ClinicRow>(`SELECT ${COLUMNS} FROM ${CONTROL_SCHEMA}.clinics WHERE slug = $1`, [slug]);
    return result.rows[0] ? toClinic(result.rows[0]) : null;
  } catch (error) {
    if (isMissingRegistry(error)) return null;
    throw error;
  }
}

export async function listClinics(db: Queryable, options: { activeOnly?: boolean } = {}): Promise<Clinic[]> {
  try {
    const result = await db.query<ClinicRow>(
      `SELECT ${COLUMNS} FROM ${CONTROL_SCHEMA}.clinics ${options.activeOnly ? "WHERE is_active" : ""} ORDER BY slug`,
    );
    return result.rows.map(toClinic);
  } catch (error) {
    if (isMissingRegistry(error)) return [];
    throw error;
  }
}

export async function registerClinic(db: Queryable, input: { slug: string; name: string; schemaName: string }): Promise<Clinic> {
  if (!isValidClinicSlug(input.slug)) throw new Error("Endereço de clínica inválido.");
  if (!isValidClinicSchema(input.schemaName)) throw new Error("Schema de clínica inválido.");
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new Error("O nome da clínica deve ter entre 2 e 120 caracteres.");
  const result = await db.query<ClinicRow>(
    `INSERT INTO ${CONTROL_SCHEMA}.clinics (slug, name, schema_name) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
    [input.slug, name, input.schemaName],
  );
  return toClinic(result.rows[0]!);
}

export async function setClinicActive(db: Queryable, slug: string, active: boolean): Promise<boolean> {
  const result = await db.query(`UPDATE ${CONTROL_SCHEMA}.clinics SET is_active = $2, updated_at = now() WHERE slug = $1`, [slug, active]);
  return (result.rowCount ?? 0) > 0;
}

export async function renameClinic(db: Queryable, slug: string, name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 120) throw new Error("O nome da clínica deve ter entre 2 e 120 caracteres.");
  const result = await db.query(`UPDATE ${CONTROL_SCHEMA}.clinics SET name = $2, updated_at = now() WHERE slug = $1`, [slug, trimmed]);
  return (result.rowCount ?? 0) > 0;
}

export async function schemaExists(db: Queryable, schemaName: string): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM information_schema.schemata WHERE schema_name = $1`, [schemaName]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Gestão das clínicas da Clinni (multi-clínica) pela linha de comando.
 * Cada clínica tem um schema próprio no PostgreSQL e um endereço próprio
 * (bellavita.clinni.com.br). Ver docs/multi-clinica.md.
 *
 * Criar clínica (schema, estrutura do CRM e cadastro):
 *   npm run clinic:create -- --slug bellavita --name "Clínica Bella Vita"
 *   depois: npm run user:create -- --clinic bellavita --email … --name "…" --role ADMIN
 *
 * Adotar a instalação antiga (dados já em `public`) como uma clínica:
 *   npm run clinic:adopt -- --slug bellavita --name "Clínica Bella Vita"
 *
 * Listar:            npm run clinic:list
 * Migrar todas:      npm run clinic:migrate        (a cada deploy, depois do backup)
 * Desativar/ativar:  npm run clinic:deactivate -- --slug bellavita   (os dados ficam)
 *                    npm run clinic:activate -- --slug bellavita
 * Renomear:          npm run clinic:rename -- --slug bellavita --name "Novo nome"
 *
 * Nenhum comando apaga dados de clínicas.
 */
import { parseArgs } from "node:util";

import { loadEnvConfig } from "@next/env";

import {
  ensureClinicRegistry,
  findClinicBySlug,
  listClinics,
  registerClinic,
  renameClinic,
  setClinicActive,
} from "../src/server/tenancy/clinics";
import { connectRegistry, migrateSchema, provisionClinic } from "./lib/provision";

loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => {}, error: console.error });

function fail(message: string): never {
  console.error(`\nErro: ${message}\n`);
  process.exit(1);
}

function required(value: string | undefined, flag: string): string {
  if (!value?.trim()) fail(`Informe ${flag}.`);
  return value.trim();
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: { slug: { type: "string" }, name: { type: "string" } },
    strict: true,
  });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail("DATABASE_URL não definida.");

  switch (command) {
    case "create": {
      const clinic = await provisionClinic(databaseUrl, { slug: required(values.slug, "--slug"), name: required(values.name, "--name") });
      console.log(`\nClínica criada: ${clinic.name}`);
      console.log(`  Endereço: ${clinic.slug}.${process.env.CLINNI_BASE_DOMAIN?.trim() || "<CLINNI_BASE_DOMAIN>"}`);
      console.log(`  Schema:   ${clinic.schemaName}`);
      console.log(`\nPróximo passo — primeira conta de administração:`);
      console.log(`  npm run user:create -- --clinic ${clinic.slug} --email … --name "…" --role ADMIN\n`);
      return;
    }
    case "adopt": {
      const db = await connectRegistry(databaseUrl);
      try {
        await ensureClinicRegistry(db);
        const existing = (await listClinics(db)).find((clinic) => clinic.schemaName === "public");
        if (existing) fail(`A instalação antiga já foi adotada como "${existing.slug}".`);
        const tables = await db.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'`);
        if (!tables.rowCount) fail("O schema public não tem as tabelas do CRM: use clinic:create.");
        const clinic = await registerClinic(db, { slug: required(values.slug, "--slug"), name: required(values.name, "--name"), schemaName: "public" });
        console.log(`\nInstalação antiga adotada como "${clinic.slug}" (dados continuam em public).\n`);
      } finally {
        await db.end();
      }
      return;
    }
    case "list": {
      const db = await connectRegistry(databaseUrl);
      try {
        const clinics = await listClinics(db);
        if (clinics.length === 0) {
          console.log("\nNenhuma clínica cadastrada (instalação de uma clínica só).\n");
          return;
        }
        console.log("");
        for (const clinic of clinics) {
          console.log(`  ${clinic.isActive ? "ativa    " : "desativada"}  ${clinic.slug.padEnd(24)} ${clinic.schemaName.padEnd(28)} ${clinic.name}`);
        }
        console.log("");
      } finally {
        await db.end();
      }
      return;
    }
    case "migrate": {
      const db = await connectRegistry(databaseUrl);
      const clinics = await listClinics(db).finally(() => db.end());
      if (clinics.length === 0) fail("Nenhuma clínica cadastrada. Para instalação única, use npm run db:deploy.");
      const failed: string[] = [];
      for (const clinic of clinics) {
        console.log(`\n— ${clinic.slug} (${clinic.schemaName})`);
        try {
          migrateSchema(databaseUrl, clinic.schemaName);
        } catch (error) {
          console.error(error instanceof Error ? error.message : error);
          failed.push(clinic.slug);
        }
      }
      if (failed.length > 0) fail(`Migrations falharam em: ${failed.join(", ")}.`);
      console.log(`\nMigrations aplicadas em ${clinics.length} clínica(s).\n`);
      return;
    }
    case "activate":
    case "deactivate": {
      const slug = required(values.slug, "--slug");
      const db = await connectRegistry(databaseUrl);
      try {
        if (!(await setClinicActive(db, slug, command === "activate"))) fail(`Clínica "${slug}" não encontrada.`);
        console.log(`\nClínica "${slug}" ${command === "activate" ? "ativada" : "desativada (os dados continuam guardados)"}. Vale em até 30 segundos.\n`);
      } finally {
        await db.end();
      }
      return;
    }
    case "rename": {
      const slug = required(values.slug, "--slug");
      const db = await connectRegistry(databaseUrl);
      try {
        if (!(await findClinicBySlug(db, slug))) fail(`Clínica "${slug}" não encontrada.`);
        await renameClinic(db, slug, required(values.name, "--name"));
        console.log(`\nClínica "${slug}" renomeada.\n`);
      } finally {
        await db.end();
      }
      return;
    }
    default:
      fail("Comando desconhecido. Use: create, adopt, list, migrate, activate, deactivate ou rename.");
  }
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));

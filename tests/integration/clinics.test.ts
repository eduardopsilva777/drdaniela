import { randomBytes } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPrismaClient, type DbClient } from "@/server/db/prisma";
import { findClinicBySlug, listClinics, quoteSchema, setClinicActive, type Clinic } from "@/server/tenancy/clinics";

import { connectRegistry, provisionClinic } from "../../scripts/lib/provision";
import { createTestPatient, createTestUser } from "./helpers";
import { assertDisposableTestDatabase } from "./test-database-guard";

/**
 * Multi-clínica: cada clínica num schema próprio, criado pelo mesmo código do
 * comando `npm run clinic:create` (schema + migrations + cadastro).
 */

const url = process.env.TEST_DATABASE_URL!;
assertDisposableTestDatabase(url);

const suffix = randomBytes(3).toString("hex");
const slugA = `testa${suffix}`;
const slugB = `testb${suffix}`;

let registry: pg.Client;
let clinicA: Clinic;
let clinicB: Clinic;
let dbA: DbClient;
let dbB: DbClient;
const extraSchemas: string[] = [];

beforeAll(async () => {
  clinicA = await provisionClinic(url, { slug: slugA, name: "Clínica Teste A" }, { quiet: true });
  clinicB = await provisionClinic(url, { slug: slugB, name: "Clínica Teste B" }, { quiet: true });
  dbA = createPrismaClient(url, { schema: clinicA.schemaName });
  dbB = createPrismaClient(url, { schema: clinicB.schemaName });
  registry = await connectRegistry(url);
});

afterAll(async () => {
  await Promise.all([dbA?.$disconnect(), dbB?.$disconnect()]);
  if (registry) {
    for (const schema of [clinicA?.schemaName, clinicB?.schemaName, ...extraSchemas].filter(Boolean) as string[]) {
      await registry.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schema)} CASCADE`);
    }
    await registry.query(`DELETE FROM clinni.clinics WHERE slug = ANY($1)`, [[slugA, slugB]]);
    await registry.end();
  }
});

describe("cadastro de clínicas", () => {
  it("registra cada clínica com schema próprio", async () => {
    expect(clinicA).toMatchObject({ slug: slugA, schemaName: `clinic_${slugA}`, isActive: true });
    await expect(findClinicBySlug(registry, slugB)).resolves.toMatchObject({ name: "Clínica Teste B", schemaName: `clinic_${slugB}` });
    const slugs = (await listClinics(registry)).map((clinic) => clinic.slug);
    expect(slugs).toEqual(expect.arrayContaining([slugA, slugB]));
  });

  it("recusa endereço repetido ou reservado sem alterar nada", async () => {
    await expect(provisionClinic(url, { slug: slugA, name: "Outra" }, { quiet: true })).rejects.toThrow(/Já existe/);
    await expect(provisionClinic(url, { slug: "www", name: "Reservado" }, { quiet: true })).rejects.toThrow(/Endereço inválido/);
  });

  it("não reaproveita um schema que já existe fora do cadastro (e não o apaga)", async () => {
    const slug = `testc${suffix}`;
    const schema = `clinic_${slug}`;
    extraSchemas.push(schema);
    await registry.query(`CREATE SCHEMA ${quoteSchema(schema)}`);
    await registry.query(`CREATE TABLE ${quoteSchema(schema)}.sentinela (id int)`);
    await expect(provisionClinic(url, { slug, name: "Clínica C" }, { quiet: true })).rejects.toThrow(/já existe/);
    const kept = await registry.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'sentinela'`, [schema]);
    expect(kept.rowCount).toBe(1);
    await expect(findClinicBySlug(registry, slug)).resolves.toBeNull();
  });

  it("desativa e reativa sem apagar dados", async () => {
    await createTestUser(dbB, { email: `pessoa-${suffix}@clinica-b.test` });
    await expect(setClinicActive(registry, slugB, false)).resolves.toBe(true);
    await expect(findClinicBySlug(registry, slugB)).resolves.toMatchObject({ isActive: false });
    await expect(dbB.user.count({ where: { email: `pessoa-${suffix}@clinica-b.test` } })).resolves.toBe(1);
    await setClinicActive(registry, slugB, true);
  });
});

describe("isolamento entre clínicas", () => {
  it("dados gravados numa clínica não aparecem na outra — nem pelo Prisma nem por SQL escrito à mão", async () => {
    const email = `admin-${suffix}@clinica-a.test`;
    await createTestUser(dbA, { email, role: "ADMIN" });
    await createTestPatient(dbA, { fullName: "Paciente Só da A" });

    await expect(dbA.user.count({ where: { email } })).resolves.toBe(1);
    await expect(dbB.user.count({ where: { email } })).resolves.toBe(0);
    await expect(dbB.patient.count({ where: { fullName: "Paciente Só da A" } })).resolves.toBe(0);

    const [rawA] = await dbA.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM users WHERE email = ${email}`;
    const [rawB] = await dbB.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM users WHERE email = ${email}`;
    expect(Number(rawA!.total)).toBe(1);
    expect(Number(rawB!.total)).toBe(0);

    const [path] = await dbB.$queryRaw<Array<{ search_path: string }>>`SHOW search_path`;
    expect(path!.search_path).toBe(clinicB.schemaName);
  });

  it("o mesmo e-mail e o mesmo telefone podem existir em clínicas diferentes", async () => {
    const email = `mesma-${suffix}@pessoa.test`;
    await createTestUser(dbA, { email });
    await createTestUser(dbB, { email });
    await createTestPatient(dbA, { phone: "+5511970009999" });
    await createTestPatient(dbB, { phone: "+5511970009999" });
    await expect(dbB.patient.count({ where: { phone: "+5511970009999" } })).resolves.toBe(1);
  });

  it("as regras do banco (agenda sem sobreposição, auditoria somente inserção) valem no schema da clínica", async () => {
    const professional = await createTestUser(dbA, { role: "PROFESSIONAL" });
    const patient = await createTestPatient(dbA);
    const slot = (start: string, end: string) => ({
      startsAt: new Date(`2026-11-03T${start}:00-03:00`),
      endsAt: new Date(`2026-11-03T${end}:00-03:00`),
    });
    await dbA.appointment.create({ data: { professionalId: professional.id, patientId: patient.id, ...slot("09:00", "10:00") } });
    await expect(
      dbA.appointment.create({ data: { professionalId: professional.id, patientId: patient.id, ...slot("09:30", "10:30") } }),
    ).rejects.toThrow(/appointments_no_overlap/);

    const entry = await dbA.auditLog.create({ data: { action: "auth.logout", actorId: professional.id } });
    await expect(dbA.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });
});

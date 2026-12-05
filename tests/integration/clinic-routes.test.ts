import { randomBytes } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quoteSchema, setClinicActive, type Clinic } from "@/server/tenancy/clinics";

import { connectRegistry, provisionClinic } from "../../scripts/lib/provision";
import { assertDisposableTestDatabase } from "./test-database-guard";

/**
 * Rotas sem sessão com várias clínicas (CLINNI_BASE_DOMAIN): o agendador no
 * domínio principal processa todas as clínicas ativas; no endereço de uma
 * clínica, só ela; endereço desconhecido ou clínica desativada → 404.
 */

const url = process.env.TEST_DATABASE_URL!;
assertDisposableTestDatabase(url);

const BASE = "clinni.test";
const CRON_SECRET = "segredo-do-cron-para-testes-0123456789";
const suffix = randomBytes(3).toString("hex");
const slugs = [`rotasa${suffix}`, `rotasb${suffix}`];

let registry: pg.Client;
let clinics: Clinic[] = [];
let jobs: typeof import("@/app/api/jobs/automation/route");

function cronRequest(host: string) {
  return new Request(`http://${host}/api/jobs/automation`, {
    method: "POST",
    headers: { authorization: `Bearer ${CRON_SECRET}`, "x-forwarded-host": host },
  });
}

beforeAll(async () => {
  process.env.DATABASE_URL = url;
  process.env.CLINNI_BASE_DOMAIN = BASE;
  process.env.CRON_SECRET = CRON_SECRET;
  process.env.WHATSAPP_PROVIDER = "development";
  clinics = [
    await provisionClinic(url, { slug: slugs[0]!, name: "Rotas A" }, { quiet: true }),
    await provisionClinic(url, { slug: slugs[1]!, name: "Rotas B" }, { quiet: true }),
  ];
  registry = await connectRegistry(url);
  jobs = await import("@/app/api/jobs/automation/route");
});

afterAll(async () => {
  if (!registry) return;
  for (const clinic of clinics) await registry.query(`DROP SCHEMA IF EXISTS ${quoteSchema(clinic.schemaName)} CASCADE`);
  await registry.query(`DELETE FROM clinni.clinics WHERE slug = ANY($1)`, [slugs]);
  await registry.end();
});

describe("agendador com várias clínicas", () => {
  it("no domínio principal, processa todas as clínicas ativas", async () => {
    const response = await jobs.POST(cronRequest(BASE));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { clinics: Array<{ clinic: string; ok: boolean }>; failed: number };
    const ours = body.clinics.filter((result) => slugs.includes(result.clinic));
    expect(ours).toEqual([
      expect.objectContaining({ clinic: slugs[0], ok: true }),
      expect.objectContaining({ clinic: slugs[1], ok: true }),
    ]);
  });

  it("no endereço de uma clínica, processa só ela", async () => {
    const response = await jobs.POST(cronRequest(`${slugs[0]}.${BASE}`));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toHaveProperty("reminders");
  });

  it("endereço desconhecido e clínica desativada respondem 404", async () => {
    await expect(jobs.POST(cronRequest(`naoexiste${suffix}.${BASE}`))).resolves.toHaveProperty("status", 404);
    await expect(jobs.POST(cronRequest(`${slugs[0]}.outro-dominio.test`))).resolves.toHaveProperty("status", 404);

    // Endereço ainda não consultado (o cadastro fica 30 s em memória).
    const fresh = `rotasc${suffix}`;
    slugs.push(fresh);
    clinics.push(await provisionClinic(url, { slug: fresh, name: "Rotas C" }, { quiet: true }));
    await setClinicActive(registry, fresh, false);
    await expect(jobs.POST(cronRequest(`${fresh}.${BASE}`))).resolves.toHaveProperty("status", 404);
  });

  it("exige o CRON_SECRET em qualquer endereço", async () => {
    const response = await jobs.POST(
      new Request(`http://${BASE}/api/jobs/automation`, { method: "POST", headers: { authorization: "Bearer errado", "x-forwarded-host": BASE } }),
    );
    expect(response.status).toBe(401);
  });
});

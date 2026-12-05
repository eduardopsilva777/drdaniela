import "server-only";

import { timingSafeEqual } from "node:crypto";

import { getAutomationDependencies } from "@/server/assistant/runtime";
import { recordAudit } from "@/server/audit";
import { getClinicDb, getDefaultDb, type DbClient } from "@/server/db";
import { getServerEnv } from "@/server/env";
import { logger } from "@/server/logger";
import { runAutomationCycle } from "@/server/services/automation";
import type { Clinic } from "@/server/tenancy/clinics";
import { listActiveClinics, requestHost, resolveClinicForHost } from "@/server/tenancy/request";

/**
 * Ciclo de automação disparado por um agendador externo (cron do provedor de
 * hospedagem, GitHub Actions, systemd timer…) a cada poucos minutos:
 *
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://.../api/jobs/automation
 *
 * Com várias clínicas, chamado no domínio principal processa todas as clínicas
 * ativas; no endereço de uma clínica, só ela.
 *
 * Exige CRON_SECRET. Execuções simultâneas são seguras. Com a integração do
 * WhatsApp desativada, nenhuma mensagem é enviada (tarefas da equipe seguem).
 */

function authorized(header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function handleAutomationRequest(request: Request): Promise<Response> {
  const env = getServerEnv();
  if (!env.CRON_SECRET) return Response.json({ error: "not_configured" }, { status: 404 });
  if (!authorized(request.headers.get("authorization"), env.CRON_SECRET)) {
    logger.warn("jobs.automation.unauthorized");
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const target = await resolveClinicForHost(requestHost(request.headers));
  if (target.kind === "unknown") return Response.json({ error: "not_found" }, { status: 404 });

  // Instalação de uma clínica só ou endereço de uma clínica: só ela.
  if (target.kind !== "root") {
    try {
      return Response.json(await runCycle(target.kind === "clinic" ? getClinicDb(target.clinic) : getDefaultDb()));
    } catch (error) {
      logger.error("jobs.automation.failed", { err: error, clinic: target.kind === "clinic" ? target.clinic.slug : undefined });
      return Response.json({ error: "processing_failed" }, { status: 500 });
    }
  }

  // Domínio principal: todas as clínicas ativas, uma de cada vez. A falha de
  // uma não impede as outras.
  let clinics: Clinic[];
  try {
    clinics = await listActiveClinics();
  } catch (error) {
    logger.error("jobs.automation.registry_failed", { err: error });
    return Response.json({ error: "processing_failed" }, { status: 500 });
  }
  const results: Array<{ clinic: string } & ({ ok: true; summary: AutomationSummary } | { ok: false })> = [];
  for (const clinic of clinics) {
    try {
      results.push({ clinic: clinic.slug, ok: true, summary: await runCycle(getClinicDb(clinic)) });
    } catch (error) {
      logger.error("jobs.automation.failed", { err: error, clinic: clinic.slug });
      results.push({ clinic: clinic.slug, ok: false });
    }
  }
  const failed = results.filter((result) => !result.ok).length;
  return Response.json({ clinics: results, failed }, { status: failed > 0 && failed === results.length ? 500 : 200 });
}

type AutomationSummary = Awaited<ReturnType<typeof runAutomationCycle>>;

async function runCycle(db: DbClient): Promise<AutomationSummary> {
  const summary = await runAutomationCycle(db, getAutomationDependencies());
  const touched = summary.reminders.claimed + summary.assistant.claimed + summary.messages.retried;
  if (touched > 0) {
    await recordAudit(db, {
      action: "automation.run",
      metadata: {
        source: "cron",
        reminders: summary.reminders.claimed,
        remindersFailed: summary.reminders.failed,
        assistantRuns: summary.assistant.claimed,
        assistantFailed: summary.assistant.failed,
        retries: summary.messages.retried,
      },
    });
  }
  return summary;
}

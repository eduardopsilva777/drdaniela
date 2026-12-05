import { connection } from "next/server";

import { getClinicDb, getDefaultDb } from "@/server/db";
import { logger } from "@/server/logger";
import { getRegistryPool, getRequestClinic } from "@/server/tenancy/request";

/**
 * Verificação de saúde para monitoramento e orquestradores (Docker, PaaS).
 * Público e sem dados sensíveis: informa apenas se o banco responde.
 * Com várias clínicas: no endereço de uma clínica, testa o banco dela; no
 * domínio principal, testa o cadastro de clínicas.
 */
export async function GET() {
  // Garante execução a cada requisição (nunca pré-renderizado no build).
  await connection();

  const headers = { "Cache-Control": "no-store" };
  const startedAt = performance.now();

  const target = await getRequestClinic();
  if (target.kind === "unknown") return Response.json({ error: "not_found" }, { status: 404, headers });

  try {
    if (target.kind === "root") await getRegistryPool().query("SELECT 1");
    else await (target.kind === "clinic" ? getClinicDb(target.clinic) : getDefaultDb()).$queryRaw`SELECT 1`;
    return Response.json(
      { status: "ok", database: "ok", latencyMs: Math.round(performance.now() - startedAt) },
      { headers },
    );
  } catch (error) {
    logger.error("health.database_unreachable", { err: error });
    return Response.json({ status: "degraded", database: "unreachable" }, { status: 503, headers });
  }
}

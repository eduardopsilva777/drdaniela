import "server-only";

import { startOfMonthKey, todayKey, zonedDateTime } from "@/lib/datetime";
import type { DbExecutor } from "@/server/db/prisma";

/**
 * Gasto com o provedor de IA no mês (fuso da clínica), em micro-dólares:
 * o atendimento (execuções do assistente) mais os testes da base de
 * conhecimento, que não têm execução própria e ficam registrados na auditoria.
 */
export async function monthlyAiSpendMicros(db: DbExecutor, timeZone: string, now: Date): Promise<number> {
  const monthStart = zonedDateTime(startOfMonthKey(todayKey(timeZone, now)), "00:00", timeZone);
  const [runs, tests] = await Promise.all([
    db.assistantRun.aggregate({ where: { createdAt: { gte: monthStart } }, _sum: { costMicros: true } }),
    db.$queryRaw<Array<{ total: bigint | number | null }>>`
      SELECT COALESCE(SUM((metadata->>'costMicros')::bigint), 0) AS total
      FROM audit_logs
      WHERE action = 'assistant.test' AND created_at >= ${monthStart} AND metadata ? 'costMicros'
    `,
  ]);
  return (runs._sum.costMicros ?? 0) + Number(tests[0]?.total ?? 0);
}

export async function monthlyBudgetExceeded(db: DbExecutor, timeZone: string, now: Date, budgetUsd: number): Promise<boolean> {
  return (await monthlyAiSpendMicros(db, timeZone, now)) >= Math.round(budgetUsd * 1_000_000);
}

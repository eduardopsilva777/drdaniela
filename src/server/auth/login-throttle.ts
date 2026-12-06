import type { DbClient, DbExecutor } from "@/server/db/prisma";

/**
 * Limite de tentativas de login (proteção contra força bruta), com janela deslizante.
 *
 * - Por e-mail: sempre ativo. Um login bem-sucedido zera a contagem.
 * - Por IP: ativo apenas quando o IP é confiável (Cloudflare ou TRUST_PROXY=true),
 *   pois sem isso o IP pode ser forjado pelo cliente.
 * - Contra bloqueio proposital: com IP confiável, quem entra de um IP de onde
 *   essa conta já entrou com sucesso (últimos 30 dias) só é barrado pelas
 *   falhas vindas desse mesmo IP. Um terceiro errando a senha de outro lugar
 *   não tranca a pessoa; de IPs desconhecidos o limite por e-mail segue valendo.
 *
 * Tentativas bloqueadas não contam como falha (nenhuma senha foi verificada),
 * para não prolongar indefinidamente o bloqueio de quem está legitimamente aguardando.
 *
 * Use `reserveLoginAttempt` antes de conferir uma senha: a checagem e o
 * registro da tentativa acontecem sob uma trava por e-mail, para requisições
 * paralelas não passarem todas pela mesma contagem.
 */

export interface LoginThrottlePolicy {
  windowMs: number;
  maxFailuresPerEmail: number;
  maxFailuresPerIp: number;
  ipLimitEnabled: boolean;
  /** Por quanto tempo um IP com login bem-sucedido conta como conhecido da conta. */
  knownIpWindowMs: number;
}

export const DEFAULT_LOGIN_THROTTLE_POLICY: LoginThrottlePolicy = {
  windowMs: 15 * 60 * 1000,
  maxFailuresPerEmail: 5,
  maxFailuresPerIp: 20,
  ipLimitEnabled: false,
  knownIpWindowMs: 30 * 24 * 60 * 60 * 1000,
};

export type ThrottleDecision =
  | { allowed: true }
  | { allowed: false; scope: "email" | "ip"; retryAfterSeconds: number };

function secondsUntil(target: number, now: Date): number {
  return Math.max(1, Math.ceil((target - now.getTime()) / 1000));
}

export async function checkLoginThrottle(
  db: DbExecutor,
  input: { email: string; ipAddress: string | null },
  policy: LoginThrottlePolicy,
  now: Date = new Date(),
  options: { countLaterAttempts?: boolean } = {},
): Promise<ThrottleDecision> {
  const windowStart = new Date(now.getTime() - policy.windowMs);
  // Na reserva, tentativas gravadas por requisições paralelas podem ter horário
  // um pouco posterior a `now` (calculado antes de esperar a trava): contam também.
  const upTo = options.countLaterAttempts ? {} : { lte: now };

  const lastSuccess = await db.loginAttempt.findFirst({
    where: { email: input.email, success: true, createdAt: { gt: windowStart } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });

  const trustedIp = policy.ipLimitEnabled ? input.ipAddress : null;
  const knownIp = trustedIp
    ? await db.loginAttempt.findFirst({
        where: {
          email: input.email,
          ipAddress: trustedIp,
          success: true,
          createdAt: { gt: new Date(now.getTime() - policy.knownIpWindowMs), lte: now },
        },
        select: { id: true },
      })
    : null;

  const emailFailures = await db.loginAttempt.findMany({
    where: {
      email: input.email,
      success: false,
      createdAt: { gt: lastSuccess?.createdAt ?? windowStart, ...upTo },
      // IP conhecido da conta: só as falhas dele contam (ver o topo do arquivo).
      ...(knownIp ? { ipAddress: trustedIp } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: policy.maxFailuresPerEmail,
    select: { createdAt: true },
  });

  if (emailFailures.length >= policy.maxFailuresPerEmail) {
    const oldestCounted = emailFailures[emailFailures.length - 1]!.createdAt;
    return {
      allowed: false,
      scope: "email",
      retryAfterSeconds: secondsUntil(oldestCounted.getTime() + policy.windowMs, now),
    };
  }

  if (policy.ipLimitEnabled && input.ipAddress) {
    const ipFailures = await db.loginAttempt.findMany({
      where: {
        ipAddress: input.ipAddress,
        success: false,
        createdAt: { gt: windowStart, ...upTo },
      },
      orderBy: { createdAt: "desc" },
      take: policy.maxFailuresPerIp,
      select: { createdAt: true },
    });

    if (ipFailures.length >= policy.maxFailuresPerIp) {
      const oldestCounted = ipFailures[ipFailures.length - 1]!.createdAt;
      return {
        allowed: false,
        scope: "ip",
        retryAfterSeconds: secondsUntil(oldestCounted.getTime() + policy.windowMs, now),
      };
    }
  }

  return { allowed: true };
}

export async function recordLoginAttempt(
  db: DbExecutor,
  input: { email: string; ipAddress: string | null; success: boolean },
  now: Date = new Date(),
): Promise<void> {
  await db.loginAttempt.create({
    data: {
      email: input.email,
      ipAddress: input.ipAddress,
      success: input.success,
      createdAt: now,
    },
  });
}

export type LoginReservation =
  | { allowed: true; attemptId: string }
  | { allowed: false; scope: "email" | "ip"; retryAfterSeconds: number };

/**
 * Confere o limite e, se permitido, já grava a tentativa como falha — tudo sob
 * uma trava por e-mail (pg_advisory_xact_lock). Depois de verificar a senha:
 * sucesso → `markLoginAttemptSucceeded`; falha → nada a fazer (já contou).
 * Sem a trava, N requisições simultâneas liam "menos de 5 falhas" e testavam
 * N senhas na mesma janela.
 */
export async function reserveLoginAttempt(
  db: DbClient,
  input: { email: string; ipAddress: string | null },
  policy: LoginThrottlePolicy,
  now: Date = new Date(),
): Promise<LoginReservation> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`login:${input.email}`}))`;
    const decision = await checkLoginThrottle(tx, input, policy, now, { countLaterAttempts: true });
    if (!decision.allowed) return decision;
    const attempt = await tx.loginAttempt.create({
      data: { email: input.email, ipAddress: input.ipAddress, success: false, createdAt: now },
      select: { id: true },
    });
    return { allowed: true as const, attemptId: attempt.id };
  });
}

/** Marca como bem-sucedida a tentativa reservada (zera a contagem do e-mail). */
export async function markLoginAttemptSucceeded(db: DbExecutor, attemptId: string): Promise<void> {
  await db.loginAttempt.update({ where: { id: attemptId }, data: { success: true } });
}

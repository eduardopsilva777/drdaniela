import "server-only";

import { isIP } from "node:net";

import { headers } from "next/headers";

import { getServerEnv } from "@/server/env";
import { isCloudflareWorkers } from "@/server/runtime";

/**
 * Extrai o IP do cliente do cabeçalho X-Forwarded-For.
 *
 * Usa a entrada mais à direita: é a adicionada pelo salto mais próximo do
 * servidor (o proxy reverso, quando existe; ou o próprio Next.js, que preenche
 * o cabeçalho com o IP do socket quando ele não vem na requisição).
 * Sem proxy reverso confiável o valor pode ser forjado — por isso só é usado
 * com TRUST_PROXY=true (ver `resolveClientIp`).
 */
export function extractClientIp(forwardedFor: string | null | undefined): string | null {
  if (!forwardedFor) return null;
  const candidate = forwardedFor
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  return candidate && isIP(candidate) !== 0 ? candidate : null;
}

/**
 * IP do cliente só de uma fonte confiável:
 * - no Cloudflare Workers, o `CF-Connecting-IP`, que a borda do Cloudflare
 *   sempre sobrescreve (o cliente não consegue forjar);
 * - atrás de um proxy reverso que sobrescreve o X-Forwarded-For
 *   (`TRUST_PROXY=true`), a entrada mais à direita dele.
 * Sem nenhuma das duas, devolve null: um IP que o cliente escolhe não serve
 * nem para o limite de tentativas nem para a auditoria.
 */
export function resolveClientIp(
  headerList: Pick<Headers, "get">,
  source: { cloudflare: boolean; trustProxy: boolean },
): string | null {
  if (source.cloudflare) {
    const ip = headerList.get("cf-connecting-ip")?.trim();
    return ip && isIP(ip) !== 0 ? ip : null;
  }
  return source.trustProxy ? extractClientIp(headerList.get("x-forwarded-for")) : null;
}

/** Há uma fonte confiável para o IP do cliente (ver `resolveClientIp`). */
export function hasTrustedClientIp(): boolean {
  return isCloudflareWorkers() || getServerEnv().TRUST_PROXY;
}

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export async function getRequestMeta(): Promise<RequestMeta> {
  const headerList = await headers();
  const userAgent = headerList.get("user-agent");
  return {
    ipAddress: resolveClientIp(headerList, { cloudflare: isCloudflareWorkers(), trustProxy: getServerEnv().TRUST_PROXY }),
    userAgent: userAgent ? userAgent.slice(0, 255) : null,
  };
}

import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

/**
 * Telefones são guardados sempre em E.164 (ex.: +5511987654321), o que permite
 * deduplicar contatos e falar com a API do WhatsApp. Números sem DDI são
 * interpretados como brasileiros.
 */

export function normalizePhone(input: string, defaultCountry: CountryCode = "BR"): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 32) return null;
  const parsed = parsePhoneNumberFromString(trimmed, defaultCountry);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number;
}

/** Exibição: formato nacional para números brasileiros, internacional para os demais. */
export function formatPhone(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.country === "BR" ? parsed.formatNational() : parsed.formatInternational();
}

/** Apenas os dígitos digitados — usado para buscar telefones por trecho. */
export function phoneDigits(input: string): string {
  return input.replace(/\D/g, "");
}

/** Link para conversar no WhatsApp a partir do número em E.164. */
export function whatsappLink(e164: string): string {
  return `https://wa.me/${phoneDigits(e164)}`;
}

/**
 * Formas equivalentes de um celular brasileiro. A Meta às vezes identifica o
 * WhatsApp sem o nono dígito (+55 DD 8 dígitos) enquanto o cadastro tem o
 * número com o 9 — ou o contrário. Fixos (8 dígitos começando com 2 a 5) e
 * números de outros países não têm variação.
 */
export function phoneVariants(e164: string): string[] {
  const match = /^\+55(\d{2})(\d{8,9})$/.exec(e164);
  if (!match) return [e164];
  const [, ddd, local] = match as unknown as [string, string, string];
  if (local.length === 9 && local.startsWith("9")) return [e164, `+55${ddd}${local.slice(1)}`];
  if (local.length === 8 && /^[6-9]/.test(local)) return [e164, `+55${ddd}9${local}`];
  return [e164];
}

/** Mesmo telefone, considerando o nono dígito dos celulares brasileiros. */
export function samePhone(a: string, b: string): boolean {
  return a === b || phoneVariants(a).includes(b);
}

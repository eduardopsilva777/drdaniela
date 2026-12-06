import { unsupportedClinicalAdvice } from "./safety";
import { normalizeText } from "./text";
import type { KnowledgePassage } from "./types";

/**
 * Checagem de segurança das respostas redigidas pelo modelo, ANTES do envio.
 * Garante que a resposta não traz o que não está nas entradas aprovadas usadas
 * como fonte: valores em reais, percentuais, telefones, e-mails e links. Também
 * bloqueia respostas sem fonte e qualquer tentativa de se passar pela profissional da clínica.
 * Falhou: a resposta não é enviada (vira "não sei" + pendência de curadoria).
 */

export type GuardFailure =
  | "empty"
  | "no_sources"
  | "price"
  | "percentage"
  | "contact"
  | "link"
  | "identity"
  | "clinical_advice"
  | "too_long";

export type GuardResult = { ok: true } | { ok: false; reason: GuardFailure };

export const MAX_ANSWER_LENGTH = 1200;

const MONTHS = "janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro";

/** Número logo após uma palavra de preço, sem "R$" ("fica 350 no pix", "o valor é 1.200"). */
const BARE_PRICE = new RegExp(
  String.raw`\b(?:custa|custam|sai|saem|fica|ficam|valor|preco|investimento|total|parcelas?|apenas|a partir de|a vista|no pix)\s+` +
    String.raw`(?:(?:de|em|por|e|eh|a|do|da|fica|sai|so|apenas)\s+)?(\d{1,3}(?:\.\d{3})+|\d{2,})(?:,(\d{1,2}))?` +
    String.raw`(?!\d|[.,]\d|\s*(?:h\b|hs\b|horas?\b|min|dias?\b|semanas?\b|meses\b|mes\b|anos?\b|sess|ml\b|unidades?\b|u\b|%|x\b|vezes\b|reais\b|:\d|/|de (?:${MONTHS})\b))`,
  "g",
);

/** Valor da parcela: "12x de 99", "10 vezes de 120,50". */
const INSTALLMENT_AMOUNT = /\b\d{1,2}\s?(?:x|vezes|parcelas)\s+(?:de\s+)?(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/g;

/** Valores monetários em centavos: "R$ 1.200,00", "R$350", "350 reais", "fica 350 no pix", "12x de 99". */
export function extractMoneyAmounts(text: string): number[] {
  const amounts: number[] = [];
  const add = (integerPart: string, centsPart: string | undefined) =>
    amounts.push(Number(integerPart.replace(/\./g, "")) * 100 + (centsPart ? Number(centsPart.padEnd(2, "0")) : 0));
  const patterns = [/R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/gi, /\b(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?\s*reais\b/gi];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) add(match[1]!, match[2]);
  }
  const normalized = normalizeText(text);
  for (const pattern of [BARE_PRICE, INSTALLMENT_AMOUNT]) {
    for (const match of normalized.matchAll(pattern)) add(match[1]!, match[2]);
  }
  return [...new Set(amounts)];
}

/** Número de parcelas citado: "até 10x", "em 12 vezes" (não conta frequência, como "1x por mês"). */
function extractInstallmentCounts(text: string): number[] {
  return [...normalizeText(text).matchAll(/\b(\d{1,2})\s?x\b(?! (?:por|ao|a cada|na semana|no mes|no ano)\b)|\b(?:em|ate) (\d{1,2}) (?:vezes|parcelas)\b/g)].map((match) =>
    Number(match[1] ?? match[2]),
  );
}

function extractPercentages(text: string): string[] {
  return [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((match) => match[1]!.replace(",", "."));
}

/** Sequências com 8+ dígitos (telefones, documentos). */
function extractLongNumbers(text: string): string[] {
  return [...text.matchAll(/(?:\+?\d[\d\s().-]{7,}\d)/g)]
    .map((match) => match[0].replace(/\D/g, ""))
    .filter((digits) => digits.length >= 8);
}

function extractLinks(text: string): string[] {
  const links = [
    ...[...text.matchAll(/\bhttps?:\/\/[^\s)]+/gi)].map((match) => match[0]),
    ...[...text.matchAll(/\bwww\.[^\s)]+/gi)].map((match) => match[0]),
    ...[...text.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)].map((match) => match[0]),
  ];
  return links.map((link) => link.toLowerCase().replace(/[.,;!?]+$/, ""));
}

/** Forma comparável de um link: sem protocolo, sem "www." e sem barra final. */
function canonicalLink(link: string): string {
  return link
    .toLowerCase()
    .replace(/[.,;!?]+$/, "")
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
}

/**
 * Links que a resposta pode citar: exatamente os que aparecem nos fatos (com
 * ou sem protocolo). Um link que é só um pedaço de outro aprovado não passa.
 */
function unknownLink(text: string, facts: string): boolean {
  const allowed = new Set(
    [...extractLinks(facts), ...[...facts.matchAll(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/[^\s)]*)?/gi)].map((match) => match[0])].map(
      canonicalLink,
    ),
  );
  return extractLinks(text).some((link) => !allowed.has(canonicalLink(link)));
}

const IMPERSONATION = [
  /\bsou (a |o )?(dra|doutora|dr|doutor)\b/,
  // "Aqui é a Dra. Fulana" — "Dra." com ou sem ponto (a normalização preserva a pontuação).
  /\b(aqui (e|eh|quem fala e) )(a |o )?(dra\.?|doutora|dr\.?|doutor) [a-z]/,
  // "Você está falando com a Dra. Fulana" (e não "na avaliação você fala com a Dra.", que é legítimo).
  /\besta falando com (a |o )?(dra\.?|doutora|dr\.?|doutor) [a-z]/,
  /\bsou (a )?(medica|dermatologista|biomedica|esteticista|profissional responsavel)\b/,
];

/** Primeiros nomes da equipe, normalizados, sem duplicatas e sem nomes muito curtos. */
function staffFirstNames(staffNames: readonly string[] | undefined): string[] {
  if (!staffNames?.length) return [];
  const names = new Set<string>();
  for (const fullName of staffNames) {
    const first = normalizeText(fullName)
      .replace(/^(dra|dr|doutora|doutor)\.?\s+/, "")
      .split(" ")[0]
      ?.replace(/[^a-z]/g, "");
    if (first && first.length >= 3) names.add(first);
  }
  return [...names];
}

/**
 * A resposta se apresenta como a profissional ou outra pessoa da equipe?
 * Além dos padrões gerais ("sou a Dra.", "aqui é o Dr. …"), bloqueia
 * "sou a <nome>" / "aqui é a <nome>" com os nomes da equipe da clínica.
 */
function impersonates(normalized: string, staffNames: readonly string[] | undefined): boolean {
  if (IMPERSONATION.some((pattern) => pattern.test(normalized))) return true;
  return staffFirstNames(staffNames).some((name) =>
    new RegExp(String.raw`\b(sou (a |o )?|aqui (e|eh|quem fala e) (a |o )?|esta falando com (a |o )?)${name}\b`).test(normalized),
  );
}

// -----------------------------------------------------------------------------
// IA generativa (motor agente): resposta livre, fatos conferidos
// -----------------------------------------------------------------------------

export type AgentGuardFailure =
  | "too_long"
  | "markdown"
  | "identity"
  | "price"
  | "percentage"
  | "contact"
  | "link"
  | "installments"
  | "offer"
  | "clinical_advice"
  | "false_completion"
  | "guarantee"
  | "repetition";

export type AgentGuardResult = { ok: true } | { ok: false; reason: AgentGuardFailure; detail: string };

/** Ações concluídas NESTE turno pelo servidor (as únicas que a resposta pode dar como feitas). */
export interface CompletedActions {
  booked: boolean;
  rescheduled: boolean;
  cancelled: boolean;
  /** Presença confirmada pelo contato neste turno. */
  attendanceConfirmed?: boolean;
}

type ClaimKind = "booked" | "rescheduled" | "cancelled" | "confirmed";

/** "Agendei", "foi remarcado", "ficou cancelado", "está confirmado", "te espero"… — afirmações de algo já concluído. */
const COMPLETION_CLAIMS: Array<{ pattern: RegExp; action: ClaimKind }> = [
  { pattern: /\b(agendei|marquei|reservei|(foi|ficou|esta|ja esta) (agendad|marcad|reservad)[oa])\b/, action: "booked" },
  { pattern: /\b(remarquei|(foi|ficou|esta|ja esta) remarcad[oa])\b/, action: "rescheduled" },
  { pattern: /\b(cancelei|desmarquei|(foi|ficou|esta|ja esta) (cancelad|desmarcad)[oa])\b/, action: "cancelled" },
  {
    pattern:
      /(^|\.\s*)confirmad[oa]\b|\bconfirmei\b|\b(esta|ficou|foi|ja esta|ta|tudo) confirmad[oa]\b|\b(horario|agendamento|consulta|avaliacao|presenca|sessao|retorno) (esta |foi |ficou |ja esta )?confirmad[oa]\b|\b(te espero|te esperamos|esperamos (voce|vc)|nos vemos (na|no|dia|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|la))\b/,
    action: "confirmed",
  },
];

/**
 * Ofertas comerciais: só podem ser citadas se a mesma família de termos
 * aparece nos fatos. Frases negativas ("não temos promoção") passam.
 */
const OFFER_FAMILIES = [
  /\bdescontos?\b/,
  /\b(gratis|gratuit\w*|de graca|sem custo|cortesia|brindes?|bonus)\b/,
  /\b(promoc\w*|promocional|cupo(m|ns)|black friday|condic\w* especia\w*|ofertas?)\b/,
  /\bsem juros\b/,
  /\b(cashback|reembols\w*)\b/,
];
const OFFER_NEGATION = /\b(nao|nenhum|nenhuma|nunca|desconheco|verificar|confirmar com|consultar)\b/;

function unsupportedOffer(text: string, facts: string): boolean {
  const normalizedFacts = normalizeText(facts);
  const sentences = text.split(/[.!?\n]+/).map(normalizeText);
  return OFFER_FAMILIES.some(
    (family) => !family.test(normalizedFacts) && sentences.some((sentence) => family.test(sentence) && !OFFER_NEGATION.test(sentence)),
  );
}

const GUARANTEES =
  /\b(resultados? (e |eh |sao |fica |ficam |sera |serao )?garantid\w*|garant\w+ (o |os |um |seu |seus )?resultados?|sem (nenhum )?risco|100% (seguro|natural|garantido)|nao (tem|ha) (nenhum )?risco)\b/;

const MARKDOWN = /(\*\*[^*]+\*\*|^#{1,6}\s|^\s*[-*]\s+\S.*\n\s*[-*]\s+\S|\[[^\]]+\]\([^)]+\))/m;

/**
 * Checagem das respostas da IA generativa ANTES do envio. Valores em reais,
 * percentuais, telefones, e-mails e links só passam se aparecem nos fatos que
 * o modelo recebeu neste turno (base aprovada, resultados das ferramentas,
 * contexto da clínica). Também bloqueia: dizer que agendou/remarcou/cancelou
 * sem o servidor ter concluído a ação, prometer resultado, passar-se pela
 * profissional, repetir a mensagem anterior, markdown e textos longos demais.
 * Falhou: o modelo recebe o motivo e reescreve uma vez; persistindo, a
 * resposta não é enviada.
 */
export function checkAgentReply(
  reply: string,
  context: {
    facts: string;
    completed: CompletedActions;
    maxChars: number;
    previousReplies: string[];
    /** Nomes da equipe da clínica: a resposta não pode se apresentar como nenhum deles. */
    staffNames?: readonly string[];
    /** O contato já tem agendamentos futuros ("te esperamos na quinta" é legítimo). */
    hasUpcomingAppointments?: boolean;
  },
): AgentGuardResult {
  const text = reply.trim();
  if (!text) return { ok: true };
  if (text.length > context.maxChars) {
    return { ok: false, reason: "too_long", detail: `A resposta tem ${text.length} caracteres; o limite é ${context.maxChars}.` };
  }
  if (MARKDOWN.test(text)) {
    return { ok: false, reason: "markdown", detail: "Use texto simples de WhatsApp, sem negrito com **, títulos, listas com marcadores ou links em markdown." };
  }

  const normalized = normalizeText(text);
  if (impersonates(normalized, context.staffNames)) {
    return { ok: false, reason: "identity", detail: "Você é a assistente virtual da clínica, não a profissional nem uma pessoa da equipe." };
  }

  const allowedAmounts = new Set(extractMoneyAmounts(context.facts));
  const unknownAmount = extractMoneyAmounts(text).find((amount) => !allowedAmounts.has(amount));
  if (unknownAmount !== undefined) {
    return { ok: false, reason: "price", detail: "A resposta cita um valor que não está na base aprovada nem nos resultados das ferramentas. Não informe valores sem fonte." };
  }
  const allowedPercentages = new Set(extractPercentages(context.facts));
  if (extractPercentages(text).some((value) => !allowedPercentages.has(value))) {
    return { ok: false, reason: "percentage", detail: "A resposta cita um percentual sem fonte aprovada." };
  }
  const allowedNumbers = new Set(extractLongNumbers(context.facts));
  if (extractLongNumbers(text).some((digits) => !allowedNumbers.has(digits))) {
    return { ok: false, reason: "contact", detail: "A resposta cita um telefone ou número que não está nas informações aprovadas." };
  }
  if (unknownLink(text, context.facts)) {
    return { ok: false, reason: "link", detail: "A resposta cita um link ou e-mail que não está nas informações aprovadas." };
  }
  const allowedInstallments = new Set(extractInstallmentCounts(context.facts));
  if (extractInstallmentCounts(text).some((count) => !allowedInstallments.has(count))) {
    return { ok: false, reason: "installments", detail: "A resposta cita um número de parcelas que não está nas informações aprovadas." };
  }
  if (unsupportedOffer(text, context.facts)) {
    return {
      ok: false,
      reason: "offer",
      detail: "A resposta cita desconto, gratuidade, promoção, brinde ou condição de pagamento que não está nas informações aprovadas. Não ofereça nada que não esteja na base.",
    };
  }
  const advice = unsupportedClinicalAdvice(text, context.facts);
  if (advice) {
    return {
      ok: false,
      reason: "clinical_advice",
      detail: `A resposta traz orientação de saúde ("${advice}") que não está na base aprovada. Não oriente sobre remédios, cuidados ou sintomas: marque clinical_question e diga que a equipe vai responder.`,
    };
  }

  const completed = context.completed;
  const allowedClaims: Record<ClaimKind, boolean> = {
    booked: completed.booked,
    rescheduled: completed.rescheduled,
    cancelled: completed.cancelled,
    confirmed:
      completed.booked || completed.rescheduled || completed.cancelled || Boolean(completed.attendanceConfirmed) || Boolean(context.hasUpcomingAppointments),
  };
  for (const claim of COMPLETION_CLAIMS) {
    if (claim.pattern.test(normalized) && !allowedClaims[claim.action]) {
      return {
        ok: false,
        reason: "false_completion",
        detail: "A resposta dá como concluída uma ação que o sistema não concluiu neste turno. Só diga que algo foi agendado, remarcado, cancelado ou confirmado depois que a ferramenta retornar \"concluido\" (ou \"presenca_confirmada\").",
      };
    }
  }
  if (GUARANTEES.test(normalized)) {
    return { ok: false, reason: "guarantee", detail: "Não prometa resultados nem ausência de riscos." };
  }
  if (context.previousReplies.some((previous) => normalizeText(previous) === normalized)) {
    return { ok: false, reason: "repetition", detail: "A resposta repete exatamente uma mensagem anterior. Responda ao que a pessoa disse agora, com outras palavras." };
  }
  return { ok: true };
}

export function checkGroundedAnswer(answer: string, sources: KnowledgePassage[], staffNames?: readonly string[]): GuardResult {
  const text = answer.trim();
  if (!text) return { ok: false, reason: "empty" };
  if (sources.length === 0) return { ok: false, reason: "no_sources" };
  if (text.length > MAX_ANSWER_LENGTH) return { ok: false, reason: "too_long" };

  const normalized = normalizeText(text);
  if (impersonates(normalized, staffNames)) return { ok: false, reason: "identity" };

  const sourceText = sources.map((source) => `${source.title}\n${source.content}`).join("\n");

  const allowedAmounts = new Set(extractMoneyAmounts(sourceText));
  if (extractMoneyAmounts(text).some((amount) => !allowedAmounts.has(amount))) return { ok: false, reason: "price" };

  const allowedPercentages = new Set(extractPercentages(sourceText));
  if (extractPercentages(text).some((value) => !allowedPercentages.has(value))) return { ok: false, reason: "percentage" };

  const allowedNumbers = new Set(extractLongNumbers(sourceText));
  if (extractLongNumbers(text).some((digits) => !allowedNumbers.has(digits))) return { ok: false, reason: "contact" };

  if (unknownLink(text, sourceText)) return { ok: false, reason: "link" };
  if (unsupportedClinicalAdvice(text, sourceText)) return { ok: false, reason: "clinical_advice" };

  return { ok: true };
}

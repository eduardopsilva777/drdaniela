/**
 * Separa o histórico de uma conversa das mensagens do contato ainda sem
 * resposta, para o turno do assistente.
 *
 * Não basta a ordem de chegada: uma resposta pode ter sido criada DEPOIS de uma
 * mensagem nova do contato (ex.: "oi" → a IA ainda responde → "quanto custa?"
 * chega no meio). Pela ordem, "quanto custa?" pareceria respondida (há uma
 * resposta depois dela) ou, cortando na mensagem que disparou a execução, a
 * resposta ao "oi" sumiria e o "oi" seria respondido de novo.
 *
 * Regras:
 * - Sem resposta: mensagens do contato até a que disparou esta execução, depois
 *   da última mensagem enviada ANTES dela e depois da última mensagem já tratada
 *   por uma execução concluída (`handled`).
 * - Histórico: todo o resto até agora (inclusive respostas criadas depois da
 *   mensagem que disparou), menos mensagens do contato mais novas que ela — essas
 *   têm a própria execução.
 */

export interface WindowMessage {
  id: string;
  direction: "INBOUND" | "OUTBOUND";
  createdAt: Date;
}

/** `a` é posterior a `b` (mesma ordem da consulta: data e, no empate, id). */
function isAfter(a: { createdAt: Date; id: string }, b: { createdAt: Date; id: string }): boolean {
  const diff = a.createdAt.getTime() - b.createdAt.getTime();
  return diff > 0 || (diff === 0 && a.id > b.id);
}

export function splitConversation<M extends WindowMessage>(
  chronological: readonly M[],
  options: { triggerId: string | null; handled: { id: string; createdAt: Date } | null; maxUnanswered?: number },
): { history: M[]; unanswered: M[] } {
  const maxUnanswered = options.maxUnanswered ?? 5;
  if (!options.triggerId) return { history: [...chronological], unanswered: [] };

  const foundIndex = chronological.findIndex((message) => message.id === options.triggerId);
  const triggerIndex = foundIndex >= 0 ? foundIndex : chronological.length - 1;
  const trigger = chronological[triggerIndex];
  if (!trigger) return { history: [], unanswered: [] };

  let lastOutboundBefore = -1;
  for (let index = triggerIndex; index >= 0; index -= 1) {
    if (chronological[index]!.direction === "OUTBOUND") {
      lastOutboundBefore = index;
      break;
    }
  }

  const candidates = chronological
    .slice(lastOutboundBefore + 1, triggerIndex + 1)
    .filter((message) => message.direction === "INBOUND" && (!options.handled || isAfter(message, options.handled)));
  const pending = new Set(candidates.map((message) => message.id));
  const unanswered = candidates.slice(-maxUnanswered);

  const history = chronological.filter(
    (message) => !pending.has(message.id) && !(message.direction === "INBOUND" && isAfter(message, trigger)),
  );
  return { history, unanswered };
}

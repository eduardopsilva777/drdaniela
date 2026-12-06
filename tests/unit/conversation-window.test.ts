import { describe, expect, it } from "vitest";

import { splitConversation, type WindowMessage } from "@/server/assistant/conversation-window";

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 2, 13, 0, seconds));
const inbound = (id: string, seconds: number): WindowMessage => ({ id, direction: "INBOUND", createdAt: at(seconds) });
const outbound = (id: string, seconds: number): WindowMessage => ({ id, direction: "OUTBOUND", createdAt: at(seconds) });
const ids = (messages: WindowMessage[]) => messages.map((message) => message.id);

describe("histórico × mensagens sem resposta", () => {
  it("resposta criada depois da mensagem nova continua no histórico, e a mensagem anterior não volta", () => {
    // "oi" (A) → chega "quanto custa?" (B) → sai a resposta ao "oi" (R).
    const messages = [inbound("a", 0), inbound("b", 2), outbound("r", 3)];
    const result = splitConversation(messages, { triggerId: "b", handled: { id: "a", createdAt: at(0) } });
    expect(ids(result.unanswered)).toEqual(["b"]);
    expect(ids(result.history)).toEqual(["a", "r"]);
  });

  it("sem execução anterior: responde às mensagens depois da última resposta (até 5)", () => {
    const messages = [inbound("x", 0), outbound("y", 1), ...[2, 3, 4, 5, 6, 7].map((second) => inbound(`m${second}`, second))];
    const result = splitConversation(messages, { triggerId: "m7", handled: null });
    expect(ids(result.unanswered)).toEqual(["m3", "m4", "m5", "m6", "m7"]);
    expect(ids(result.history)).toEqual(["x", "y"]);
  });

  it("mensagens do contato mais novas que a que disparou ficam para a própria execução", () => {
    const messages = [inbound("a", 0), outbound("r", 1), inbound("b", 2), outbound("s", 3), inbound("c", 4)];
    const result = splitConversation(messages, { triggerId: "b", handled: { id: "a", createdAt: at(0) } });
    expect(ids(result.unanswered)).toEqual(["b"]);
    expect(ids(result.history)).toEqual(["a", "r", "s"]);
  });

  it("mensagem já tratada por outra execução não é respondida de novo", () => {
    const messages = [inbound("a", 0), inbound("b", 1)];
    const result = splitConversation(messages, { triggerId: "b", handled: { id: "b", createdAt: at(1) } });
    expect(result.unanswered).toEqual([]);
  });

  it("acompanhamento (sem mensagem que disparou): tudo é histórico", () => {
    const messages = [inbound("a", 0), outbound("r", 1)];
    expect(splitConversation(messages, { triggerId: null, handled: null })).toEqual({ history: messages, unanswered: [] });
  });
});

import { describe, expect, it } from "vitest";

import type { AgentRequest } from "@/server/assistant/agent/types";
import {
  classifyWorkersAiError,
  extractJsonObject,
  WorkersAiAgentModel,
  workersAiPricing,
  type WorkersAiBinding,
} from "@/server/assistant/agent/workers-ai";
import { createAgentRuntime } from "@/server/assistant/runtime";
import { AssistantModelError } from "@/server/assistant/types";
import { parseServerEnv, productionConfigWarnings } from "@/server/env";

const SCHEMA = { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] };

function request(overrides: Partial<AgentRequest> = {}): AgentRequest {
  return {
    system: "Você é a assistente.",
    messages: [{ role: "user", content: [{ type: "text", text: "<msg>oi</msg>" }] }],
    tools: [{ name: "check_availability", description: "Horários livres.", inputSchema: { type: "object", properties: {} } }],
    outputSchema: SCHEMA,
    maxOutputTokens: 1_000,
    timeoutMs: 5_000,
    ...overrides,
  };
}

function completion(message: Record<string, unknown>, finish = "stop", usage = { prompt_tokens: 100, completion_tokens: 20 }) {
  return { model: "@cf/openai/gpt-oss-120b", choices: [{ finish_reason: finish, message }], usage };
}

/** Recurso AI falso: devolve as respostas na ordem e guarda o que recebeu. */
function fakeBinding(responses: unknown[]) {
  const calls: Array<{ model: string; inputs: Record<string, unknown> }> = [];
  const binding: WorkersAiBinding = {
    async run(model, inputs) {
      calls.push({ model, inputs });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { binding, calls };
}

describe("Workers AI: chamada do modelo", () => {
  it("envia instruções com o formato final, ferramentas no padrão de funções e o modelo configurado", async () => {
    const { binding, calls } = fakeBinding([completion({ content: '{"reply":"Oi!"}' })]);
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding });
    const response = await model.complete(request());

    expect(model.name).toBe("workers-ai:@cf/openai/gpt-oss-120b");
    expect(calls[0]!.model).toBe("@cf/openai/gpt-oss-120b");
    const messages = calls[0]!.inputs.messages as Array<{ role: string; content: string }>;
    expect(messages[0]!.role).toBe("system");
    expect(messages[0]!.content).toContain("Você é a assistente.");
    expect(messages[0]!.content).toContain("Formato da resposta final");
    expect(calls[0]!.inputs.tools).toEqual([
      { type: "function", function: { name: "check_availability", description: "Horários livres.", parameters: { type: "object", properties: {} } } },
    ]);
    expect(response).toMatchObject({ stopReason: "end_turn", content: [{ type: "text", text: '{"reply":"Oi!"}' }] });
    expect(response.usage).toEqual({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });

  it("converte chamadas de ferramenta (argumentos em texto) e devolve os resultados logo depois delas", async () => {
    const { binding, calls } = fakeBinding([
      completion(
        { content: null, tool_calls: [{ id: "call_9", type: "function", function: { name: "check_availability", arguments: '{"date":"2026-12-07"}' } }] },
        "tool_calls",
      ),
      completion({ content: '{"reply":"Tenho quinta às 10h."}' }),
    ]);
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding });

    const first = await model.complete(request());
    expect(first.stopReason).toBe("tool_use");
    expect(first.content).toEqual([{ type: "tool_call", id: "call_9", name: "check_availability", input: { date: "2026-12-07" } }]);

    await model.complete(
      request({
        messages: [
          { role: "user", content: [{ type: "text", text: "<msg>tem horário?</msg>" }] },
          { role: "assistant", content: first.content },
          {
            role: "user",
            content: [
              { type: "tool_result", toolCallId: "call_9", content: '{"S1":"quinta 10h"}', isError: false },
              { type: "text", text: "<aviso_do_sistema>última etapa</aviso_do_sistema>" },
            ],
          },
        ],
      }),
    );
    const sent = calls[1]!.inputs.messages as Array<Record<string, unknown>>;
    expect(sent.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(sent[2]).toMatchObject({
      tool_calls: [{ id: "call_9", type: "function", function: { name: "check_availability", arguments: '{"date":"2026-12-07"}' } }],
    });
    expect(sent[3]).toEqual({ role: "tool", tool_call_id: "call_9", content: '{"S1":"quinta 10h"}' });
  });

  it("argumentos que não são JSON vão ao servidor marcados (ele recusa e explica ao modelo)", async () => {
    const { binding } = fakeBinding([
      completion({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "check_availability", arguments: "{data:" } }] }, "tool_calls"),
    ]);
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding });
    const response = await model.complete(request());
    expect(response.content[0]).toMatchObject({ type: "tool_call", input: { _argumentos_invalidos: "{data:" } });
  });

  it("extrai o JSON final de dentro de ``` e, sem JSON, pede a conversão sem ferramentas e com formato obrigatório", async () => {
    const fenced = fakeBinding([completion({ content: 'Aqui está:\n```json\n{"reply":"Oi"}\n```' })]);
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding: fenced.binding });
    expect((await model.complete(request())).content).toEqual([{ type: "text", text: '{"reply":"Oi"}' }]);
    expect(fenced.calls).toHaveLength(1);

    const plain = fakeBinding([
      completion({ content: "Oi! Tudo bem?" }),
      completion({ content: '{"reply":"Oi! Tudo bem?"}' }, "stop", { prompt_tokens: 50, completion_tokens: 10 }),
    ]);
    const second = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding: plain.binding });
    const response = await second.complete(request());
    expect(response.content).toEqual([{ type: "text", text: '{"reply":"Oi! Tudo bem?"}' }]);
    expect(plain.calls[1]!.inputs.tools).toBeUndefined();
    expect(plain.calls[1]!.inputs.response_format).toEqual({ type: "json_schema", json_schema: SCHEMA });
    expect(response.usage.inputTokens).toBe(150);
    expect(response.usage.outputTokens).toBe(30);
  });

  it("resposta cortada por tamanho e filtro de conteúdo viram os motivos do orquestrador", async () => {
    const { binding } = fakeBinding([completion({ content: '{"reply":"Oi' }, "length"), completion({ content: "" }, "content_filter")]);
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding });
    expect((await model.complete(request())).stopReason).toBe("max_tokens");
    expect((await model.complete(request())).stopReason).toBe("refusal");
  });

  it("tempo esgotado e turno cancelado viram erros que o orquestrador entende", async () => {
    const slow: WorkersAiBinding = { run: () => new Promise(() => {}) };
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000, binding: slow });
    await expect(model.complete(request({ timeoutMs: 20 }))).rejects.toMatchObject({ code: "timeout", retryable: true });

    const abort = new AbortController();
    abort.abort();
    await expect(model.complete(request({ signal: abort.signal }))).rejects.toMatchObject({ code: "turn_timeout" });
  });

  it("sem o recurso AI no ambiente, falha como configuração (não tenta de novo)", async () => {
    const model = new WorkersAiAgentModel({ model: "@cf/openai/gpt-oss-120b", turnTimeoutMs: 60_000 });
    await expect(model.complete(request())).rejects.toMatchObject({ code: "bad_request", retryable: false });
  });
});

describe("Workers AI: erros, JSON e preços", () => {
  it("classifica os erros da Cloudflare", () => {
    expect(classifyWorkersAiError(new Error("4006: you have used up your daily free allocation of 10,000 neurons"))).toMatchObject({
      code: "quota_exhausted",
      retryable: false,
    });
    expect(classifyWorkersAiError(new Error("5035: Model x is not available on the Workers Free plan"))).toMatchObject({ code: "bad_request" });
    expect(classifyWorkersAiError(new Error("3040: Capacity temporarily exceeded"))).toMatchObject({ code: "rate_limited", retryable: true });
    expect(classifyWorkersAiError(new Error("fetch failed"))).toMatchObject({ code: "network_error", retryable: true });
    const own = new AssistantModelError("x", "timeout", true);
    expect(classifyWorkersAiError(own)).toBe(own);
  });

  it("extractJsonObject aceita o objeto puro, em bloco ou no meio do texto, e recusa o resto", () => {
    expect(extractJsonObject('{"a":1}')).toBe('{"a":1}');
    expect(extractJsonObject('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonObject('Resposta: {"a":1} ok')).toBe('{"a":1}');
    expect(extractJsonObject("[1,2]")).toBeNull();
    expect(extractJsonObject("sem json")).toBeNull();
  });

  it("preços conhecidos do catálogo; modelo desconhecido usa os do ambiente", () => {
    expect(workersAiPricing("@cf/openai/gpt-oss-120b")).toEqual({ inputPerMTok: 0.35, outputPerMTok: 0.75, cacheReadPerMTok: 0.35, cacheWritePerMTok: 0 });
    expect(workersAiPricing("@cf/desconhecido/modelo")).toBeNull();
  });
});

describe("Workers AI: ambiente", () => {
  const BASE = { DATABASE_URL: "postgresql://u:p@localhost:5432/db" };

  it("AI_PROVIDER=workers_ai monta o agente com o modelo da Cloudflare, sem chave de terceiros", () => {
    const env = parseServerEnv({ ...BASE, AI_PROVIDER: "workers_ai" });
    expect(env.WORKERS_AI_MODEL).toBe("@cf/openai/gpt-oss-120b");
    const runtime = createAgentRuntime(env);
    expect(runtime?.model.name).toBe("workers-ai:@cf/openai/gpt-oss-120b");
    expect(runtime?.pricing.inputPerMTok).toBe(0.35);
  });

  it("recusa o motor guiado e modelos com nome inválido; avisa sobre a base legal em produção", () => {
    expect(() => parseServerEnv({ ...BASE, AI_PROVIDER: "workers_ai", AI_ENGINE: "guided" })).toThrow(/AI_ENGINE/);
    expect(() => parseServerEnv({ ...BASE, AI_PROVIDER: "workers_ai", WORKERS_AI_MODEL: "gpt-4" })).toThrow(/WORKERS_AI_MODEL/);
    const env = parseServerEnv({ ...BASE, NODE_ENV: "production", AI_PROVIDER: "workers_ai" });
    expect(productionConfigWarnings(env).some((warning) => warning.includes("Cloudflare"))).toBe(true);
  });
});

import { AssistantModelError } from "../types";

import { systemNotice } from "./prompt";
import type {
  AgentMessage,
  AgentModel,
  AgentRequest,
  AgentResponse,
  AgentStopReason,
  AgentTextBlock,
  AgentToolCall,
  AgentUsage,
  ModelPricing,
} from "./types";

/**
 * Provedor Cloudflare Workers AI para o agente conversacional.
 *
 * - O modelo roda na própria Cloudflare (recurso `AI` do Worker): não há chave
 *   de terceiros; o uso entra na conta da Cloudflare (cota grátis diária, em
 *   "neurons").
 * - Formato de chat no padrão OpenAI (mensagens, `tools`, `tool_calls`), que é
 *   o que os modelos com ferramentas do catálogo devolvem.
 * - A resposta final precisa ser o JSON do agente. Os modelos abertos às vezes
 *   respondem em texto livre ou com o JSON dentro de ```: o JSON é extraído
 *   e, se não houver, uma chamada extra (sem ferramentas e com o formato
 *   obrigatório) converte o rascunho. O orquestrador ainda valida tudo.
 * - Raciocínio interno do modelo não é guardado nem reenviado.
 */

/**
 * Preços do catálogo (US$ por milhão de tokens, dez/2026) dos modelos com
 * ferramentas — só para estimar o custo e aplicar o limite mensal. Dentro da
 * cota grátis diária da Cloudflare, o custo real é zero.
 */
const WORKERS_AI_PRICES: Record<string, [input: number, output: number, cachedInput?: number]> = {
  "@cf/openai/gpt-oss-120b": [0.35, 0.75],
  "@cf/openai/gpt-oss-20b": [0.2, 0.3],
  "@cf/google/gemma-4-26b-a4b-it": [0.1, 0.3, 0.05],
  "@cf/zai-org/glm-4.7-flash": [0.0605, 0.4],
  "@cf/zai-org/glm-5.3": [1.4, 4.4, 0.26],
  "@cf/qwen/qwen3.8-27b": [0.45, 3.2, 0.05],
  "@cf/meta/llama-4-scout-17b-16e-instruct": [0.27, 0.85],
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": [0.293, 2.253],
  "@cf/mistralai/mistral-small-3.1-24b-instruct": [0.351, 0.555],
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": [0.3, 1.2, 0.006],
  "@cf/thinkingmachines/inkling-2-small": [0.3, 1, 0.1],
};

export function workersAiPricing(model: string): ModelPricing | null {
  const price = WORKERS_AI_PRICES[model];
  if (!price) return null;
  const [input, output, cached] = price;
  return { inputPerMTok: input, outputPerMTok: output, cacheReadPerMTok: cached ?? input, cacheWritePerMTok: 0 };
}

/** Só o que usamos do recurso `AI` do Worker. */
export interface WorkersAiBinding {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface WorkersAiAgentOptions {
  model: string;
  /** Pior caso do turno (reserva da conversa na fila). */
  turnTimeoutMs: number;
  /** Recurso fixo (scripts e testes). Sem ele, usa o da requisição atual no Worker. */
  binding?: WorkersAiBinding;
  /** Temperatura (padrão 0.3: respostas mais estáveis). */
  temperature?: number;
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatCompletion {
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: Array<Partial<ChatToolCall>> | null };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null };
  /** Formato antigo de alguns modelos do catálogo. */
  response?: unknown;
  tool_calls?: Array<{ name?: string; arguments?: unknown }>;
}

/** Recurso `AI` da requisição atual (o OpenNext publica o contexto no escopo global). */
function requestBinding(): WorkersAiBinding | null {
  const context = (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] as
    | { env?: Record<string, unknown> }
    | undefined;
  const ai = context?.env?.AI as WorkersAiBinding | undefined;
  return ai && typeof ai.run === "function" ? ai : null;
}

/** Instruções do formato final, acrescentadas ao fim das instruções fixas. */
export function finalFormatInstructions(schema: Record<string, unknown>): string {
  return [
    "## Formato da resposta final",
    "Quando não for usar ferramentas, responda SOMENTE com um objeto JSON válido: sem texto antes ou depois e sem ```.",
    "O objeto segue este JSON Schema (todos os campos são obrigatórios):",
    JSON.stringify(schema),
  ].join("\n");
}

function toChatMessages(system: string, messages: AgentMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (message.role === "assistant") {
      const text = message.content
        .filter((block): block is AgentTextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");
      const calls = message.content.filter((block): block is AgentToolCall => block.type === "tool_call");
      out.push({
        role: "assistant",
        content: text,
        ...(calls.length > 0
          ? {
              tool_calls: calls.map((call) => ({
                id: call.id,
                type: "function" as const,
                function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
              })),
            }
          : {}),
      });
      continue;
    }
    // Resultados das ferramentas vêm logo depois da chamada; avisos e textos, em seguida.
    for (const block of message.content) {
      if (block.type === "tool_result") {
        out.push({
          role: "tool",
          tool_call_id: block.toolCallId,
          content: block.isError ? `ERRO: ${block.content}` : block.content,
        });
      }
    }
    const text = message.content
      .filter((block): block is AgentTextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n\n");
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

function parseArguments(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // O servidor valida os argumentos e devolve o erro ao modelo.
    return { _argumentos_invalidos: raw };
  }
}

/**
 * JSON da resposta final: o texto inteiro, um bloco ```json``` ou o primeiro
 * objeto completo dentro do texto. Devolve o JSON normalizado ou null.
 */
export function extractJsonObject(text: string): string | null {
  const candidates: string[] = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return JSON.stringify(parsed);
    } catch {
      // Próximo candidato.
    }
  }
  return null;
}

function stopReasonOf(reason: string | null | undefined, hasCalls: boolean): AgentStopReason {
  if (hasCalls) return "tool_use";
  switch (reason) {
    case "stop":
    case "end_turn":
    case null:
    case undefined:
      return "end_turn";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case "tool_calls":
      return "tool_use";
    default:
      return "other";
  }
}

function usageOf(completion: ChatCompletion): AgentUsage {
  const prompt = completion.usage?.prompt_tokens ?? 0;
  const cached = Math.min(completion.usage?.prompt_tokens_details?.cached_tokens ?? 0, prompt);
  return {
    inputTokens: prompt - cached,
    outputTokens: completion.usage?.completion_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

/** Erros do Workers AI vêm como texto "código: mensagem". */
export function classifyWorkersAiError(error: unknown): AssistantModelError {
  if (error instanceof AssistantModelError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const code = /\b(\d{4})\b/.exec(message)?.[1];
  if (code === "4006" || /daily free allocation|neurons/i.test(message)) {
    return new AssistantModelError("Cota diária grátis da IA da Cloudflare esgotada.", "quota_exhausted", false);
  }
  if (code === "5035" || code === "5007" || /not available on the Workers Free plan|no such model/i.test(message)) {
    return new AssistantModelError("Modelo da Cloudflare indisponível nesta conta (configuração).", "bad_request", false);
  }
  if (code === "3040" || code === "3036" || /capacity|rate limit|too many requests|429/i.test(message)) {
    return new AssistantModelError("Limite de uso do provedor de IA atingido.", "rate_limited", true);
  }
  if (code === "5004" || code === "5006" || /invalid input|bad input/i.test(message)) {
    return new AssistantModelError("Requisição recusada pelo provedor de IA (configuração).", "bad_request", false);
  }
  if (/network|fetch failed|timed? ?out|ECONN|socket/i.test(message)) {
    return new AssistantModelError("Falha de conexão com o provedor de IA.", "network_error", true);
  }
  return new AssistantModelError("Instabilidade no provedor de IA.", "provider_unavailable", true);
}

export class WorkersAiAgentModel implements AgentModel {
  readonly name: string;
  readonly maxLatencyMs: number;
  private readonly options: WorkersAiAgentOptions;

  constructor(options: WorkersAiAgentOptions) {
    this.options = options;
    this.name = `workers-ai:${options.model}`;
    this.maxLatencyMs = options.turnTimeoutMs;
  }

  private binding(): WorkersAiBinding {
    const binding = this.options.binding ?? requestBinding();
    if (!binding) {
      throw new AssistantModelError("Recurso de IA da Cloudflare (AI) indisponível neste ambiente.", "bad_request", false);
    }
    return binding;
  }

  private async call(inputs: Record<string, unknown>, request: AgentRequest): Promise<ChatCompletion> {
    if (request.signal?.aborted) throw new AssistantModelError("Tempo do turno esgotado.", "turn_timeout", true);
    const binding = this.binding();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AssistantModelError("Tempo esgotado ao consultar o modelo.", "timeout", true)),
        request.timeoutMs,
      );
      onAbort = () => reject(new AssistantModelError("Tempo do turno esgotado.", "turn_timeout", true));
      request.signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const result = await Promise.race([binding.run(this.options.model, { ...inputs }), limit]);
      if (!result || typeof result !== "object") {
        throw new AssistantModelError("Resposta vazia do provedor de IA.", "provider_unavailable", true);
      }
      return result as ChatCompletion;
    } catch (error) {
      throw classifyWorkersAiError(error);
    } finally {
      clearTimeout(timer);
      if (onAbort) request.signal?.removeEventListener("abort", onAbort);
    }
  }

  async complete(request: AgentRequest): Promise<AgentResponse> {
    const system = `${request.system}\n\n${finalFormatInstructions(request.outputSchema)}`;
    const messages = toChatMessages(system, request.messages);
    const completion = await this.call(
      {
        messages,
        tools: request.tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
        })),
        max_tokens: request.maxOutputTokens,
        temperature: this.options.temperature ?? 0.3,
      },
      request,
    );
    const usage = usageOf(completion);
    const choice = completion.choices?.[0];
    const rawCalls = choice?.message?.tool_calls ?? completion.tool_calls ?? [];
    const calls: AgentToolCall[] = rawCalls
      .map((call, index): AgentToolCall | null => {
        const fn = "function" in call && call.function ? call.function : (call as { name?: string; arguments?: unknown });
        if (!fn?.name) return null;
        const id = "id" in call && typeof call.id === "string" && call.id ? call.id : `call_${index + 1}`;
        return { type: "tool_call", id, name: fn.name, input: parseArguments(fn.arguments) };
      })
      .filter((call): call is AgentToolCall => call !== null);
    const rawText =
      typeof choice?.message?.content === "string"
        ? choice.message.content
        : typeof completion.response === "string"
          ? completion.response
          : "";
    const stopReason = stopReasonOf(choice?.finish_reason, calls.length > 0);

    if (calls.length > 0) {
      const content: Array<AgentTextBlock | AgentToolCall> = [];
      if (rawText.trim()) content.push({ type: "text", text: rawText.trim() });
      content.push(...calls);
      return { content, stopReason, usage, model: completion.model ?? this.options.model };
    }
    if (stopReason !== "end_turn") {
      return { content: rawText ? [{ type: "text", text: rawText }] : [], stopReason, usage, model: completion.model ?? this.options.model };
    }

    const json = extractJsonObject(rawText) ?? (await this.formatFinal(messages, rawText, request, usage));
    return {
      content: [{ type: "text", text: json ?? rawText }],
      stopReason: "end_turn",
      usage,
      model: completion.model ?? this.options.model,
    };
  }

  /** Converte um rascunho em texto livre para o JSON final (sem ferramentas). */
  private async formatFinal(
    messages: ChatMessage[],
    draft: string,
    request: AgentRequest,
    usage: AgentUsage,
  ): Promise<string | null> {
    if (!draft.trim()) return null;
    const completion = await this.call(
      {
        messages: [
          ...messages,
          { role: "assistant", content: draft },
          {
            role: "user",
            content: systemNotice(
              "Reescreva a sua última resposta no formato JSON pedido, com todos os campos. A mensagem ao contato vai no campo reply.",
            ),
          },
        ],
        response_format: { type: "json_schema", json_schema: request.outputSchema },
        max_tokens: request.maxOutputTokens,
        temperature: 0,
      },
      request,
    );
    const extra = usageOf(completion);
    usage.inputTokens += extra.inputTokens;
    usage.outputTokens += extra.outputTokens;
    usage.cacheReadTokens += extra.cacheReadTokens;
    const text = completion.choices?.[0]?.message?.content;
    return typeof text === "string" ? extractJsonObject(text) : null;
  }
}

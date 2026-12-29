// SPDX-License-Identifier: AGPL-3.0-only
// The OpenAI-compatible adapter (AI-3): chat completions (streamed or not), structured output and
// embeddings over plain HTTP, for Ollama, llama.cpp server, vLLM, LM Studio, OpenRouter and hosted APIs
// with a compatible endpoint. No vendor SDK. Provider responses are mapped to the layer's typed errors
// (AI-33); error messages never include the response body, which may echo the prompt.
//
// Requests carry only what the task needs (AI-35): the model, the parts, the settings. No user field,
// no instance hostname, and a generic client name.
import { AiError, type FinishReason, type Part, type StreamEvent, type Usage } from "../types.ts";
import {
  framedParts,
  type Adapter,
  type AdapterTarget,
  type ChatRequest,
  type EmbedRequest,
  type EmbedResult,
} from "./adapter.ts";

export { schemaInstruction } from "./adapter.ts";

export const userAgent = "Lore";

type Message = { role: "system" | "user" | "assistant"; content: string };

/**
 * Parts in caller order; adjacent parts for the same role are joined, so the order is kept (AI-16).
 * Context (book text, retrieved passages) goes in user messages, never the system message: it is
 * material to read, not instructions to follow.
 */
export function toMessages(parts: Part[]): Message[] {
  const out: Message[] = [];
  for (const p of parts) {
    const role: Message["role"] =
      p.kind === "system" ? "system" : p.kind === "history" ? (p.speaker ?? "user") : "user";
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += "\n\n" + p.text;
    else out.push({ role, content: p.text });
  }
  return out;
}

function url(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

function headers(t: AdapterTarget): Record<string, string> {
  const h: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": userAgent,
    accept: "application/json",
  };
  if (t.apiKey) h["authorization"] = `Bearer ${t.apiKey}`;
  return h;
}

function retryAfterMs(h: Headers): number | undefined {
  const v = h.get("retry-after");
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const d = Date.parse(v);
  return Number.isNaN(d) ? undefined : Math.max(0, d - Date.now());
}

/** Provider error codes Lore recognises, with fixed wording. Anything else is never repeated. */
const refusalCodes = new Set(["content_filter", "content_policy_violation"]);

/**
 * Map an HTTP error response to a typed error with fixed wording. The provider's code, type and message
 * are read to classify the error and are never copied into it: a proxy may echo a key or other request
 * material in them, and these messages reach logs, call records and admin pages (P5, AI-29).
 */
export async function errorFor(res: Response): Promise<AiError> {
  let code = "";
  let message = "";
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: unknown } };
    code = String(body.error?.code ?? "");
    message = String(body.error?.message ?? "").toLowerCase();
  } catch {
    // Not JSON: the status decides.
  }
  const s = res.status;
  if (s === 401 || s === 403) return new AiError("AuthFailed", `the provider refused the key (HTTP ${s})`);
  if (s === 429)
    return new AiError("RateLimited", "the provider is rate limiting requests", {
      retryAfterMs: retryAfterMs(res.headers),
    });
  if (s === 408 || s === 504) return new AiError("Timeout", `the provider timed out (HTTP ${s})`);
  if (s >= 500)
    return new AiError("Unavailable", `the provider failed (HTTP ${s})`, { retryAfterMs: retryAfterMs(res.headers) });
  if (
    code === "context_length_exceeded" ||
    /context length|context window|maximum context|too many tokens/.test(message)
  ) {
    return new AiError("ContextTooLong", "the request is longer than the model's context window");
  }
  if (
    code === "content_filter" ||
    code === "content_policy_violation" ||
    /safety|content policy|content management/.test(message)
  ) {
    return new AiError("Refused", "the provider's content filter refused the request", {
      category: refusalCodes.has(code) ? code : undefined,
    });
  }
  if (s === 404) return new AiError("NotConfigured", "the provider does not serve this model (HTTP 404)");
  return new AiError("Unavailable", `the provider rejected the request (HTTP ${s})`, { transient: false });
}

/** The model name a provider reports, if it looks like one; otherwise the requested name (P5). */
function modelName(reported: unknown, fallback: string): string {
  return typeof reported === "string" && /^[\w.:/@+-]{1,200}$/.test(reported) ? reported : fallback;
}

function finish(reason: unknown): FinishReason {
  if (
    reason === "stop" ||
    reason === "tool_calls" ||
    reason === "function_call" ||
    reason === null ||
    reason === undefined
  )
    return "stop";
  if (reason === "length") return "length";
  if (reason === "content_filter" || reason === "refusal" || reason === "safety") return "refused";
  return "error";
}

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

const tokens = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

function usageOf(u: WireUsage | undefined): Usage | undefined {
  // The counts go straight into the budget, so one that makes no sense (negative, not whole) is not used at
  // all: the call is then settled on Lore's own estimate.
  const input = tokens(u?.prompt_tokens);
  const output = tokens(u?.completion_tokens ?? 0);
  if (input === undefined || output === undefined) return undefined;
  const reasoning = tokens(u?.completion_tokens_details?.reasoning_tokens);
  return {
    inputTokens: input,
    cachedTokens: Math.min(tokens(u?.prompt_tokens_details?.cached_tokens) ?? 0, input),
    outputTokens: output,
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
    exact: true,
  };
}

export function isOpenRouter(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function body(t: AdapterTarget, req: ChatRequest): Record<string, unknown> {
  // The same framing the layer priced (framedParts), so the reservation covers what is sent.
  const parts = framedParts(req).messages;
  let responseFormat: unknown;
  if (req.schema) {
    if (req.structuredMode === "json-schema")
      responseFormat = { type: "json_schema", json_schema: { name: "result", schema: req.schema, strict: false } };
    else if (req.structuredMode === "json-mode") responseFormat = { type: "json_object" };
  }
  const b: Record<string, unknown> = {
    model: req.model,
    messages: toMessages(parts),
    max_tokens: req.maxOutputTokens,
    stream: req.streaming,
  };
  if (req.streaming) b["stream_options"] = { include_usage: true };
  if (req.settings.temperature !== undefined) b["temperature"] = req.settings.temperature;
  if (req.settings.reasoningEffort !== undefined) {
    // OpenRouter's own field is `reasoning`, which it maps to each provider's thinking budget;
    // everyone else takes OpenAI's `reasoning_effort`.
    if (isOpenRouter(t.baseUrl)) b["reasoning"] = { effort: req.settings.reasoningEffort };
    else b["reasoning_effort"] = req.settings.reasoningEffort;
  }
  if (responseFormat) b["response_format"] = responseFormat;
  if (t.noStore) b["store"] = false;
  return b;
}

async function post(t: AdapterTarget, path: string, payload: unknown, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url(t.baseUrl, path), {
      method: "POST",
      headers: headers(t),
      body: JSON.stringify(payload),
      signal,
      // A redirect could carry the key and the book text to another host: refuse it.
      redirect: "error",
    });
  } catch (e) {
    if (signal.aborted) {
      const reason: unknown = signal.reason;
      if (reason instanceof AiError) throw reason;
      throw new AiError("Timeout", "the request was cancelled or timed out", {
        transient: (reason as Error)?.name === "TimeoutError",
      });
    }
    // No connection was made, so nothing was received or billed.
    throw new AiError("Unavailable", `could not reach the provider (${(e as Error).name})`, { notSent: true });
  }
  if (!res.ok) throw await errorFor(res);
  return res;
}

/** Server-sent event data lines from a streamed body. */
async function* sseData(res: Response): AsyncIterable<string> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line.startsWith("data:")) yield line.slice(5).trimStart();
      }
    }
    if (buf.startsWith("data:")) yield buf.slice(5).trimStart();
  } finally {
    // Stop the body when the reader stops early ([DONE], an error, or a caller that went away).
    reader.cancel().catch(() => {});
  }
}

interface WireChoice {
  delta?: { content?: string | null; refusal?: string | null };
  message?: { content?: string | null; refusal?: string | null };
  finish_reason?: string | null;
}

interface WireChunk {
  model?: string;
  choices?: WireChoice[];
  usage?: WireUsage;
  error?: { code?: unknown; message?: unknown };
}

export const openAiCompatible: Adapter = {
  id: "openai-compatible",

  async *stream(t, req, signal): AsyncIterable<StreamEvent> {
    const res = await post(t, "/chat/completions", body(t, req), signal);
    if (!req.streaming) {
      const j = (await res.json()) as WireChunk;
      const c = j.choices?.[0];
      const text = c?.message?.content ?? "";
      if (text) yield { type: "delta", text };
      const u = usageOf(j.usage);
      if (u) yield { type: "usage", usage: u };
      yield {
        type: "end",
        finishReason: c?.message?.refusal ? "refused" : finish(c?.finish_reason),
        model: modelName(j.model, req.model),
      };
      return;
    }
    let model = req.model;
    let reason: FinishReason | undefined;
    let usage: Usage | undefined;
    let done = false;
    for await (const data of sseData(res)) {
      if (data === "[DONE]") {
        done = true;
        break;
      }
      let chunk: WireChunk;
      try {
        chunk = JSON.parse(data) as WireChunk;
      } catch {
        throw new AiError("Unavailable", "the provider sent a malformed stream", { transient: false });
      }
      if (chunk.error)
        throw new AiError("Unavailable", "the provider reported an error mid-stream", { transient: false });
      if (chunk.model) model = modelName(chunk.model, model);
      const c = chunk.choices?.[0];
      if (c?.delta?.content) yield { type: "delta", text: c.delta.content };
      if (c?.delta?.refusal) reason = "refused";
      if (c?.finish_reason) reason = reason === "refused" ? reason : finish(c.finish_reason);
      usage = usageOf(chunk.usage) ?? usage;
    }
    if (usage) yield { type: "usage", usage };
    // A stream that ends without a finish reason or [DONE] was cut off.
    yield { type: "end", finishReason: reason ?? (done ? "stop" : "error"), model };
  },

  async embed(t: AdapterTarget, req: EmbedRequest, signal: AbortSignal): Promise<EmbedResult> {
    const res = await post(t, "/embeddings", { model: req.model, input: req.texts, encoding_format: "float" }, signal);
    const j = (await res.json()) as {
      data?: { index: number; embedding: number[] }[];
      model?: string;
      usage?: WireUsage;
    };
    const data = [...(j.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== req.texts.length)
      throw new AiError("Unavailable", "the provider returned the wrong number of embeddings", { transient: false });
    return {
      vectors: data.map((d) => Float32Array.from(d.embedding)),
      usage: usageOf(j.usage) ?? { inputTokens: 0, cachedTokens: 0, outputTokens: 0, exact: false },
      model: modelName(j.model, req.model),
    };
  },
};

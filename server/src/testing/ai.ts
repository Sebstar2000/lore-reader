// SPDX-License-Identifier: AGPL-3.0-only
// Provider-layer helpers for tests: a scripted fake adapter that never touches the network, and a
// layer over a test instance with a provider, catalogue models and bindings already in place.
import type { Adapter, AdapterTarget, ChatRequest, EmbedRequest, EmbedResult } from "../ai/adapters/adapter.ts";
import type { ModelEntry } from "../ai/catalogue.ts";
import { createAi, type Ai, type AiOptions } from "../ai/service.ts";
import { AiError, type StreamEvent } from "../ai/types.ts";
import type { Instance } from "../instance.ts";
import type { TestEnv } from "./harness.ts";

export type Scripted =
  | { events: StreamEvent[]; delayMs?: number }
  | { error: AiError }
  | {
      text: string;
      finish?: "stop" | "length" | "refused";
      model?: string;
      delayMs?: number;
      /** A pause before each five-character chunk: an answer that streams for a while. */
      chunkDelayMs?: number;
    };

/** A fake adapter: answers chat calls from a script (the last entry repeats) and embeds deterministically. */
export class FakeAdapter implements Adapter {
  readonly id: string;
  script: Scripted[] = [];
  /** Answers from the request instead of the script, when set. */
  respond: ((req: ChatRequest) => Scripted) | undefined;
  chatCalls: ChatRequest[] = [];
  embedCalls: EmbedRequest[] = [];
  targets: AdapterTarget[] = [];
  dims = 8;
  embedDelayMs = 0;
  embedError: AiError | undefined;

  constructor(id = "openai-compatible") {
    this.id = id;
  }

  async *stream(target: AdapterTarget, req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    this.chatCalls.push(req);
    this.targets.push(target);
    const s = this.respond ? this.respond(req) : this.script.length > 1 ? this.script.shift()! : this.script[0];
    if (!s) throw new Error("the fake adapter has no script");
    if ("error" in s) throw s.error;
    if ("delayMs" in s && s.delayMs) await new Promise((r) => setTimeout(r, s.delayMs));
    if (signal.aborted) throw new AiError("Timeout", "aborted", { transient: false });
    if ("events" in s) {
      for (const e of s.events) yield e;
      return;
    }
    const chunks = s.text.match(/.{1,5}/gs) ?? [];
    for (const c of chunks) {
      if (s.chunkDelayMs) await new Promise((r) => setTimeout(r, s.chunkDelayMs));
      if (signal.aborted) throw new AiError("Timeout", "aborted", { transient: false });
      yield { type: "delta", text: c };
    }
    yield { type: "usage", usage: { inputTokens: 100, cachedTokens: 0, outputTokens: chunks.length, exact: true } };
    yield { type: "end", finishReason: s.finish ?? "stop", model: s.model ?? req.model };
  }

  async embed(target: AdapterTarget, req: EmbedRequest): Promise<EmbedResult> {
    this.embedCalls.push(req);
    this.targets.push(target);
    if (this.embedDelayMs) await new Promise((r) => setTimeout(r, this.embedDelayMs));
    if (this.embedError) throw this.embedError;
    return {
      vectors: req.texts.map((t) => fakeVector(t, this.dims)),
      // About four characters a token, as the layer's estimator counts, so a job's spending cap holds.
      usage: {
        inputTokens: Math.ceil(req.texts.join(" ").length / 4),
        cachedTokens: 0,
        outputTokens: 0,
        exact: true,
      },
      model: req.model,
    };
  }
}

/** A deterministic unit vector from a text's letters. */
export function fakeVector(text: string, dims: number): Float32Array {
  const v = new Float32Array(dims);
  for (let i = 0; i < text.length; i++) v[text.charCodeAt(i) % dims]! += 1;
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

export function chatModel(id: string, over: Partial<ModelEntry> = {}): Omit<ModelEntry, "source" | "asOf"> {
  return {
    id,
    adapter: "openai-compatible",
    model: id.replace(/^.*:/, ""),
    family: "fake",
    roles: ["chat", "extract", "judge"],
    contextWindow: 100_000,
    maxOutput: 1000,
    structuredOutput: "json-schema",
    promptCaching: "automatic",
    streaming: true,
    reasoning: null,
    tokenizer: "estimate",
    // One unit per million tokens each way: a call's worst case is about a thousandth of a unit.
    prices: { input: 1, output: 1 },
    data: { trainsOnInputs: "no", retention: null, checkedAt: null },
    allowsMinors: null,
    weightsLicence: null,
    evalStatus: [],
    ...over,
  };
}

/** A layer over the instance with one provider ("fake") and a chat model bound to chat, extract and judge. */
export function fakeAi(
  instance: Instance,
  t: TestEnv,
  opts: AiOptions & { fake?: FakeAdapter } = {},
): { ai: Ai; fake: FakeAdapter; providerId: string } {
  const fake = opts.fake ?? new FakeAdapter();
  const ai = createAi(
    { db: instance.db, clock: t.clock, ids: t.ids, log: t.logs.log, secrets: instance.secrets, modelsDir: t.dir },
    { sleep: async () => {}, processCap: null, ...opts, adapters: { "openai-compatible": fake, ...opts.adapters } },
  );
  const p = ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  ai.providers.setSecret(p.id, "test-key");
  ai.catalogue.put(chatModel("fake:chat-a"));
  for (const role of ["chat", "extract", "judge"] as const)
    ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
  return { ai, fake, providerId: p.id };
}

export async function collect(it: AsyncIterable<StreamEvent>): Promise<{ text: string; events: StreamEvent[] }> {
  const events: StreamEvent[] = [];
  for await (const e of it) events.push(e);
  return { text: events.map((e) => (e.type === "delta" ? e.text : "")).join(""), events };
}

// SPDX-License-Identifier: AGPL-3.0-only
// The provider layer (RL2): the one seam every model call passes through. For each call it resolves the
// role's binding, checks the data policy, checks every hard call cap and reserves the worst-case cost
// before a byte is sent (AI-I2), queues per binding (AI-8), retries transient failures with backoff
// (AI-9), tries explicit fallbacks only after availability errors (AI-31), settles the reservation to
// the actual cost and writes a call record for every attempt and every refusal (AI-24). Replay calls
// are free and skip caps and budgets (AI-26).
import type { Logger } from "../log/logger.ts";
import type { Clock } from "../determinism.ts";
import { costMicros, type Budgets, BudgetExceededError, MICROS } from "./budget.ts";
import { bundledEmbedModelId, needsDataAck, type Catalogue, type ModelEntry } from "./catalogue.ts";
import type { Cassette } from "./cassette.ts";
import { requestHash } from "./cassette.ts";
import {
  framedParts,
  type Adapter,
  type AdapterTarget,
  type ChatRequest,
  type EmbedRequest,
} from "./adapters/adapter.ts";
import type { BundledEmbedder } from "./embed/bundled.ts";
import type { Providers, Resolved } from "./providers.ts";
import { secretPurpose } from "./providers.ts";
import type { CallRecords } from "./records.ts";
import { checkPortable, parseJsonOutput, validate, type PortableSchema } from "./schema.ts";
import type { TokenCounter } from "./tokens.ts";
import { partsChars } from "./tokens.ts";
import {
  AiError,
  CallCap,
  fallbackCodes,
  type CallContext,
  type ChatSettings,
  type Part,
  type Role,
  type StreamEvent,
  type Usage,
} from "./types.ts";
import { SecretNeedsReentryError } from "../secrets/store.ts";

export interface RetryPolicy {
  /** Retries after the first attempt. */
  retries: number;
  baseMs: number;
  maxMs: number;
}

/** Two retries, 500 ms then 1 s, never waiting more than 30 s for a retry-after hint. */
export const defaultRetry: RetryPolicy = { retries: 2, baseMs: 500, maxMs: 30_000 };

const defaultTimeoutMs = { chat: 120_000, embed: 300_000 };

export interface LayerDeps {
  clock: Clock;
  log: Logger;
  providers: Providers;
  catalogue: Catalogue;
  budgets: Budgets;
  records: CallRecords;
  tokens: TokenCounter;
  /** Adapters by id; tests pass fakes. */
  adapters: Record<string, Adapter>;
  bundled: BundledEmbedder;
  cassette?: Cassette;
  /** The per-process-run cap (AI-20): undefined for the server, zero by default for scripts. */
  processCap?: number;
  retry?: RetryPolicy;
  sleep?: (ms: number) => Promise<void>;
}

export interface StreamInput {
  parts: Part[];
  maxOutputTokens: number;
  settings?: ChatSettings;
}

export interface StructuredInput<T> extends StreamInput {
  schema: PortableSchema;
  /**
   * A looser schema for a caller that judges a reply item by item: a reply that fails `schema` but fits
   * this one is returned as it is, so one malformed item does not cost a second call for the whole answer.
   */
  accept?: PortableSchema;
  /** Type guard beyond the schema, if the caller has one. */
  check?: (v: unknown) => v is T;
}

export interface StructuredResult<T> {
  value: T;
  usage: Usage;
  model: string;
}

export interface EmbedResultView {
  vectors: Float32Array[];
  spaceId: string;
  usage: Usage;
}

export interface EmbeddingSpace {
  id: string;
  adapter: string;
  model: string;
  revision: string;
  dimensions: number;
  normalisation: string;
}

export interface PlanItem {
  role: Role;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface Estimate {
  low: number;
  mid: number;
  high: number;
  currency: string;
  /** Roles whose bound model has unknown prices: never counted as zero (AI-21). */
  unknownPrices: Role[];
  notConfigured: Role[];
}

export interface TestResult {
  role: Role;
  ok: boolean;
  latencyMs: number;
  model: string | null;
  structuredOk: boolean | null;
  cost: number | null;
  error: { code: string; message: string } | null;
}

/** A small semaphore per binding target (AI-8). */
class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    return () => {
      this.active--;
      this.waiting.shift()?.();
    };
  }
}

export function spaceOf(model: ModelEntry): EmbeddingSpace {
  const e = model.embedding;
  const revision = e?.revision ?? "unversioned";
  return {
    id: `${model.adapter}:${model.model}@${revision}`,
    adapter: model.adapter,
    model: model.model,
    revision,
    dimensions: e?.dimensions ?? 0,
    normalisation: e?.normalisation ?? "l2",
  };
}

interface Attempt {
  target: Resolved;
  retryOf: string | null;
  fallbackFrom: string | null;
}

/**
 * Thinking tokens a reasoning model may spend before its visible answer, by effort. Providers
 * count thinking against the output limit, so a caller's cap sized for the answer alone would be
 * used up before any text arrives (the M14 live check: every token went to thinking).
 */
export const thinkingAllowance: Record<string, number> = { none: 0, minimal: 512, low: 1024, medium: 4096, high: 8192 };

/**
 * The output tokens one call may use: the caller's cap for the visible answer, plus a thinking
 * allowance when the model reasons (the catalogue says so, or the binding sets an effort other
 * than "none"). The binding's `maxOutputTokens` and the model's maximum output bound the total.
 */
export function outputCap(model: ModelEntry, settings: ChatSettings, callerCap: number): number {
  const effort = settings.reasoningEffort;
  const reasons = effort !== undefined ? effort !== "none" : model.reasoning !== null;
  const thinking = reasons ? (thinkingAllowance[effort ?? "medium"] ?? thinkingAllowance["medium"]!) : 0;
  return Math.min(callerCap + thinking, settings.maxOutputTokens ?? Infinity, model.maxOutput || Infinity);
}

export class ProviderLayer {
  private readonly d: LayerDeps;
  private readonly processCap: CallCap | undefined;
  private readonly gates = new Map<string, Gate>();
  private readonly retry: RetryPolicy;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(d: LayerDeps) {
    this.d = d;
    this.processCap = d.processCap === undefined ? undefined : new CallCap("process", d.processCap);
    this.retry = d.retry ?? defaultRetry;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get replaying(): boolean {
    return this.d.cassette?.mode === "replay";
  }

  // ---- Role resolution and capability --------------------------------------------------------------

  private targets(ctx: CallContext): Resolved[] {
    const t = this.d.providers.targets(ctx.role);
    if (!Array.isArray(t)) {
      this.d.records.write({ ...base(ctx), outcome: "NotConfigured" });
      throw new AiError("NotConfigured", t.notConfigured, { transient: false });
    }
    // The bound model must serve the role it is bound to.
    const fit = t.filter(
      (r) => r.model.roles.includes(ctx.role) || (ctx.role === "extract" && r.model.roles.includes("chat")),
    );
    if (fit.length === 0) {
      this.d.records.write({ ...base(ctx), outcome: "NotConfigured" });
      throw new AiError("NotConfigured", `the model bound to ${ctx.role} does not serve that role`, {
        transient: false,
      });
    }
    const pin = ctx.pinned?.[ctx.role];
    if (pin) {
      // An approved job sends text only where its approval said (ING-12, D27): the primary must still be
      // the approved one, and only approved fallbacks are tried.
      const same = (r: Resolved, t: { providerId: string | null; modelId: string }): boolean =>
        (r.provider?.id ?? null) === t.providerId && r.model.id === t.modelId;
      if (!fit[0] || !same(fit[0], pin)) {
        this.d.records.write({ ...base(ctx), outcome: "NotConfigured" });
        throw new AiError("NotConfigured", `the ${ctx.role} binding changed after the run was approved`, {
          transient: false,
        });
      }
      const allowed = [pin, ...(pin.fallbacks ?? [])];
      const kept = fit.filter((r) => allowed.some((t) => same(r, t)));
      return ctx.role === "embed" ? kept.slice(0, 1) : kept;
    }
    return ctx.role === "embed" ? fit.slice(0, 1) : fit;
  }

  /** The catalogue entry of the role's bound model, or NotConfigured. */
  capabilities(role: Role): ModelEntry {
    const t = this.d.providers.targets(role);
    if (!Array.isArray(t)) throw new AiError("NotConfigured", t.notConfigured, { transient: false });
    return t[0]!.model;
  }

  /** The embedding space the `embed` role currently produces (AI-11). */
  embedSpace(): EmbeddingSpace {
    return spaceOf(this.capabilities("embed"));
  }

  /** Whether the role can be called at all right now (for degrading visibly, RL1). */
  available(role: Role): { ok: true } | { ok: false; reason: string } {
    try {
      const m = this.capabilities(role);
      if (m.adapter === "in-process" && !this.d.bundled.available()) {
        return { ok: false, reason: "the bundled embedding model is not installed" };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  countTokens(role: Role, parts: Part[]): { tokens: number; exact: boolean } {
    const m = this.capabilities(role);
    if (m.tokenizer === "wordpiece" && m.adapter === "in-process" && this.d.bundled.available()) {
      return { tokens: parts.reduce((n, p) => n + this.d.bundled.countTokens(p.text) + 2, 0), exact: true };
    }
    return { tokens: this.d.tokens.estimate(m.id, parts), exact: false };
  }

  /** Cost range for a plan under the current bindings (AI-21), in the instance currency. */
  estimate(plan: PlanItem[]): Estimate {
    let mid = 0;
    const unknownPrices = new Set<Role>();
    const notConfigured = new Set<Role>();
    for (const item of plan) {
      let m: ModelEntry;
      try {
        m = this.capabilities(item.role);
      } catch {
        notConfigured.add(item.role);
        continue;
      }
      const c = costMicros(m.prices, { inputTokens: item.inputTokens, outputTokens: item.outputTokens });
      if (c === null) unknownPrices.add(item.role);
      else mid += c * item.calls;
    }
    // The range: three quarters of the midpoint (cache hits, shorter outputs) to one and a half times it
    // (retries, repairs, longer outputs), the window AI-22 measures actual cost against.
    const round = (micros: number): number => Math.round(micros) / MICROS;
    return {
      low: round(mid * 0.75),
      mid: round(mid),
      high: round(mid * 1.5),
      currency: this.d.budgets.instance().currency,
      unknownPrices: [...unknownPrices],
      notConfigured: [...notConfigured],
    };
  }

  // ---- Preflight: policy, caps, budget (all before sending) ----------------------------------------

  private caps(ctx: CallContext): CallCap[] {
    return [...(this.processCap ? [this.processCap] : []), ...(ctx.caps ?? [])];
  }

  private preflight(
    ctx: CallContext,
    a: Attempt,
    worst: number | null,
    hash: string,
  ): { reservation: string | null; held: number; recordBase: ReturnType<typeof base> } {
    const { provider, model } = a.target;
    const recordBase = {
      ...base(ctx),
      providerId: provider?.id ?? null,
      adapter: model.adapter,
      model: model.model,
      retryOf: a.retryOf,
      fallbackFrom: a.fallbackFrom,
      requestHash: hash,
      estimatedMicros: worst,
    };
    const refuse = (code: AiError["code"], message: string): never => {
      this.d.records.write({ ...recordBase, outcome: code });
      throw new AiError(code, message, { transient: false });
    };
    // A cancelled turn or job sends nothing more (review finding 3): checked before every attempt.
    if (ctx.signal?.aborted) refuse("Timeout", "the call was cancelled before it was sent");
    if (provider && needsDataAck(model) && !provider.dataAck) {
      refuse(
        "PolicyBlocked",
        `the data notes for ${model.model} need an admin's acknowledgement before book text is sent`,
      );
    }
    if (this.replaying) return { reservation: null, held: 0, recordBase };
    for (const cap of this.caps(ctx)) {
      if (cap.remaining < 1) refuse("CapReached", `the ${cap.name} call cap (${cap.limit}) is reached`);
    }
    for (const s of ctx.spend ?? []) {
      if (worst === null) refuse("CapReached", "the job's spending cap cannot bound a model with unknown prices");
      // Refused before it is sent if its worst case would take the job past its cap (RL3, ING-13).
      else if (!s.fits(worst)) refuse("CapReached", "the call would take the job past its spending cap");
    }
    let reservation: string;
    try {
      reservation = this.d.budgets.reserve(worst, ctx.purpose);
    } catch (e) {
      if (e instanceof BudgetExceededError) refuse("BudgetExceeded", e.message);
      throw e;
    }
    for (const cap of this.caps(ctx)) cap.used++;
    // Hold the worst case against every money cap until the attempt settles (RL3, ING-13).
    const held = worst ?? 0;
    for (const s of ctx.spend ?? []) s.hold(held);
    return { reservation, held, recordBase };
  }

  private adapterFor(t: Resolved): { adapter: Adapter; target: AdapterTarget } {
    const raw = t.model.adapter === "in-process" ? this.d.bundled : this.d.adapters[t.model.adapter];
    if (!raw) throw new AiError("NotConfigured", `no adapter for ${t.model.adapter}`, { transient: false });
    const adapter = this.d.cassette ? this.d.cassette.wrap(raw) : raw;
    let apiKey: string | undefined;
    if (t.provider && !this.replaying) {
      // The target was resolved before the call queued: an admin may have moved, or turned off, its provider
      // since. What was approved for one address is never sent to another (AI-29, AI-36).
      const now = this.d.providers.get(t.provider.id);
      if (!now?.enabled || now.baseUrl !== t.provider.baseUrl)
        throw new AiError("NotConfigured", "the provider was changed while the call waited", { transient: false });
      try {
        apiKey = this.d.providers.secrets.useSecret(secretPurpose(t.provider.id), (v) => v);
      } catch (e) {
        if (e instanceof SecretNeedsReentryError)
          throw new AiError("AuthFailed", "the provider's key must be entered again", { transient: false });
        throw e;
      }
    }
    return {
      adapter,
      target: { baseUrl: t.provider?.baseUrl ?? "", apiKey, noStore: t.provider?.noStore ?? false },
    };
  }

  private gate(t: Resolved): Gate {
    const key = `${t.provider?.id ?? "in-process"}:${t.model.id}`;
    let g = this.gates.get(key);
    if (!g) {
      const limit = t.settings.maxConcurrent ?? (t.model.adapter === "in-process" ? 1 : 4);
      g = new Gate(Math.max(1, limit));
      this.gates.set(key, g);
    }
    return g;
  }

  private backoff(attempt: number, e: AiError): number {
    const hinted = e.retryAfterMs;
    const exp = this.retry.baseMs * 2 ** attempt;
    return Math.min(this.retry.maxMs, Math.max(exp, hinted ?? 0));
  }

  /**
   * What to do after a failed attempt: retry the same target (transient, nothing shown yet), move on to
   * the next explicit fallback (availability errors only, AI-31), skip a fallback the data policy blocks
   * (keeping the primary's error), or give up. A caller's abort always gives up at once.
   */
  private afterFailure(
    ctx: CallContext,
    e: unknown,
    s: { yielded: boolean; attempt: number; fallbackFrom: string | null; recordId: string | null },
  ):
    | { kind: "retry"; error: AiError; recordId: string; waitMs: number }
    | { kind: "fallback"; error: AiError; recordId: string }
    | { kind: "skip" } {
    if (!(e instanceof AiError) || ctx.signal?.aborted || s.yielded) throw e;
    if (s.fallbackFrom !== null && e.code === "PolicyBlocked") return { kind: "skip" };
    if (s.recordId === null) throw e;
    if (e.transient && s.attempt < this.retry.retries) {
      return { kind: "retry", error: e, recordId: s.recordId, waitMs: this.backoff(s.attempt, e) };
    }
    if (!fallbackCodes.has(e.code)) throw e;
    return { kind: "fallback", error: e, recordId: s.recordId };
  }

  // ---- Chat: stream, structured, judge ------------------------------------------------------------

  /**
   * A streamed chat call (role `chat` unless the context names another): text deltas, a usage report
   * and an end with a normalised finish reason (AI-7). A length cut-off throws Truncated with the
   * partial text, a content filter throws Refused (AI-33). Retries and fallbacks happen only before the
   * first delta reaches the caller.
   */
  async *stream(ctx: CallContext, input: StreamInput): AsyncIterable<StreamEvent> {
    yield* this.attempts(ctx, input, { buffered: false, repairOf: null });
  }

  /**
   * The one retry and fallback loop for chat (AI-9, AI-31). Streamed: retries only before the first delta
   * reaches the caller. Buffered (structured output): the whole answer is held, so any failed attempt can
   * be retried. `out.recordId` is the record of the attempt that answered, so a repair links to its own
   * call and never to another request's (AI-24).
   */
  private async *attempts(
    ctx: CallContext,
    input: StreamInput & { schema?: PortableSchema },
    o: { buffered: boolean; repairOf: string | null; out?: { recordId: string | null } },
  ): AsyncIterable<StreamEvent> {
    const targets = this.targets(ctx);
    let fallbackFrom: string | null = null;
    let last: AiError | undefined;
    for (const target of targets) {
      // A repair call is recorded as a retry of the call whose output it repairs (AI-24).
      let retryOf: string | null = fallbackFrom === null ? o.repairOf : null;
      for (let attempt = 0; ; attempt++) {
        const run = this.chatAttempt(ctx, input, { target, retryOf, fallbackFrom });
        let yielded = false;
        try {
          if (o.buffered) {
            const events: StreamEvent[] = [];
            for await (const ev of run.events) events.push(ev);
            if (o.out) o.out.recordId = run.recordId();
            yield* events;
          } else {
            for await (const ev of run.events) {
              if (ev.type === "delta") yielded = true;
              yield ev;
            }
            if (o.out) o.out.recordId = run.recordId();
          }
          return;
        } catch (e) {
          const next = this.afterFailure(ctx, e, { yielded, attempt, fallbackFrom, recordId: run.recordId() });
          if (next.kind === "retry") {
            last = next.error;
            retryOf = next.recordId;
            await this.sleep(next.waitMs);
            continue;
          }
          if (next.kind === "skip") break;
          last = next.error;
          fallbackFrom = next.recordId;
          break;
        }
      }
    }
    throw last ?? new AiError("NotConfigured", "no target answered", { transient: false });
  }

  private chatAttempt(
    ctx: CallContext,
    input: StreamInput & { schema?: PortableSchema },
    a: Attempt,
  ): { events: AsyncIterable<StreamEvent>; recordId: () => string | null } {
    const state: { recordId: string | null } = { recordId: null };
    return { events: this.chatEvents(ctx, input, a, state), recordId: () => state.recordId };
  }

  private async *chatEvents(
    ctx: CallContext,
    input: StreamInput & { schema?: PortableSchema },
    a: Attempt,
    state: { recordId: string | null },
  ): AsyncIterable<StreamEvent> {
    const { model, settings: bound } = a.target;
    const settings: ChatSettings = {
      ...(model.defaultEffort !== undefined ? { reasoningEffort: model.defaultEffort } : {}),
      ...bound,
      ...input.settings,
    };
    const maxOut = outputCap(model, settings, input.maxOutputTokens);
    const req: ChatRequest = {
      model: model.model,
      parts: input.parts,
      maxOutputTokens: maxOut,
      settings: {
        // Unset settings are left out, so they do not change the request hash.
        ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
        ...(settings.reasoningEffort !== undefined ? { reasoningEffort: settings.reasoningEffort } : {}),
      },
      streaming: model.streaming,
      ...(input.schema ? { schema: input.schema, structuredMode: model.structuredOutput } : {}),
    };
    const hash = requestHash(model.adapter, "stream", req);
    // Priced on what is sent: the caller's parts plus any schema framing the adapter adds (RL3).
    const priced = framedParts(req).priced;
    const inputEstimate = this.d.tokens.estimate(model.id, priced);
    if (inputEstimate > model.contextWindow) {
      state.recordId = this.d.records.write({
        ...base(ctx),
        adapter: model.adapter,
        model: model.model,
        outcome: "ContextTooLong",
      });
      throw new AiError("ContextTooLong", "the request is longer than the model's context window", {
        transient: false,
      });
    }
    const worst = costMicros(model.prices, { inputTokens: inputEstimate, outputTokens: maxOut });
    // Queue first, then reserve: a reservation's clock starts when the request can actually be sent.
    const release = await this.gate(a.target).acquire();
    let pre: ReturnType<ProviderLayer["preflight"]>;
    try {
      pre = this.preflight(ctx, a, worst, hash);
    } catch (e) {
      release();
      state.recordId = null;
      throw e;
    }
    const started = Date.now();
    let firstTokenMs: number | null = null;
    let text = "";
    let usage: Usage | undefined;
    let finishReason: string | null = null;
    let resultModel = model.model;
    let outcome = "ok";
    let sent = false;
    let notSent = false;
    const call = callSignal(ctx.signal, settings.timeoutMs ?? defaultTimeoutMs.chat);
    const signal = call.signal;
    try {
      const { adapter, target } = this.adapterFor(a.target);
      sent = true;
      for await (const ev of adapter.stream(target, req, signal)) {
        if (ev.type === "delta") {
          firstTokenMs ??= Date.now() - started;
          text += ev.text;
          yield ev;
        } else if (ev.type === "usage") {
          usage = ev.usage;
        } else {
          finishReason = ev.finishReason;
          resultModel = ev.model;
        }
      }
      const u = usage ?? {
        inputTokens: inputEstimate,
        cachedTokens: 0,
        outputTokens: Math.ceil(text.length / 3),
        exact: false,
      };
      usage = u;
      yield { type: "usage", usage: u };
      if (finishReason === "length")
        throw new AiError("Truncated", "the answer was cut off by the length limit", {
          partial: text,
          transient: false,
        });
      if (finishReason === "refused")
        throw new AiError("Refused", "the provider refused to answer", { partial: text, transient: false });
      if (finishReason !== "stop")
        throw new AiError("Unavailable", "the provider ended the answer with an error", {
          transient: text.length === 0,
        });
      if (text.length === 0)
        throw new AiError("Unavailable", "the model returned an empty reply", { transient: false });
      yield { type: "end", finishReason: "stop", model: resultModel };
    } catch (e) {
      const err = call.timedOut()
        ? new AiError("Timeout", "the provider did not answer in time", { transient: text.length === 0 })
        : e instanceof AiError
          ? e
          : new AiError("Unavailable", "the provider call failed", { transient: true });
      outcome = err.code;
      notSent = err.notSent;
      throw err;
    } finally {
      call.done();
      release();
      const u = usage ?? {
        inputTokens: inputEstimate,
        cachedTokens: 0,
        outputTokens: Math.ceil(text.length / 3),
        exact: false,
      };
      // Nothing came back and no usage was reported. A request that reached the provider may still be
      // billed, so it counts at its input estimate (D27); only one that never left costs nothing.
      const nothing = usage === undefined && text.length === 0;
      // A thinking model stopped part-way has been thinking, and is billed for it, without saying how much:
      // the whole reservation counts, or a reader who keeps pressing Stop could spend past the budget.
      const hidden =
        usage === undefined && sent && !notSent && !!model.reasoning?.length && (text.length > 0 || signal.aborted);
      const actual = this.replaying
        ? 0
        : hidden
          ? (worst ?? 0)
          : nothing
            ? sent && !notSent
              ? (costMicros(model.prices, { inputTokens: inputEstimate, outputTokens: 0 }) ?? 0)
              : 0
            : (costMicros(model.prices, u) ?? worst ?? 0);
      if (pre.reservation) this.d.budgets.settle(pre.reservation, actual);
      for (const s of ctx.spend ?? []) s.settle(pre.held, actual);
      if (u.exact && !this.replaying) this.d.tokens.calibrate(model.id, partsChars(priced), u.inputTokens);
      state.recordId = this.d.records.write({
        ...pre.recordBase,
        model: resultModel,
        inputTokens: u.inputTokens,
        cachedTokens: u.cachedTokens,
        outputTokens: u.outputTokens,
        reasoningTokens: u.reasoningTokens ?? null,
        tokensExact: u.exact,
        actualMicros: actual,
        firstTokenMs,
        latencyMs: Date.now() - started,
        outcome,
        finishReason,
        replayed: this.replaying,
      });
    }
  }

  /**
   * A structured call (AI-5): the strongest mechanism the model supports, then the result is validated
   * here against the schema whatever the provider claims. One repair attempt (a recorded call) is made
   * with the problems named; then SchemaInvalid.
   */
  async structured<T>(ctx: CallContext, input: StructuredInput<T>): Promise<StructuredResult<T>> {
    const problems = checkPortable(input.schema);
    if (problems.length) throw new Error(`schema outside the portable subset: ${problems.join("; ")}`);
    const once = async (
      parts: Part[],
      repairOf: string | null,
    ): Promise<{ text: string; usage: Usage; model: string; recordId: string | null }> => {
      let text = "";
      let usage: Usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, exact: false };
      let model = "";
      const out = { recordId: null as string | null };
      for await (const ev of this.attempts(ctx, { ...input, parts }, { buffered: true, repairOf, out })) {
        if (ev.type === "delta") text += ev.text;
        else if (ev.type === "usage") usage = ev.usage;
        else model = ev.model;
      }
      return { text, usage, model, recordId: out.recordId };
    };
    const check = (text: string): { ok: true; value: T } | { ok: false; errors: string[] } => {
      const parsed = parseJsonOutput(text);
      if (!parsed.ok) return { ok: false, errors: [parsed.error] };
      let errors = validate(input.schema, parsed.value);
      if (errors.length && input.accept) errors = validate(input.accept, parsed.value);
      if (errors.length === 0 && input.check && !input.check(parsed.value))
        errors.push("$: rejected by the caller's check");
      return errors.length ? { ok: false, errors } : { ok: true, value: parsed.value as T };
    };
    const first = await once(input.parts, null);
    const r1 = check(first.text);
    if (r1.ok) return { value: r1.value, usage: first.usage, model: first.model };
    const repair: Part[] = [
      ...input.parts,
      { kind: "history", speaker: "assistant", text: first.text },
      {
        kind: "user",
        text: `That reply did not match the JSON Schema: ${r1.errors.slice(0, 10).join("; ")}. Reply again with only the corrected JSON.`,
      },
    ];
    const second = await once(repair, first.recordId);
    const r2 = check(second.text);
    if (r2.ok) return { value: r2.value, usage: second.usage, model: second.model };
    throw new AiError(
      "SchemaInvalid",
      `the model's output did not match the schema after one repair (${r2.errors.slice(0, 3).join("; ")})`,
      {
        transient: false,
      },
    );
  }

  /** The judge role (ai-providers §6): structured output under the judge binding. */
  judge<T>(ctx: Omit<CallContext, "role">, input: StructuredInput<T>): Promise<StructuredResult<T>> {
    return this.structured({ ...ctx, role: "judge" }, input);
  }

  // ---- Embeddings ---------------------------------------------------------------------------------

  /**
   * Embed texts in the bound space (AI-11). Never falls back to another space (AI-32): the only retry
   * is the same target after a transient failure.
   */
  async embed(
    ctx: Omit<CallContext, "role">,
    input: { texts: string[]; inputType: "document" | "query"; spaceId?: string },
  ): Promise<EmbedResultView> {
    const c: CallContext = { ...ctx, role: "embed" };
    const t = this.embedTarget(c, input.spaceId);
    const space = spaceOf(t.model);
    let retryOf: string | null = null;
    for (let attempt = 0; ; attempt++) {
      const req: EmbedRequest = { model: t.model.model, texts: input.texts, inputType: input.inputType };
      const hash = requestHash(t.model.adapter, "embed", req);
      const counted =
        t.model.adapter === "in-process" && this.d.bundled.available()
          ? input.texts.reduce((n, x) => n + this.d.bundled.countTokens(x) + 2, 0)
          : this.d.tokens.estimate(
              t.model.id,
              input.texts.map((text) => ({ kind: "user" as const, text })),
            );
      const worst = costMicros(t.model.prices, { inputTokens: counted, outputTokens: 0 });
      const release = await this.gate(t).acquire();
      let pre: ReturnType<ProviderLayer["preflight"]>;
      try {
        pre = this.preflight(c, { target: t, retryOf, fallbackFrom: null }, worst, hash);
      } catch (e) {
        release();
        throw e;
      }
      const started = Date.now();
      let outcome = "ok";
      let usage: Usage = { inputTokens: counted, cachedTokens: 0, outputTokens: 0, exact: false };
      const call = callSignal(ctx.signal, t.settings.timeoutMs ?? defaultTimeoutMs.embed);
      let retryAfter: number | undefined;
      let billable = false;
      try {
        const { adapter, target: at } = this.adapterFor(t);
        billable = true;
        const r = await adapter.embed(at, req, call.signal);
        if (r.usage.exact) usage = r.usage;
        const dims = r.vectors[0]?.length ?? space.dimensions;
        if (space.dimensions && dims !== space.dimensions) {
          throw new AiError(
            "Unavailable",
            `the model returned ${dims}-dimensional vectors; the catalogue says ${space.dimensions}`,
            { transient: false },
          );
        }
        return { vectors: r.vectors.map(normalise), spaceId: space.id, usage };
      } catch (e) {
        const err = call.timedOut()
          ? new AiError("Timeout", "the embedding call did not finish in time")
          : e instanceof AiError
            ? e
            : new AiError("Unavailable", "the embedding call failed", { transient: false });
        outcome = err.code;
        if (err.notSent) billable = false;
        if (!err.transient || attempt >= this.retry.retries || ctx.signal?.aborted) throw err;
        retryAfter = this.backoff(attempt, err);
      } finally {
        call.done();
        release();
        // A failed call that reached the provider counts at its input estimate (D27); one that never left
        // costs nothing.
        const actual =
          this.replaying || (outcome !== "ok" && !billable) ? 0 : (costMicros(t.model.prices, usage) ?? worst ?? 0);
        if (pre.reservation) this.d.budgets.settle(pre.reservation, actual);
        for (const s of c.spend ?? []) s.settle(pre.held, actual);
        retryOf = this.d.records.write({
          ...pre.recordBase,
          inputTokens: usage.inputTokens,
          cachedTokens: 0,
          outputTokens: 0,
          tokensExact: usage.exact,
          actualMicros: actual,
          latencyMs: Date.now() - started,
          outcome,
          replayed: this.replaying,
        });
      }
      if (retryAfter !== undefined) await this.sleep(retryAfter);
    }
  }

  /**
   * The target that embeds in `spaceId` (default: the bound space). A query must be embedded in the space
   * of the vectors it searches (AI-I4); while a re-embedding runs, the old space is still served if it is
   * the bundled model's, which is always available in process (AI-12).
   */
  private embedTarget(ctx: CallContext, spaceId: string | undefined): Resolved {
    const bound = this.targets(ctx)[0]!;
    if (spaceId === undefined || spaceOf(bound.model).id === spaceId) return bound;
    const bundled = this.d.catalogue.get(bundledEmbedModelId);
    if (bundled && spaceOf(bundled).id === spaceId) return { provider: null, model: bundled, settings: {} };
    this.d.records.write({ ...base(ctx), outcome: "NotConfigured" });
    throw new AiError("NotConfigured", "no configured model embeds in that space", { transient: false });
  }

  // ---- Provider test (AI-28) ----------------------------------------------------------------------

  /** One minimal call for the role, with no book text, recorded with purpose `provider-test`. */
  async test(role: Role, userId: string | undefined): Promise<TestResult> {
    const started = Date.now();
    // Each test has its own operation id, so two admins testing at once never see each other's cost.
    const ctx = {
      purpose: "provider-test",
      purposeRef: `provider-test:${this.d.records.mark()}:${++this.tests}`,
      ...(userId ? { payerUserId: userId } : {}),
    };
    let model: string | null = null;
    let structuredOk: boolean | null = null;
    try {
      if (role === "embed") {
        await this.embed(ctx, { texts: ["A short test sentence."], inputType: "document" });
        model = this.capabilities("embed").model;
      } else if (role === "chat") {
        let text = "";
        for await (const ev of this.stream(
          { ...ctx, role },
          { parts: [{ kind: "user", text: "Reply with the single word: ready" }], maxOutputTokens: 16 },
        )) {
          if (ev.type === "delta") text += ev.text;
          if (ev.type === "end") model = ev.model;
        }
        if (!text.trim()) throw new AiError("Unavailable", "the model returned an empty reply", { transient: false });
      } else if (role === "extract" || role === "judge") {
        const r = await this.structured(
          { ...ctx, role },
          {
            parts: [{ kind: "user", text: 'Reply with a JSON object whose "ok" field is true.' }],
            schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
            maxOutputTokens: 32,
          },
        );
        model = r.model;
        structuredOk = true;
      } else {
        throw new AiError("NotConfigured", `Release 1 has no ${role} adapter (device read-aloud, D18)`, {
          transient: false,
        });
      }
      return {
        role,
        ok: true,
        latencyMs: Date.now() - started,
        model,
        structuredOk,
        cost: this.testCost(ctx.purposeRef),
        error: null,
      };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError("Unavailable", "the test failed", { transient: false });
      if (err.code === "SchemaInvalid") structuredOk = false;
      return {
        role,
        ok: false,
        latencyMs: Date.now() - started,
        model,
        structuredOk,
        cost: this.testCost(ctx.purposeRef),
        error: { code: err.code, message: err.message },
      };
    }
  }

  private tests = 0;

  private testCost(ref: string): number | null {
    const u = this.d.records.usageOf(ref);
    if (u.calls === 0 || u.costMicros === null) return null;
    return u.costMicros / MICROS;
  }
}

function base(ctx: CallContext): {
  role: string;
  purpose: string;
  purposeRef: string | null;
  payerUserId: string | null;
  bookId: string | null;
  bindingRole: string;
} {
  return {
    role: ctx.role,
    bindingRole: ctx.role,
    purpose: ctx.purpose,
    purposeRef: ctx.purposeRef ?? ctx.turnId ?? ctx.jobId ?? null,
    payerUserId: ctx.payerUserId ?? null,
    bookId: ctx.bookId ?? null,
  };
}

function normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  if (n === 0 || Math.abs(n - 1) < 1e-6) return v;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n;
  return out;
}

/**
 * The signal for one provider call: the caller's signal, the call's timeout and the call's own end, so
 * a caller that stops reading also stops the request (no orphaned stream keeps running and billing).
 */
function callSignal(
  caller: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timedOut: () => boolean; done: () => void } {
  const own = new AbortController();
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([own.signal, timeout, ...(caller ? [caller] : [])]);
  return {
    signal,
    timedOut: () => timeout.aborted && !caller?.aborted,
    done: () => own.abort(),
  };
}

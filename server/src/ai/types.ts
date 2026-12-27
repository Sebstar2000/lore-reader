// SPDX-License-Identifier: AGPL-3.0-only
// The provider layer's own thin interface (AI-2, ai-providers §6): roles, request parts, call context,
// normalised stream events and the typed errors every caller sees.

export const roles = ["chat", "extract", "embed", "judge", "tts", "align"] as const;
export type Role = (typeof roles)[number];

/**
 * One ordered, labelled part of a request (AI-4, AI-16). Parts are sent in the caller's order. Callers
 * mark the stable prefix (system rules, persona, static layers) `cacheable`.
 */
export interface Part {
  kind: "system" | "context" | "history" | "user";
  text: string;
  cacheable?: boolean;
  /** For history parts: who said it. */
  speaker?: "user" | "assistant";
}

/** A hard call cap (AI-20): per process run, per job or per conversation turn. */
export class CallCap {
  readonly name: string;
  readonly limit: number;
  used = 0;

  constructor(name: string, limit: number) {
    this.name = name;
    this.limit = limit;
  }

  get remaining(): number {
    return Math.max(0, this.limit - this.used);
  }
}

/**
 * A money cap (ING-13): a job's lease carries one, and every call that names it is refused before it is
 * sent when its worst-case cost would take the spending past the limit. A model with unknown prices is
 * refused outright, since its cost cannot be bounded. Amounts are in micro-units of the instance currency.
 */
export class SpendCap {
  readonly limitMicros: number;
  spentMicros: number;
  /**
   * Worst cases of calls sent and not yet settled. Parallel steps of one job share the cap, so each call
   * holds its worst case until it settles; otherwise two calls could both fit the same remaining room.
   */
  reservedMicros = 0;

  constructor(limitMicros: number, spentMicros = 0) {
    this.limitMicros = limitMicros;
    this.spentMicros = spentMicros;
  }

  /** Whether a call with this worst case fits beside what is spent and held. */
  fits(worstMicros: number): boolean {
    return this.spentMicros + this.reservedMicros + worstMicros <= this.limitMicros;
  }

  hold(worstMicros: number): void {
    this.reservedMicros += worstMicros;
  }

  /** Release a call's hold and charge what it actually cost. Called once per attempt, on every path. */
  settle(heldMicros: number, actualMicros: number): void {
    this.reservedMicros = Math.max(0, this.reservedMicros - heldMicros);
    this.spentMicros += actualMicros;
  }
}

/**
 * Cap sizes, given numbers here as acceptance 3.4 asks (recorded in ai-providers §10): a job may make
 * twice the calls its estimate plans plus ten (retries, repairs, regenerations); a conversation turn may
 * make four (the answer, a repair and two regenerations after a B11 hit). Scripts, evals and agents get
 * zero unless they are given a cap explicitly, so an unattended run spends nothing by default.
 */
export const capSizes = {
  job: (estimatedCalls: number): number => Math.ceil(estimatedCalls * 2) + 10,
  turn: 4,
  script: 0,
} as const;

export interface PinnedTarget {
  providerId: string | null;
  modelId: string;
  fallbacks?: { providerId: string | null; modelId: string }[];
}

/** Who and what a call is for (ai-providers §6). Never sent to a provider. */
export interface CallContext {
  role: Role;
  /** What the call is for: `conversation`, `passages`, `extraction`, `provider-test`, `eval`... */
  purpose: string;
  purposeRef?: string;
  payerUserId?: string;
  bookId?: string;
  jobId?: string;
  turnId?: string;
  /** Job or turn caps that apply besides the process cap. */
  caps?: CallCap[];
  /** Money caps that apply (a job lease's spending cap, ING-13). */
  spend?: SpendCap[];
  /**
   * The targets an approved job may use, per role: the primary and its fallbacks as approved (ING-12).
   * A call whose live binding no longer matches is refused rather than sent somewhere not approved.
   */
  pinned?: Partial<Record<Role, PinnedTarget | null>>;
  signal?: AbortSignal;
}

/**
 * The calls one conversation turn makes, as one unit of accounting (AI-19, AI-20): question classification,
 * retrieval, generation, repair and regeneration all carry the same payer, turn id, caps and cancel signal.
 * A question is embedded once per embedding space per turn, even across the books of a collection.
 */
export interface TurnScope {
  payerUserId?: string;
  turnId?: string;
  caps?: CallCap[];
  signal?: AbortSignal;
  /** Query vectors already made this turn, by `queryKey(spaceId, text)`. */
  queryVectors: Map<string, Float32Array>;
  /** Every text this turn searches for: they are embedded in one call, since each call counts against its cap. */
  queries?: readonly string[];
}

export function turnScope(s: Omit<TurnScope, "queryVectors"> = {}): TurnScope {
  return { ...s, queryVectors: new Map() };
}

export const queryKey = (spaceId: string, text: string): string => `${spaceId}\u0000${text}`;

/** One query's vector in a space: kept from earlier in the turn, or embedded with all the turn's other queries. */
export async function queryVector(
  turn: TurnScope | undefined,
  spaceId: string,
  text: string,
  embed: (texts: string[]) => Promise<{ vectors: Float32Array[]; spaceId: string }>,
): Promise<{ vector: Float32Array; spaceId: string }> {
  const kept = turn?.queryVectors.get(queryKey(spaceId, text));
  if (kept) return { vector: kept, spaceId };
  const others = (turn?.queries ?? []).filter((q) => q !== text && !turn!.queryVectors.has(queryKey(spaceId, q)));
  const texts = [text, ...new Set(others)];
  const r = await embed(texts);
  texts.forEach((t, i) => turn?.queryVectors.set(queryKey(r.spaceId, t), r.vectors[i]!));
  return { vector: r.vectors[0]!, spaceId: r.spaceId };
}

/** The call context fields a turn scope fills in. */
export function turnFields(t: TurnScope | undefined): Pick<CallContext, "payerUserId" | "turnId" | "caps" | "signal"> {
  if (!t) return {};
  return {
    ...(t.payerUserId ? { payerUserId: t.payerUserId } : {}),
    ...(t.turnId ? { turnId: t.turnId } : {}),
    ...(t.caps ? { caps: t.caps } : {}),
    ...(t.signal ? { signal: t.signal } : {}),
  };
}

export type FinishReason = "stop" | "length" | "refused" | "error";

export interface Usage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** Of the output, the tokens a thinking model spent reasoning, when the provider reports them. */
  reasoningTokens?: number;
  /** True when the provider reported the counts; false when the layer estimated them. */
  exact: boolean;
}

export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage }
  | { type: "end"; finishReason: FinishReason; model: string };

export interface ChatSettings {
  temperature?: number;
  reasoningEffort?: string;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export const errorCodes = [
  "NotConfigured",
  "BudgetExceeded",
  "CapReached",
  "PolicyBlocked",
  "RateLimited",
  "Unavailable",
  "Timeout",
  "AuthFailed",
  "ContextTooLong",
  "Refused",
  "Truncated",
  "SchemaInvalid",
  "ReplayMiss",
] as const;
export type AiErrorCode = (typeof errorCodes)[number];

/** Errors after which an explicit fallback may be tried (AI-31). */
export const fallbackCodes: ReadonlySet<AiErrorCode> = new Set(["Unavailable", "Timeout", "RateLimited"]);

/**
 * A typed provider-layer error (AI-33). Messages never contain secrets, prompts or responses; a
 * `Truncated` error carries the partial output for the caller to show as cut off.
 */
export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly retryAfterMs: number | undefined;
  /** `Truncated`: what arrived before the length limit. */
  readonly partial: string | undefined;
  /** `Refused`: the provider's category, if it gave one. */
  readonly category: string | undefined;
  /** Retrying the same request may succeed (rate limits, server errors, network). */
  readonly transient: boolean;
  /** The request never reached the provider (no connection): it cannot have been billed. */
  readonly notSent: boolean;

  constructor(
    code: AiErrorCode,
    message: string,
    opts: {
      retryAfterMs?: number | undefined;
      partial?: string | undefined;
      category?: string | undefined;
      transient?: boolean;
      notSent?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.retryAfterMs = opts.retryAfterMs;
    this.partial = opts.partial;
    this.category = opts.category;
    this.transient = opts.transient ?? (code === "RateLimited" || code === "Unavailable" || code === "Timeout");
    this.notSent = opts.notSent ?? false;
  }
}

export function isAiError(e: unknown, code?: AiErrorCode): e is AiError {
  return e instanceof AiError && (code === undefined || e.code === code);
}

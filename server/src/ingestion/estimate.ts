// SPDX-License-Identifier: AGPL-3.0-only
// Cost estimates for a planned run (ingestion §6.2, ING-12, ING-15). Each pass's cost model (calls and
// tokens per 100,000 words, from the facet declaration) is scaled by the words in the steps the run still
// has to make, priced through the provider layer, and shown as a low-to-high range of calls, tokens,
// money and duration. Steps already cached are left out, so a re-run of unchanged text costs nothing.
import type { ProviderLayer } from "../ai/layer.ts";
import type { Role } from "../ai/types.ts";

export interface Range {
  low: number;
  high: number;
}

export interface JobEstimate {
  steps: number;
  /** Steps that call a model. */
  modelSteps: number;
  /** Model steps whose result is known to be cached already (left out of the cost). */
  cachedSteps: number;
  calls: Range;
  tokensIn: Range;
  tokensOut: Range;
  money: { low: number; high: number; currency: string };
  durationSeconds: Range;
  /** Roles whose bound model has unknown prices: never counted as zero (AI-21). */
  unknownPrices: Role[];
  notConfigured: Role[];
  perPass: { pass: string; role: Role; calls: Range; money: Range }[];
  /** The worst case of the largest single call (in money), the headroom the spending cap adds. */
  maxCallMoney: number;
}

/** A pass's cost model, per 100,000 words of the text it covers (facet contract §3). */
export interface CostModel {
  callsPer100k: number;
  inputTokensPer100k: number;
  outputTokensPer100k: number;
  /**
   * Tokens every call carries whatever the text's length: rules, instructions, the registry, and the
   * smallest answer. Defaults to `perCallDefault`. Matters most for short sections.
   */
  perCall?: { inputTokens: number; outputTokens: number };
}

export const perCallDefault = { inputTokens: 400, outputTokens: 150 };

export interface PassCost {
  pass: string;
  role: Role;
  /** Uncached model steps of this pass: each is at least one call. */
  steps: number;
  /** Words covered by those steps. */
  words: number;
  model: CostModel;
  /**
   * The largest single call of this pass, in tokens: what the provider layer will count as that call's
   * worst case. The lease's spending cap leaves room for one such call (ING-13, RL3).
   */
  maxCall?: { inputTokens: number; outputTokens: number };
}

/** Seconds a call may take, low and high, for the duration range (a provider call or a local model). */
const secondsPerCall = { low: 2, high: 30 };

export function estimateRun(
  layer: ProviderLayer,
  items: readonly PassCost[],
  meta: { steps: number; modelSteps: number; cachedSteps: number; concurrency?: number },
): JobEstimate {
  const unknown = new Set<Role>();
  const notConfigured = new Set<Role>();
  let callsLow = 0;
  let inMid = 0;
  let outMid = 0;
  let low = 0;
  let high = 0;
  let currency = layer.estimate([]).currency;
  let maxCall = 0;
  const perPass: JobEstimate["perPass"] = [];
  for (const it of items) {
    if (it.steps === 0) continue;
    const scale = it.words / 100_000;
    const calls = Math.max(it.steps, Math.ceil(it.model.callsPer100k * scale));
    const per = it.model.perCall ?? perCallDefault;
    const tokensIn = Math.ceil(it.model.inputTokensPer100k * scale) + calls * per.inputTokens;
    const tokensOut = Math.ceil(it.model.outputTokensPer100k * scale) + calls * per.outputTokens;
    const e = layer.estimate([
      {
        role: it.role,
        calls,
        inputTokens: Math.ceil(tokensIn / calls),
        outputTokens: Math.ceil(tokensOut / calls),
      },
    ]);
    currency = e.currency;
    for (const r of e.unknownPrices) unknown.add(r);
    for (const r of e.notConfigured) notConfigured.add(r);
    if (it.maxCall) maxCall = Math.max(maxCall, layer.estimate([{ role: it.role, calls: 1, ...it.maxCall }]).high);
    callsLow += calls;
    inMid += tokensIn;
    outMid += tokensOut;
    low += e.low;
    high += e.high;
    perPass.push({
      pass: it.pass,
      role: it.role,
      calls: { low: calls, high: highCalls(calls) },
      money: { low: e.low, high: e.high },
    });
  }
  const conc = Math.max(1, meta.concurrency ?? 1);
  const round = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;
  return {
    steps: meta.steps,
    modelSteps: meta.modelSteps,
    cachedSteps: meta.cachedSteps,
    calls: { low: callsLow, high: highCalls(callsLow) },
    tokensIn: { low: Math.ceil(inMid * 0.75), high: Math.ceil(inMid * 1.5) },
    tokensOut: { low: Math.ceil(outMid * 0.75), high: Math.ceil(outMid * 1.5) },
    money: { low: round(low), high: round(high), currency },
    durationSeconds: {
      low: Math.ceil((callsLow * secondsPerCall.low) / conc),
      high: Math.ceil(highCalls(callsLow) * secondsPerCall.high),
    },
    unknownPrices: [...unknown],
    notConfigured: [...notConfigured],
    perPass,
    maxCallMoney: round(maxCall),
  };
}

/** Repairs, one lint regeneration and a second speaker question can add calls: half again, plus one. */
function highCalls(calls: number): number {
  return calls === 0 ? 0 : Math.ceil(calls * 1.5) + 1;
}

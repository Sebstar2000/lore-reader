// SPDX-License-Identifier: AGPL-3.0-only
// Token counts for context assembly (BND-36): from the provider layer for the bound chat model, or, where
// none is bound or it cannot count, a conservative estimate that never undercounts (the provider layer's
// own estimator: 3 characters per token, a 10% margin and per-part framing). Counts are cached by model
// and content hash. The trace says which method counted.
import { createHash } from "node:crypto";

export type CountMethod = "provider" | "estimate";

/** Counts one text as the bound model would; `exact` false means an estimate with a margin. */
export type CountFn = (text: string) => { tokens: number; exact: boolean };

/** The fallback estimate: as ai/tokens.ts before any calibration (overcounts English prose). */
export function estimateTokens(text: string): number {
  return Math.ceil((text.length / 3.0 + 8) * 1.1);
}

export const estimateCount: CountFn = (text) => ({ tokens: estimateTokens(text), exact: false });

export class TokenCache {
  private readonly cache = new Map<string, { tokens: number; exact: boolean }>();
  private readonly max: number;

  constructor(max = 20_000) {
    this.max = max;
  }

  count(model: string, text: string, fn: CountFn): { tokens: number; exact: boolean } {
    const key = `${model}\n${createHash("sha256").update(text).digest("base64url")}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const r = fn(text);
    if (this.cache.size >= this.max) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, r);
    return r;
  }
}

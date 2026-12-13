// SPDX-License-Identifier: AGPL-3.0-only
// Per-address and per-user rate limits (SRV-63): fixed one-minute windows held in memory. They reset on
// restart, which is acceptable for rate limits; spending caps persist in budgets (RL3).
import type { Clock } from "../determinism.ts";

export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();

  private readonly clock: Clock;
  private readonly windowMs: number;

  constructor(clock: Clock, windowMs = 60_000) {
    this.clock = clock;
    this.windowMs = windowMs;
  }

  /** Count a request; returns seconds to wait when over `limit`, else 0. */
  hit(key: string, limit: number): number {
    const now = this.clock.now().getTime();
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
      if (this.windows.size > 50_000) this.prune(now);
    }
    w.count++;
    return w.count > limit ? Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)) : 0;
  }

  private prune(now: number): void {
    for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
  }
}

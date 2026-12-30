// SPDX-License-Identifier: AGPL-3.0-only
// Sign-in throttling (SRV-21). Failures are counted per account identifier and per client address in the
// database, so a restart does not reset them. The identifier key is the case-folded identifier as typed,
// whether or not an account has it, so a throttled answer never reveals that an account exists.
//
// Numbers: 10 failures per identifier from one address, 50 per address, and 100 per identifier from
// everywhere, within 15 minutes; then refused until the window ends. The tight limit is per address so that
// a stranger who knows a username cannot keep its owner out; the wide one bounds a guess spread over many
// addresses. Each attempt is counted before the password is checked, so concurrent attempts cannot slip past
// the limit while a hash is computed; a successful attempt then clears its own count and takes its one back
// from the shared ones. An IPv6 client counts as its /64.
import type { DatabaseSync } from "node:sqlite";
import { limitAddress } from "../http/client-ip.ts";
import type { Clock } from "../determinism.ts";
import { problems } from "../http/problem.ts";

export const throttleWindowMs = 15 * 60 * 1000;
export const maxFailuresPerIdentifier = 10;
export const maxFailuresPerAddress = 50;
export const maxFailuresPerIdentifierAnywhere = 100;

export class SignInThrottle {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  private state(key: string): { started: number; failures: number } | undefined {
    const row = this.db.prepare(`SELECT window_started_at, failures FROM sign_in_throttle WHERE key = ?`).get(key) as
      { window_started_at: string; failures: number } | undefined;
    if (!row) return undefined;
    const started = Date.parse(row.window_started_at);
    if (this.clock.now().getTime() - started >= throttleWindowMs) return undefined;
    return { started, failures: row.failures };
  }

  /** Throws 429 when either key has used up its failures; call before checking the password. */
  check(keys: { key: string; max: number }[]): void {
    let wait = 0;
    for (const { key, max } of keys) {
      const s = this.state(key);
      if (s && s.failures >= max) wait = Math.max(wait, s.started + throttleWindowMs - this.clock.now().getTime());
    }
    if (wait > 0) throw problems.rateLimited(Math.ceil(wait / 1000));
  }

  fail(keys: string[]): void {
    const now = this.clock.now();
    for (const key of keys) {
      if (this.state(key)) {
        this.db.prepare(`UPDATE sign_in_throttle SET failures = failures + 1 WHERE key = ?`).run(key);
      } else {
        this.db
          .prepare(
            `INSERT INTO sign_in_throttle (key, window_started_at, failures) VALUES (?, ?, 1)
             ON CONFLICT (key) DO UPDATE SET window_started_at = excluded.window_started_at, failures = 1`,
          )
          .run(key, now.toISOString());
      }
    }
  }

  /** Take back one counted failure (the attempt succeeded). */
  forgive(key: string): void {
    this.db.prepare(`UPDATE sign_in_throttle SET failures = MAX(0, failures - 1) WHERE key = ?`).run(key);
  }

  clear(key: string): void {
    this.db.prepare(`DELETE FROM sign_in_throttle WHERE key = ?`).run(key);
  }

  /** Drop finished windows (runs with the session purge). */
  purge(): void {
    this.db
      .prepare(`DELETE FROM sign_in_throttle WHERE window_started_at <= ?`)
      .run(new Date(this.clock.now().getTime() - throttleWindowMs).toISOString());
  }
}

export const identifierKey = (identifier: string): string => `id:${identifier.trim().normalize("NFKC").toLowerCase()}`;
export const addressKey = (address: string): string => `addr:${limitAddress(address)}`;
export const pairKey = (identifier: string, address: string): string =>
  `${identifierKey(identifier)} ${addressKey(address)}`;
/** Guesses at the current password from inside a session. */
export const ownPasswordKey = (userId: string): string => `own:${userId}`;

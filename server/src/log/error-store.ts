// SPDX-License-Identifier: AGPL-3.0-only
// A bounded store of recent warnings and errors for the diagnostics page (SRV-67): at most 500
// distinct entries, none older than 30 days. Repeats of the same entry increase its count.
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../determinism.ts";
import type { Fields } from "./logger.ts";

export const errorStoreLimits = { maxEntries: 500, maxAgeDays: 30 } as const;

export interface ErrorEvent {
  firstAt: string;
  lastAt: string;
  level: "warn" | "error";
  code: string | null;
  route: string | null;
  requestId: string | null;
  message: string;
  count: number;
}

export class ErrorStore {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  record(level: "warn" | "error", message: string, fields: Fields): void {
    const now = this.clock.now().toISOString();
    const code = typeof fields["code"] === "string" ? fields["code"] : null;
    const route = typeof fields["route"] === "string" ? fields["route"] : null;
    const requestId = typeof fields["requestId"] === "string" ? fields["requestId"] : null;
    const msg = message.slice(0, 500);
    const existing = this.db
      .prepare(`SELECT id FROM error_events WHERE level = ? AND message = ? AND code IS ? AND route IS ? LIMIT 1`)
      .get(level, msg, code, route) as { id: number } | undefined;
    if (existing) {
      this.db
        .prepare(`UPDATE error_events SET count = count + 1, last_at = ?, request_id = ? WHERE id = ?`)
        .run(now, requestId, existing.id);
    } else {
      this.db
        .prepare(
          `INSERT INTO error_events (first_at, last_at, level, code, route, request_id, message, count)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(now, now, level, code, route, requestId, msg);
    }
    this.prune();
  }

  prune(): void {
    const cutoff = new Date(this.clock.now().getTime() - errorStoreLimits.maxAgeDays * 86_400_000).toISOString();
    this.db.prepare(`DELETE FROM error_events WHERE last_at < ?`).run(cutoff);
    this.db
      .prepare(
        `DELETE FROM error_events WHERE id NOT IN (SELECT id FROM error_events ORDER BY last_at DESC, id DESC LIMIT ?)`,
      )
      .run(errorStoreLimits.maxEntries);
  }

  recent(limit = 50): ErrorEvent[] {
    return this.db
      .prepare(
        `SELECT first_at AS firstAt, last_at AS lastAt, level, code, route, request_id AS requestId, message, count
         FROM error_events ORDER BY last_at DESC, id DESC LIMIT ?`,
      )
      .all(limit) as unknown as ErrorEvent[];
  }
}

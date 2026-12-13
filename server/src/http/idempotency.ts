// SPDX-License-Identifier: AGPL-3.0-only
// Idempotency-Key handling for non-idempotent operations (SRV-62). The server keeps key, user, route and
// request hash for 24 hours and replays the stored response; a different request under the same key gets
// 422 idempotency.mismatch.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../determinism.ts";
import { problems } from "./problem.ts";
import type { Reply, RequestContext } from "./router.ts";

export const idempotencyTtlMs = 24 * 3600 * 1000;

export class IdempotencyStore {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  /**
   * Run `fn` at most once per (user, Idempotency-Key). Without the header, `fn` simply runs.
   * Only JSON replies are stored.
   */
  async run(ctx: RequestContext, fn: () => Promise<Reply>): Promise<Reply> {
    const key = ctx.req.headers["idempotency-key"];
    if (typeof key !== "string" || key === "") return fn();
    if (key.length > 200) throw problems.validation([{ path: "Idempotency-Key", code: "too-long" }]);
    const user = ctx.principal ? (ctx.principal.kind === "user" ? ctx.principal.userId : ctx.principal.workerId) : "";
    const body = await ctx.body();
    const hash = createHash("sha256")
      .update(JSON.stringify([ctx.req.method, ctx.route, ctx.params, body ?? null]))
      .digest("hex");
    const now = this.clock.now();
    this.db.prepare(`DELETE FROM idempotency_records WHERE expires_at < ?`).run(now.toISOString());
    const existing = this.db
      .prepare(`SELECT route, request_hash, status, response FROM idempotency_records WHERE user_id = ? AND key = ?`)
      .get(user, key) as { route: string; request_hash: string; status: number; response: string } | undefined;
    if (existing) {
      if (existing.route !== ctx.route || existing.request_hash !== hash) throw problems.idempotencyMismatch();
      return {
        status: existing.status,
        json: JSON.parse(existing.response),
        headers: { "idempotency-replayed": "true" },
      };
    }
    const reply = await fn();
    if ("json" in reply) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO idempotency_records (user_id, key, route, request_hash, status, response, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          user,
          key,
          ctx.route,
          hash,
          reply.status,
          JSON.stringify(reply.json),
          now.toISOString(),
          new Date(now.getTime() + idempotencyTtlMs).toISOString(),
        );
    }
    return reply;
  }
}

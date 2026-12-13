// SPDX-License-Identifier: AGPL-3.0-only
// Idempotency-Key handling for non-idempotent operations (SRV-62). The server keeps key, user, route and
// request hash for 24 hours and replays the stored response; a different request under the same key gets
// 422 idempotency.mismatch.
//
// The key is reserved in the database before the operation runs, so two concurrent requests with one key
// never both run it: the second gets 409 idempotency.in-progress until the first finishes. If the
// operation fails, the reservation is released so the client can retry. If the process dies mid-operation,
// the reservation stays until it expires (24 hours) and the client must use a new key; that is safer than
// running the operation twice.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../determinism.ts";
import { problems } from "./problem.ts";
import type { Reply, RequestContext } from "./router.ts";

export const idempotencyTtlMs = 24 * 3600 * 1000;

/** Marks a reserved key whose operation has not finished. */
const pending = -1;

type Stored =
  | { kind: "json"; json: unknown; headers?: Record<string, string> }
  | { kind: "text"; text: string; headers?: Record<string, string> }
  | { kind: "empty"; headers?: Record<string, string> };

export class IdempotencyStore {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;

  constructor(db: DatabaseSync, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  /** Run `fn` at most once per (user, Idempotency-Key). Without the header, `fn` simply runs. */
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

    // Claim the key or find the earlier claim, in one synchronous statement: nothing else can run between
    // the check and the claim.
    this.db.prepare(`DELETE FROM idempotency_records WHERE expires_at < ?`).run(now.toISOString());
    const claimed = this.db
      .prepare(
        `INSERT INTO idempotency_records (user_id, key, route, request_hash, status, response, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, '', ?, ?) ON CONFLICT (user_id, key) DO NOTHING`,
      )
      .run(
        user,
        key,
        ctx.route,
        hash,
        pending,
        now.toISOString(),
        new Date(now.getTime() + idempotencyTtlMs).toISOString(),
      );
    if (claimed.changes === 0) {
      const existing = this.db
        .prepare(`SELECT route, request_hash, status, response FROM idempotency_records WHERE user_id = ? AND key = ?`)
        .get(user, key) as { route: string; request_hash: string; status: number; response: string };
      if (existing.route !== ctx.route || existing.request_hash !== hash) throw problems.idempotencyMismatch();
      if (existing.status === pending) throw problems.idempotencyInProgress();
      return replay(existing.status, JSON.parse(existing.response) as Stored);
    }

    const release = (): void => {
      this.db.prepare(`DELETE FROM idempotency_records WHERE user_id = ? AND key = ?`).run(user, key);
    };
    let reply: Reply;
    try {
      reply = await fn();
    } catch (e) {
      release(); // the operation did not happen, so a retry may run it
      throw e;
    }
    if ("streamed" in reply) {
      release();
      return reply;
    }
    const headers = reply.headers ? { headers: reply.headers } : {};
    const stored: Stored =
      "json" in reply
        ? { kind: "json", json: reply.json, ...headers }
        : "text" in reply
          ? { kind: "text", text: reply.text, ...headers }
          : { kind: "empty", ...headers };
    this.db
      .prepare(`UPDATE idempotency_records SET status = ?, response = ? WHERE user_id = ? AND key = ?`)
      .run(reply.status, JSON.stringify(stored), user, key);
    return reply;
  }
}

function replay(status: number, stored: Stored): Reply {
  const headers = { ...(stored.headers ?? {}), "idempotency-replayed": "true" };
  if (stored.kind === "json") return { status, json: stored.json, headers };
  if (stored.kind === "text") return { status, text: stored.text, headers };
  return { status: 204, headers };
}

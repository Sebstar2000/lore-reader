// SPDX-License-Identifier: AGPL-3.0-only
// Kept context traces (BND-42 to BND-44). The metadata (ids, stamps, citations, scores, tokens, flags,
// the budget, lint and screening events, the input hash) holds no book text and no user words, so an
// admin may see it for any turn (P2). The full model input is kept only when the owner turned tracing on
// (the `contextTracing` user preference) or the instance is a development one (`context.traceFullText`),
// and only the owner can read it. Every trace expires after `context.traceRetentionDays`; deleting a book
// or a user deletes its traces.
import type { DatabaseSync } from "node:sqlite";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import { transaction } from "../db/database.ts";
import type { Part } from "../ai/types.ts";
import type { Assembly, ContextTrace } from "./assemble.ts";

export interface TraceView {
  id: string;
  ownerUserId: string;
  turnId: string | null;
  createdAt: string;
  expiresAt: string;
  trace: ContextTrace;
  /** The model input; only for the owner, and only when it was kept. */
  input: Part[] | null;
  fullTextKept: boolean;
}

export class TraceStore {
  private readonly d: {
    db: DatabaseSync;
    clock: Clock;
    ids: Ids;
    retentionDays: () => number;
    /** A development instance keeps full text for everyone. */
    devFullText: () => boolean;
    /** The owner turned tracing on. */
    userTracing: (userId: string) => boolean;
  };

  constructor(d: TraceStore["d"]) {
    this.d = d;
  }

  /** Whether a new trace for this user keeps its full text (BND-44). */
  keepsFullText(userId: string): boolean {
    return this.d.devFullText() || this.d.userTracing(userId);
  }

  save(ownerUserId: string, a: Assembly, opts: { turnId?: string } = {}): string {
    const now = this.d.clock.now();
    const id = uuid7(this.d.ids, now);
    const expires = new Date(now.getTime() + this.d.retentionDays() * 86_400_000);
    const full = this.keepsFullText(ownerUserId) ? JSON.stringify(a.parts) : null;
    transaction(this.d.db, () => {
      this.d.db
        .prepare(
          `INSERT INTO context_traces (id, owner_user_id, turn_id, recipe, input_hash, created_at, expires_at, meta, full_text)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          ownerUserId,
          opts.turnId ?? null,
          a.trace.recipe,
          a.trace.inputHash,
          now.toISOString(),
          expires.toISOString(),
          JSON.stringify(a.trace),
          full,
        );
      const ins = this.d.db.prepare(`INSERT OR IGNORE INTO context_trace_books (trace_id, book_id) VALUES (?, ?)`);
      for (const b of a.trace.boundary.books) ins.run(id, b.bookId);
    });
    return id;
  }

  /** Attach screening events and a turn once the answer is done (M14's turn pipeline). */
  finish(id: string, update: { turnId?: string; screening?: ContextTrace["screening"] }): void {
    const r = this.d.db.prepare(`SELECT meta FROM context_traces WHERE id = ?`).get(id) as { meta: string } | undefined;
    if (!r) return;
    const t = JSON.parse(r.meta) as ContextTrace;
    if (update.screening) t.screening = update.screening;
    this.d.db
      .prepare(`UPDATE context_traces SET meta = ?, turn_id = COALESCE(?, turn_id) WHERE id = ?`)
      .run(JSON.stringify(t), update.turnId ?? null, id);
  }

  /**
   * A trace as a viewer may see it: the owner sees everything kept; an admin sees another user's trace as
   * metadata only (P2); anyone else sees nothing. Expired traces are gone.
   */
  get(id: string, viewer: { userId: string; admin: boolean }): TraceView | null {
    const r = this.d.db
      .prepare(`SELECT * FROM context_traces WHERE id = ? AND expires_at > ?`)
      .get(id, this.d.clock.now().toISOString()) as
      | {
          id: string;
          owner_user_id: string;
          turn_id: string | null;
          created_at: string;
          expires_at: string;
          meta: string;
          full_text: string | null;
        }
      | undefined;
    if (!r) return null;
    const own = r.owner_user_id === viewer.userId;
    if (!own && !viewer.admin) return null;
    return {
      id: r.id,
      ownerUserId: r.owner_user_id,
      turnId: r.turn_id,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      trace: JSON.parse(r.meta) as ContextTrace,
      input: own && r.full_text ? (JSON.parse(r.full_text) as Part[]) : null,
      fullTextKept: r.full_text !== null,
    };
  }

  purge(): number {
    return Number(
      this.d.db.prepare(`DELETE FROM context_traces WHERE expires_at <= ?`).run(this.d.clock.now().toISOString())
        .changes,
    );
  }

  /** A deleted book takes every trace that drew on it (its text may be in them). */
  bookDeleted(bookId: string): void {
    this.d.db
      .prepare(`DELETE FROM context_traces WHERE id IN (SELECT trace_id FROM context_trace_books WHERE book_id = ?)`)
      .run(bookId);
  }
}

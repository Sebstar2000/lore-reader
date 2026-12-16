// SPDX-License-Identifier: AGPL-3.0-only
// The searchable tier (ING-10, ING-11, ING-38 to ING-40, AI-11, AI-12). After a book's text is confirmed,
// its passages are built and embedded through the provider layer with the `embed` binding, which is the
// bundled in-process model unless an admin binds another. Vectors record their embedding space, and
// embeddings are cached by (space, embedded-text hash).
//
// Status lives in facet_status (facet `passages`). The vector set searches use is named by
// `active_space` and `active_version`, and changes in one transaction once a complete new set exists, so
// old vectors serve until then and a search never mixes spaces (AI-12, AI-I4).
//
// Runs are in-process, one book at a time, and idempotent: a restart resumes from the vectors already
// stored. A run starts on its own when its high estimate is at or below the auto-approve threshold of
// zero money (ING-14, ING-D4), which the bundled model always is; otherwise it waits for an admin's
// approval. The job table and leases arrive with the ingestion framework (M15).
//
// While a re-embedding into a new space runs, searches keep using the old vectors only when the old space
// is the bundled model's, because a query can always be embedded there in process. A book whose old
// vectors are in a provider's space reports "reindexing" until the new set is complete (AI-12).
//
// Search here is not a reader-facing read path: the bounded data layer (M12) wraps it and applies the
// boundary to passages (B3). Nothing reader-facing calls it before then.
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import type { Clock } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { CanonicalText } from "../library/text.ts";
import { CallCap, capSizes, isAiError } from "../ai/types.ts";
import type { EmbeddingSpace, Estimate, ProviderLayer } from "../ai/layer.ts";
import { buildPassages, type BuiltPassage } from "./passages.ts";

export type Tier = "readable" | "searchable" | "full";
export type StatusState = "pending" | "running" | "ready" | "failed" | "stale";

export interface PassageStatus {
  state: StatusState;
  reason: string | null;
  contentVersion: string | null;
  spaceId: string | null;
  /** The last block seq covered by stored vectors of the run in progress, or of the ready set. */
  readyThrough: number | null;
  staleReasons: string[];
  /** The vector set searches use, if any. */
  active: { contentVersion: string; spaceId: string } | null;
  /** The cost estimate of a run waiting for approval. */
  estimate?: Estimate;
}

export interface Capability {
  tier: Tier;
  contentVersion: string | null;
  passages: PassageStatus;
}

export interface SearchHit {
  passageId: string;
  sectionId: string;
  startSeq: number;
  endSeq: number;
  score: number;
}

export type SearchResult =
  | { status: "ok"; spaceId: string; contentVersion: string; hits: SearchHit[] }
  | { status: "reindexing" | "not-searchable"; reason: string };

/** Embedding requests carry this many passages. */
const batchSize = 16;

interface StatusRow {
  state: StatusState;
  reason: string | null;
  content_version: string | null;
  space_id: string | null;
  active_version: string | null;
  active_space: string | null;
  ready_through: number | null;
  stale_reasons: string;
  approved_by: string | null;
}

export const reasons = {
  awaitingApproval: "awaiting-approval",
  approved: "approved",
  autoTier: "auto-tier-readable",
  noModel: "embedding-model-unavailable",
} as const;

/**
 * Whether the book's run is approved: waiting to start (reason) or already started (approved_by, which
 * stays set until the swap), so a run interrupted by a restart resumes without a second approval.
 */
function isApproved(r: StatusRow | undefined): boolean {
  return r !== undefined && (r.reason === reasons.approved || r.approved_by !== null);
}

function toBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
}

function fromBlob(b: Uint8Array): Float32Array {
  const copy = b.slice();
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

export class PassageIndex {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly log: Logger;
  private readonly text: CanonicalText;
  private readonly layer: ProviderLayer;
  private readonly autoTier: Tier;
  private readonly queue: string[] = [];
  private running: Promise<void> | undefined;
  private closed = false;
  private readonly abort = new AbortController();
  /** Loaded vector sets, keyed by book, version and space. */
  private readonly cache = new Map<
    string,
    { ids: string[]; meta: Map<string, Omit<SearchHit, "score">>; vectors: Float32Array[] }
  >();

  constructor(d: {
    db: DatabaseSync;
    clock: Clock;
    log: Logger;
    text: CanonicalText;
    layer: ProviderLayer;
    autoTier: Tier;
  }) {
    this.db = d.db;
    this.clock = d.clock;
    this.log = d.log;
    this.text = d.text;
    this.layer = d.layer;
    this.autoTier = d.autoTier;
  }

  // ---- Status -------------------------------------------------------------------------------------

  private row(bookId: string): StatusRow | undefined {
    return this.db.prepare(`SELECT * FROM facet_status WHERE book_id = ? AND facet = 'passages'`).get(bookId) as
      StatusRow | undefined;
  }

  private write(
    bookId: string,
    p: Partial<{
      state: StatusState;
      reason: string | null;
      contentVersion: string | null;
      spaceId: string | null;
      readyThrough: number | null;
      staleReasons: string[];
    }>,
  ): void {
    const cur = this.row(bookId);
    const now = this.clock.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO facet_status (book_id, facet, state, reason, content_version, space_id, ready_through, stale_reasons, updated_at)
         VALUES (?, 'passages', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (book_id, facet) DO UPDATE SET state = excluded.state, reason = excluded.reason,
           content_version = excluded.content_version, space_id = excluded.space_id,
           ready_through = excluded.ready_through, stale_reasons = excluded.stale_reasons, updated_at = excluded.updated_at`,
      )
      .run(
        bookId,
        p.state ?? cur?.state ?? "pending",
        p.reason !== undefined ? p.reason : (cur?.reason ?? null),
        p.contentVersion !== undefined ? p.contentVersion : (cur?.content_version ?? null),
        p.spaceId !== undefined ? p.spaceId : (cur?.space_id ?? null),
        p.readyThrough !== undefined ? p.readyThrough : (cur?.ready_through ?? null),
        JSON.stringify(p.staleReasons ?? (cur ? (JSON.parse(cur.stale_reasons) as string[]) : [])),
        now,
      );
  }

  status(bookId: string): PassageStatus {
    const r = this.row(bookId);
    if (!r) {
      return {
        state: "pending",
        reason: null,
        contentVersion: null,
        spaceId: null,
        readyThrough: null,
        staleReasons: [],
        active: null,
      };
    }
    const s: PassageStatus = {
      state: r.state,
      reason: r.reason,
      contentVersion: r.content_version,
      spaceId: r.space_id,
      readyThrough: r.ready_through,
      staleReasons: JSON.parse(r.stale_reasons) as string[],
      active: r.active_version && r.active_space ? { contentVersion: r.active_version, spaceId: r.active_space } : null,
    };
    if (r.reason === reasons.awaitingApproval) {
      const e = this.estimateFor(bookId);
      if (e) s.estimate = e;
    }
    return s;
  }

  /** The embedding space searches use now, or null when no `embed` binding resolves. */
  currentSpace(): string | null {
    try {
      return this.layer.embedSpace().id;
    } catch {
      return null;
    }
  }

  /** The book's capability (ingestion §6.4). `full` arrives with the facets (M15 onwards). */
  capability(bookId: string): Capability {
    const book = this.db.prepare(`SELECT current_content_version AS v FROM books WHERE id = ?`).get(bookId) as
      { v: string | null } | undefined;
    const cv = book?.v ?? null;
    const passages = this.status(bookId);
    const current = this.currentSpace();
    const searchable =
      cv !== null &&
      passages.active?.contentVersion === cv &&
      passages.active.spaceId === current &&
      passages.state === "ready";
    return { tier: searchable ? "searchable" : "readable", contentVersion: cv, passages };
  }

  // ---- Planning -----------------------------------------------------------------------------------

  private passagesFor(bookId: string, version: string): BuiltPassage[] {
    const manifest = this.text.getManifest(bookId, version);
    return buildPassages(manifest, (sectionId) => this.text.getSection(bookId, sectionId, version).blocks);
  }

  /** What embedding the book's current text would cost under the current binding (AI-21). */
  estimateFor(bookId: string): Estimate | undefined {
    const book = this.db.prepare(`SELECT current_content_version AS v FROM books WHERE id = ?`).get(bookId) as
      { v: string | null } | undefined;
    if (!book?.v) return undefined;
    const ps = this.passagesFor(bookId, book.v);
    const chars = ps.reduce((n, p) => n + p.embedText.length, 0);
    // Embedding prices are per input token. Three characters a token overcounts English, on purpose.
    const calls = Math.max(1, Math.ceil(ps.length / batchSize));
    return this.layer.estimate([{ role: "embed", calls, inputTokens: Math.ceil(chars / 3 / calls), outputTokens: 0 }]);
  }

  // ---- Triggers -----------------------------------------------------------------------------------

  /** A book's text is ready or changed: build and embed its passages. */
  bookReady(bookId: string): void {
    const s = this.row(bookId);
    // An approval was for the old text's cost: new text needs a new one.
    if (s && isApproved(s)) {
      this.clearApproval(bookId);
      if (s.reason === reasons.approved) this.write(bookId, { reason: null });
    }
    if (s && s.state !== "pending") this.write(bookId, { state: "stale", staleReasons: ["content-version-changed"] });
    this.enqueue(bookId);
  }

  /**
   * The book was deleted (LIB-39): its passages and vectors go with its text, and a run in progress
   * stops at its next batch. Cached embeddings are keyed by text hash, not book, and age out with
   * `pruneCache`.
   */
  bookDeleted(bookId: string): void {
    const at = this.queue.indexOf(bookId);
    if (at !== -1) this.queue.splice(at, 1);
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM passages WHERE book_id = ?`).run(bookId);
      this.db.prepare(`DELETE FROM facet_status WHERE book_id = ? AND facet = 'passages'`).run(bookId);
    });
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${bookId}\n`)) this.cache.delete(k);
  }

  /**
   * The `embed` binding may have changed (AI-12): a book whose vectors are in another space is stale, and
   * an approval given for another space no longer stands (its cost was for another model). Idempotent,
   * so it is safe at every start and after any catalogue change.
   */
  embedBindingChanged(): void {
    const space = ((): string | null => {
      try {
        return this.layer.embedSpace().id;
      } catch {
        return null;
      }
    })();
    const rows = this.db
      .prepare(
        `SELECT * FROM facet_status WHERE facet = 'passages'
           AND ((active_space IS NOT NULL AND active_space IS NOT ?) OR (active_space IS NULL AND state != 'ready'))`,
      )
      .all(space) as unknown as (StatusRow & { book_id: string })[];
    for (const r of rows) {
      const approvalLapsed = isApproved(r) && r.space_id !== space;
      if (approvalLapsed) this.clearApproval(r.book_id);
      if (r.active_space !== null) {
        this.write(r.book_id, {
          state: "stale",
          staleReasons: ["embed-binding-changed"],
          ...(approvalLapsed ? { reason: null } : {}),
        });
      } else if (approvalLapsed) {
        this.write(r.book_id, { reason: null });
      }
      this.enqueue(r.book_id);
    }
  }

  private clearApproval(bookId: string): void {
    this.db.prepare(`UPDATE facet_status SET approved_by = NULL WHERE book_id = ? AND facet = 'passages'`).run(bookId);
  }

  /** Runs waiting for an admin's approval, with their estimates (ING-14). */
  waiting(): { bookId: string; state: StatusState; estimate: Estimate | null }[] {
    const rows = this.db
      .prepare(`SELECT book_id, state FROM facet_status WHERE facet = 'passages' AND reason = ? ORDER BY book_id`)
      .all(reasons.awaitingApproval) as { book_id: string; state: StatusState }[];
    return rows.map((r) => ({ bookId: r.book_id, state: r.state, estimate: this.estimateFor(r.book_id) ?? null }));
  }

  /** An admin approves the waiting runs (ING-14); the runs are charged to them. Returns the books approved. */
  approve(bookIds: string[] | undefined, approvedBy: string): string[] {
    const rows = this.db
      .prepare(`SELECT book_id FROM facet_status WHERE facet = 'passages' AND reason = ?`)
      .all(reasons.awaitingApproval) as { book_id: string }[];
    const ids = rows.map((r) => r.book_id).filter((id) => !bookIds || bookIds.includes(id));
    for (const id of ids) {
      this.write(id, { reason: reasons.approved });
      this.db
        .prepare(`UPDATE facet_status SET approved_by = ? WHERE book_id = ? AND facet = 'passages'`)
        .run(approvedBy, id);
      this.enqueue(id);
    }
    return ids;
  }

  /**
   * At start: queue every book whose passages are not ready for its current text, then check spaces in
   * case the bundled model or the catalogue changed while the server was down.
   */
  resume(): void {
    const rows = this.db
      .prepare(
        `SELECT b.id FROM books b LEFT JOIN facet_status f ON f.book_id = b.id AND f.facet = 'passages'
         WHERE b.status = 'ready' AND b.current_content_version IS NOT NULL
           AND (f.state IS NULL OR f.state != 'ready' OR f.active_version IS NOT b.current_content_version)
         ORDER BY b.id`,
      )
      .all() as { id: string }[];
    for (const r of rows) this.enqueue(r.id);
    this.embedBindingChanged();
  }

  enqueue(bookId: string): void {
    if (this.closed) return;
    if (!this.queue.includes(bookId)) this.queue.push(bookId);
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
    });
  }

  /** Resolves when the queue is empty (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.length = 0;
    this.abort.abort();
    await this.idle();
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0 && !this.closed) {
      const bookId = this.queue.shift()!;
      try {
        await this.index(bookId);
      } catch (e) {
        if (this.closed) return;
        const code = isAiError(e) ? e.code : "error";
        this.log.warn("passage indexing failed", { bookId, code, error: (e as Error).message });
        this.write(bookId, { state: "failed", reason: code });
      }
    }
  }

  // ---- The run ------------------------------------------------------------------------------------

  private async index(bookId: string): Promise<void> {
    const book = this.db
      .prepare(`SELECT current_content_version AS v, owner_user_id AS owner, status FROM books WHERE id = ?`)
      .get(bookId) as { v: string | null; owner: string | null; status: string } | undefined;
    if (!book?.v || book.status !== "ready") return;
    const version = book.v;
    if (this.autoTier === "readable" && !isApproved(this.row(bookId))) {
      this.write(bookId, { state: "pending", reason: reasons.autoTier, contentVersion: version });
      return;
    }
    const available = this.layer.available("embed");
    if (!available.ok) {
      this.write(bookId, { state: "pending", reason: reasons.noModel, contentVersion: version });
      this.log.info("passages wait for an embedding model", { bookId, reason: available.reason });
      return;
    }
    const space = this.layer.embedSpace();
    const cur = this.row(bookId);
    if (cur?.state === "ready" && cur.active_version === version && cur.active_space === space.id) return;

    // Cost check (ING-14): free runs start on their own; others wait for approval.
    const estimate = this.estimateFor(bookId);
    const free = estimate !== undefined && estimate.unknownPrices.length === 0 && estimate.high <= 0;
    if (!free && !isApproved(cur)) {
      this.write(bookId, {
        state: cur?.state === "ready" ? "stale" : "pending",
        reason: reasons.awaitingApproval,
        contentVersion: version,
        spaceId: space.id,
      });
      return;
    }

    // An approved run is charged to the admin who approved it; a free one to the book's owner.
    const payer = cur?.approved_by ?? book.owner;
    const passages = this.passagesFor(bookId, version);
    this.ensureSpace(space);
    this.storePassages(bookId, version, passages);
    this.write(bookId, {
      state: "running",
      reason: null,
      contentVersion: version,
      spaceId: space.id,
      readyThrough: null,
    });

    const have = new Set(
      (
        this.db
          .prepare(`SELECT passage_id FROM passage_vectors WHERE book_id = ? AND content_version = ? AND space_id = ?`)
          .all(bookId, version, space.id) as { passage_id: string }[]
      ).map((r) => r.passage_id),
    );
    const cached = this.db.prepare(`SELECT vector FROM embedding_cache WHERE space_id = ? AND text_hash = ?`);
    const insertVector = this.db.prepare(
      `INSERT OR REPLACE INTO passage_vectors (book_id, content_version, space_id, passage_id, vector) VALUES (?, ?, ?, ?, ?)`,
    );
    const insertCache = this.db.prepare(
      `INSERT OR IGNORE INTO embedding_cache (space_id, text_hash, vector) VALUES (?, ?, ?)`,
    );

    // Cached embeddings first, then the rest in batches, in reading order so readyThrough grows.
    const todo: BuiltPassage[] = [];
    transaction(this.db, () => {
      for (const p of passages) {
        if (have.has(p.id)) continue;
        const hit = cached.get(space.id, p.textHash) as { vector: Uint8Array } | undefined;
        if (hit) insertVector.run(bookId, version, space.id, p.id, hit.vector);
        else todo.push(p);
      }
    });
    const firstMissing = (): number | null => {
      const missing = todo[0];
      return missing ? missing.startSeq - 1 : (passages[passages.length - 1]?.endSeq ?? null);
    };
    this.write(bookId, { readyThrough: firstMissing() });
    // The run's hard call cap (AI-20), sized from its planned calls.
    const cap = new CallCap("job", capSizes.job(Math.ceil(todo.length / batchSize)));
    const stillCurrent = this.db.prepare(
      `SELECT 1 FROM books WHERE id = ? AND status = 'ready' AND current_content_version = ?`,
    );
    while (todo.length > 0) {
      if (this.closed) return;
      // The book was deleted or its text changed while this run waited: that event queued what comes next.
      if (!stillCurrent.get(bookId, version)) return;
      const batch = todo.slice(0, batchSize);
      const r = await this.layer.embed(
        {
          purpose: "passages",
          bookId,
          ...(payer ? { payerUserId: payer } : {}),
          caps: [cap],
          signal: this.abort.signal,
        },
        { texts: batch.map((p) => p.embedText), inputType: "document", spaceId: space.id },
      );
      if (!stillCurrent.get(bookId, version)) return;
      transaction(this.db, () => {
        batch.forEach((p, i) => {
          const blob = toBlob(r.vectors[i]!);
          insertVector.run(bookId, version, space.id, p.id, blob);
          insertCache.run(space.id, p.textHash, blob);
        });
      });
      todo.splice(0, batch.length);
      this.write(bookId, { readyThrough: firstMissing() });
    }

    // Swap atomically to the complete set, then drop what no search can use any more.
    if (!stillCurrent.get(bookId, version)) return;
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE facet_status SET state = 'ready', reason = NULL, active_version = ?, active_space = ?, stale_reasons = '[]',
             ready_through = ?, approved_by = NULL, updated_at = ? WHERE book_id = ? AND facet = 'passages'`,
        )
        .run(version, space.id, passages[passages.length - 1]?.endSeq ?? null, this.clock.now().toISOString(), bookId);
      this.db
        .prepare(`DELETE FROM passage_vectors WHERE book_id = ? AND NOT (content_version = ? AND space_id = ?)`)
        .run(bookId, version, space.id);
      this.db.prepare(`DELETE FROM passages WHERE book_id = ? AND content_version != ?`).run(bookId, version);
    });
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${bookId}\n`)) this.cache.delete(k);
    this.log.info("book is searchable", { bookId, passages: passages.length, space: space.id });
  }

  /** Drop cached embeddings that no stored vector uses any more (run with the hourly housekeeping). */
  pruneCache(): number {
    const r = this.db
      .prepare(
        `DELETE FROM embedding_cache WHERE NOT EXISTS (
           SELECT 1 FROM passages p JOIN passage_vectors v
             ON v.book_id = p.book_id AND v.content_version = p.content_version AND v.passage_id = p.id
           WHERE p.text_hash = embedding_cache.text_hash AND v.space_id = embedding_cache.space_id)`,
      )
      .run();
    return Number(r.changes);
  }

  private ensureSpace(s: EmbeddingSpace): void {
    this.db
      .prepare(
        `INSERT INTO embedding_spaces (id, adapter, model, revision, dimensions, normalisation) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(s.id, s.adapter, s.model, s.revision, s.dimensions, s.normalisation);
  }

  private storePassages(bookId: string, version: string, ps: BuiltPassage[]): void {
    transaction(this.db, () => {
      const ins = this.db.prepare(
        `INSERT INTO passages (book_id, content_version, id, section_id, start_seq, end_seq, start_block_id, end_block_id, text_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET text_hash = excluded.text_hash`,
      );
      for (const p of ps)
        ins.run(bookId, version, p.id, p.sectionId, p.startSeq, p.endSeq, p.startBlockId, p.endBlockId, p.textHash);
    });
  }

  // ---- Search (unbounded: reader-facing code reaches it only through the bounded data layer) ------

  /**
   * The passages nearest a query, by cosine similarity, from the book's active vector set. The query is
   * embedded in that set's space (AI-I4). Returns "reindexing" rather than mixing spaces or serving an
   * old content version. `within` filters candidates before the top `limit` are taken, so a bounded
   * search returns its best in-bounds passages, not the in-bounds remainder of the best overall (BND-12).
   * Reader-facing modules may not call this (BND-20, boundary/static.test.ts).
   */
  async searchUnbounded(
    bookId: string,
    query: string,
    opts: { limit?: number; payerUserId?: string; within?: (h: Omit<SearchHit, "score">) => boolean } = {},
  ): Promise<SearchResult> {
    const book = this.db.prepare(`SELECT current_content_version AS v FROM books WHERE id = ?`).get(bookId) as
      { v: string | null } | undefined;
    const s = this.status(bookId);
    if (!book?.v) return { status: "not-searchable", reason: "the book has no text" };
    if (!s.active)
      return { status: s.state === "ready" ? "not-searchable" : "reindexing", reason: s.reason ?? s.state };
    if (s.active.contentVersion !== book.v) return { status: "reindexing", reason: "the book's text changed" };
    const set = this.load(bookId, s.active.contentVersion, s.active.spaceId);
    let q: Float32Array;
    try {
      const r = await this.layer.embed(
        { purpose: "search", bookId, ...(opts.payerUserId ? { payerUserId: opts.payerUserId } : {}) },
        { texts: [query], inputType: "query", spaceId: s.active.spaceId },
      );
      if (r.spaceId !== s.active.spaceId) return { status: "reindexing", reason: "the embedding space changed" };
      q = r.vectors[0]!;
    } catch (e) {
      if (isAiError(e, "NotConfigured")) return { status: "reindexing", reason: e.message };
      throw e;
    }
    const scored = set.vectors.map((v, i) => {
      let dot = 0;
      for (let k = 0; k < v.length; k++) dot += v[k]! * q[k]!;
      return { i, dot };
    });
    const allowed = opts.within ? scored.filter(({ i }) => opts.within!(set.meta.get(set.ids[i]!)!)) : scored;
    allowed.sort((a, b) => b.dot - a.dot || a.i - b.i);
    const hits = allowed
      .slice(0, opts.limit ?? 10)
      .map(({ i, dot }) => ({ ...set.meta.get(set.ids[i]!)!, score: dot }));
    return { status: "ok", spaceId: s.active.spaceId, contentVersion: s.active.contentVersion, hits };
  }

  private load(
    bookId: string,
    version: string,
    spaceId: string,
  ): { ids: string[]; meta: Map<string, Omit<SearchHit, "score">>; vectors: Float32Array[] } {
    const key = `${bookId}\n${version}\n${spaceId}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const rows = this.db
      .prepare(
        `SELECT p.id, p.section_id, p.start_seq, p.end_seq, v.vector FROM passage_vectors v
         JOIN passages p ON p.book_id = v.book_id AND p.content_version = v.content_version AND p.id = v.passage_id
         WHERE v.book_id = ? AND v.content_version = ? AND v.space_id = ? ORDER BY p.start_seq`,
      )
      .all(bookId, version, spaceId) as {
      id: string;
      section_id: string;
      start_seq: number;
      end_seq: number;
      vector: Uint8Array;
    }[];
    const set = {
      ids: rows.map((r) => r.id),
      meta: new Map(
        rows.map((r) => [r.id, { passageId: r.id, sectionId: r.section_id, startSeq: r.start_seq, endSeq: r.end_seq }]),
      ),
      vectors: rows.map((r) => fromBlob(r.vector)),
    };
    if (this.cache.size >= 16) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, set);
    return set;
  }
}

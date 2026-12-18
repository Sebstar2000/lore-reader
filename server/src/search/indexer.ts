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
// Runs are jobs of kind `passages` on the ingestion framework's protocol (ING-1, M15): one step per batch
// of passages not yet embedded, leased and resumed like every other job, so a restart continues from the
// vectors already stored. A run starts on its own when its high estimate is at or below the auto-approve
// threshold of zero money (ING-14, ING-D4), which the bundled model always is; otherwise it waits for an
// admin's approval.
//
// While a re-embedding into a new space runs, searches keep using the old vectors only when the old space
// is the bundled model's, because a query can always be embedded there in process. A book whose old
// vectors are in a provider's space reports "reindexing" until the new set is complete (AI-12).
//
// Search here is not a reader-facing read path: the bounded data layer (M12) wraps it and applies the
// boundary to passages (B3). Nothing reader-facing calls it before then.
import { transaction } from "../db/database.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { CanonicalText } from "../library/text.ts";
import { isAiError, queryKey, turnFields, type TurnScope } from "../ai/types.ts";
import type { EmbeddingSpace, Estimate, ProviderLayer } from "../ai/layer.ts";
import { estimateRun } from "../ingestion/estimate.ts";
import {
  hashOf,
  isJobError,
  JobError,
  type Accepted,
  type JobProtocol,
  type JobView,
  type KindHandler,
  type Plan,
  type StepInput,
  type StepPlan,
} from "../ingestion/jobs.ts";
import type { ExecContext, ExecResult, Executor } from "../ingestion/runner.ts";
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

/** The job kind. */
const KIND = "passages";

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

function fromBlob(b: Uint8Array): Float32Array {
  const copy = b.slice();
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

export class PassageIndex implements KindHandler {
  readonly kind = KIND;
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly log: Logger;
  private readonly text: CanonicalText;
  private readonly layer: ProviderLayer;
  private readonly autoTier: Tier;
  private readonly jobs: JobProtocol;
  private readonly runnerIdle: () => Promise<void>;
  private closed = false;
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
    jobs: JobProtocol;
    /** Resolves when the job runner is idle. */
    idle: () => Promise<void>;
  }) {
    this.db = d.db;
    this.clock = d.clock;
    this.log = d.log;
    this.text = d.text;
    this.layer = d.layer;
    this.autoTier = d.autoTier;
    this.jobs = d.jobs;
    this.runnerIdle = d.idle;
    d.jobs.register(this);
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
    // A run planned or approved for the old text is for the old text's cost: new text needs a new one.
    this.jobs.cancelBook(bookId, "the book's text changed", KIND);
    if (s && s.state !== "pending") this.write(bookId, { state: "stale", staleReasons: ["content-version-changed"] });
    if (s?.reason === reasons.awaitingApproval) this.write(bookId, { reason: null });
    this.schedule(bookId);
  }

  /**
   * The book was deleted (LIB-39): its passages and vectors go with its text, and a run in progress
   * stops at its next step. Cached embeddings are keyed by text hash, not book, and age out with
   * `pruneCache`.
   */
  bookDeleted(bookId: string): void {
    this.jobs.cancelBook(bookId, "book deleted", KIND);
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM passages WHERE book_id = ?`).run(bookId);
      this.db.prepare(`DELETE FROM facet_status WHERE book_id = ? AND facet = 'passages'`).run(bookId);
    });
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${bookId}\n`)) this.cache.delete(k);
  }

  /**
   * The `embed` binding may have changed (AI-12): a book whose vectors are in another space is stale, and
   * a run planned or approved for another space no longer stands (its cost was for another model).
   * Idempotent, so it is safe at every start and after any catalogue change.
   */
  embedBindingChanged(): void {
    const space = this.currentSpace();
    const rows = this.db
      .prepare(
        `SELECT * FROM facet_status WHERE facet = 'passages'
           AND ((active_space IS NOT NULL AND active_space IS NOT ?) OR (active_space IS NULL AND state != 'ready'))`,
      )
      .all(space) as unknown as (StatusRow & { book_id: string })[];
    for (const r of rows) {
      const open = this.jobs.open(r.book_id, KIND);
      const lapsed = open !== undefined && open.options["spaceId"] !== space;
      if (lapsed) this.jobs.cancel(open.id, "the embedding binding changed");
      if (r.active_space !== null) {
        this.write(r.book_id, {
          state: "stale",
          staleReasons: ["embed-binding-changed"],
          ...(lapsed ? { reason: null } : {}),
        });
      } else if (lapsed) {
        this.write(r.book_id, { reason: null });
      }
      this.schedule(r.book_id);
    }
  }

  /** Runs waiting for an admin's approval, with their estimates (ING-14). */
  waiting(): { bookId: string; state: StatusState; estimate: Estimate | null }[] {
    return this.jobs
      .list({ state: "estimated", kind: KIND })
      .map((j) => ({
        bookId: j.bookId,
        state: this.status(j.bookId).state,
        estimate: this.estimateFor(j.bookId) ?? null,
      }))
      .sort((a, b) => a.bookId.localeCompare(b.bookId));
  }

  /** An admin approves the waiting runs (ING-14); the runs are charged to them. Returns the books approved. */
  approve(bookIds: string[] | undefined, approvedBy: string): string[] {
    const out: string[] = [];
    for (const j of this.jobs.list({ state: "estimated", kind: KIND })) {
      if (bookIds && !bookIds.includes(j.bookId)) continue;
      try {
        this.jobs.approve(j.id, approvedBy);
        out.push(j.bookId);
      } catch (e) {
        if (!isJobError(e)) throw e;
        this.log.warn("passage run not approved", { bookId: j.bookId, code: e.code });
      }
    }
    return out.sort();
  }

  /**
   * At start: plan every book whose passages are not ready for its current text, then check spaces in
   * case the bundled model or the catalogue changed while the server was down. Jobs already planned,
   * approved or interrupted stay in the job table and resume where they stopped (RL4).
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
    for (const r of rows) this.schedule(r.id);
    this.embedBindingChanged();
  }

  /** Kept for callers that queue a book directly. */
  enqueue(bookId: string): void {
    this.schedule(bookId);
  }

  /** Resolves when no job is running (tests, shutdown). */
  async idle(): Promise<void> {
    await this.runnerIdle();
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /**
   * Plans the book's passage job if it needs one: the tier cap and a missing model leave it pending with
   * the reason; a free plan starts on its own (ING-14), a paid one waits for approval.
   */
  private schedule(bookId: string): void {
    if (this.closed) return;
    try {
      this.scheduleNow(bookId);
    } catch (e) {
      const code = isAiError(e) ? e.code : isJobError(e) ? e.code : "error";
      this.log.warn("passage planning failed", { bookId, code, error: (e as Error).message });
      this.write(bookId, { state: "failed", reason: code });
    }
  }

  private scheduleNow(bookId: string): void {
    const book = this.db.prepare(`SELECT current_content_version AS v, status FROM books WHERE id = ?`).get(bookId) as
      { v: string | null; status: string } | undefined;
    if (!book?.v || book.status !== "ready") return;
    const version = book.v;
    const open = this.jobs.open(bookId, KIND);
    const space = this.currentSpace();
    if (open && open.contentVersion === version && open.options["spaceId"] === space) return;
    if (open) this.jobs.cancel(open.id, "superseded");
    if (this.autoTier === "readable") {
      this.write(bookId, {
        state: this.row(bookId)?.state === "ready" ? "stale" : "pending",
        reason: reasons.autoTier,
        contentVersion: version,
      });
      return;
    }
    const available = this.layer.available("embed");
    if (!available.ok || space === null) {
      this.write(bookId, { state: "pending", reason: reasons.noModel, contentVersion: version });
      this.log.info("passages wait for an embedding model", {
        bookId,
        reason: available.ok ? "no space" : available.reason,
      });
      return;
    }
    const cur = this.row(bookId);
    if (cur?.state === "ready" && cur.active_version === version && cur.active_space === space) return;
    const job = this.jobs.plan({ kind: KIND, bookId, contentVersion: version, options: { spaceId: space } });
    if (job.state === "estimated") {
      this.write(bookId, {
        state: cur?.state === "ready" || cur?.state === "stale" ? "stale" : "pending",
        reason: reasons.awaitingApproval,
        contentVersion: version,
        spaceId: space,
      });
    }
  }

  // ---- The `passages` job kind (ING-1): one step per batch of passages not yet embedded ------------

  plan(req: { bookId: string; contentVersion: string; options: Record<string, unknown> }): Plan {
    const spaceId = String(req.options["spaceId"]);
    const passages = this.passagesFor(req.bookId, req.contentVersion);
    const have = new Set(
      (
        this.db
          .prepare(`SELECT passage_id FROM passage_vectors WHERE book_id = ? AND content_version = ? AND space_id = ?`)
          .all(req.bookId, req.contentVersion, spaceId) as { passage_id: string }[]
      ).map((r) => r.passage_id),
    );
    const cached = this.db.prepare(`SELECT 1 FROM embedding_cache WHERE space_id = ? AND text_hash = ?`);
    const todo = passages.filter((p) => !have.has(p.id) && !cached.get(spaceId, p.textHash)).map((p) => p.id);
    req.options["todo"] = todo;
    const steps: StepPlan[] = [];
    for (let i = 0; i * batchSize < todo.length; i++) steps.push({ key: `batch:${i}`, deps: [], model: true });
    const byId = new Map(passages.map((p) => [p.id, p]));
    const chars = todo.reduce((n, id) => n + byId.get(id)!.embedText.length, 0);
    let maxBatchChars = 0;
    for (let i = 0; i < todo.length; i += batchSize)
      maxBatchChars = Math.max(
        maxBatchChars,
        todo.slice(i, i + batchSize).reduce((n, id) => n + byId.get(id)!.embedText.length, 0),
      );
    // Embedding prices are per input token. Three characters a token overcounts English, on purpose.
    const words = Math.ceil(chars / 6);
    const estimate = estimateRun(
      this.layer,
      [
        {
          pass: "embed",
          role: "embed",
          steps: steps.length,
          words,
          model: {
            callsPer100k: 0,
            inputTokensPer100k: Math.ceil((chars / 3) * (100_000 / Math.max(1, words))),
            outputTokensPer100k: 0,
            perCall: { inputTokens: 0, outputTokens: 0 },
          },
          maxCall: { inputTokens: Math.ceil(maxBatchChars / 3), outputTokens: 0 },
        },
      ],
      { steps: steps.length, modelSteps: steps.length, cachedSteps: 0 },
    );
    return { steps, estimate, roles: ["embed"] };
  }

  /** At approval: passages are stored, cached embeddings filled in, and the status shows the run. */
  started(job: JobView): string | null {
    const spaceId = String(job.options["spaceId"]);
    const space = this.layer.embedSpace();
    if (space.id !== spaceId) throw new JobError("no_binding", "the embedding binding changed");
    const passages = this.passagesFor(job.bookId, job.contentVersion);
    this.ensureSpace(space);
    this.storePassages(job.bookId, job.contentVersion, passages);
    const hit = this.db.prepare(`SELECT vector FROM embedding_cache WHERE space_id = ? AND text_hash = ?`);
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO passage_vectors (book_id, content_version, space_id, passage_id, vector) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const p of passages) {
      const h = hit.get(spaceId, p.textHash) as { vector: Uint8Array } | undefined;
      if (h) ins.run(job.bookId, job.contentVersion, spaceId, p.id, h.vector);
    }
    this.write(job.bookId, {
      state: "running",
      reason: null,
      contentVersion: job.contentVersion,
      spaceId,
      readyThrough: this.firstMissing(job.bookId, job.contentVersion, spaceId, passages),
    });
    if (job.approvedBy)
      this.db
        .prepare(`UPDATE facet_status SET approved_by = ? WHERE book_id = ? AND facet = 'passages'`)
        .run(job.approvedBy, job.bookId);
    return null;
  }

  private firstMissing(bookId: string, version: string, spaceId: string, passages: BuiltPassage[]): number | null {
    const have = new Set(
      (
        this.db
          .prepare(`SELECT passage_id FROM passage_vectors WHERE book_id = ? AND content_version = ? AND space_id = ?`)
          .all(bookId, version, spaceId) as { passage_id: string }[]
      ).map((r) => r.passage_id),
    );
    const missing = passages.find((p) => !have.has(p.id));
    return missing ? missing.startSeq - 1 : (passages[passages.length - 1]?.endSeq ?? null);
  }

  private batchOf(job: JobView, key: string): BuiltPassage[] {
    const i = Number(key.slice("batch:".length));
    const ids = (job.options["todo"] as string[]).slice(i * batchSize, (i + 1) * batchSize);
    const byId = new Map(this.passagesFor(job.bookId, job.contentVersion).map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)!);
  }

  input(job: JobView, key: string): StepInput {
    const batch = this.batchOf(job, key);
    const bundle = { spaceId: job.options["spaceId"], texts: batch.map((p) => p.embedText) };
    // Vectors are cached by text hash in embedding_cache, not as step results.
    return { hash: hashOf(bundle), bundle, cache: false };
  }

  accept(job: JobView, key: string, bundle: unknown, raw: unknown): Accepted {
    const b = bundle as { texts: string[] };
    const r = raw as { spaceId?: string; vectors?: string[] };
    if (r.spaceId !== job.options["spaceId"])
      return { status: "invalid", message: "vectors from another embedding space" };
    if (!Array.isArray(r.vectors) || r.vectors.length !== b.texts.length)
      return { status: "invalid", message: "wrong number of vectors" };
    return { status: "accepted", stored: r };
  }

  apply(job: JobView, key: string, stored: unknown): void {
    const r = stored as { spaceId: string; vectors: string[] };
    const batch = this.batchOf(job, key);
    const insertVector = this.db.prepare(
      `INSERT OR REPLACE INTO passage_vectors (book_id, content_version, space_id, passage_id, vector) VALUES (?, ?, ?, ?, ?)`,
    );
    const insertCache = this.db.prepare(
      `INSERT OR IGNORE INTO embedding_cache (space_id, text_hash, vector) VALUES (?, ?, ?)`,
    );
    batch.forEach((p, i) => {
      const blob = new Uint8Array(Buffer.from(r.vectors[i]!, "base64"));
      insertVector.run(job.bookId, job.contentVersion, r.spaceId, p.id, blob);
      insertCache.run(r.spaceId, p.textHash, blob);
    });
    this.write(job.bookId, {
      readyThrough: this.firstMissing(
        job.bookId,
        job.contentVersion,
        r.spaceId,
        this.passagesFor(job.bookId, job.contentVersion),
      ),
    });
  }

  /** Swap atomically to the complete set, then drop what no search can use any more (AI-12). */
  complete(job: JobView): void {
    const version = job.contentVersion;
    const spaceId = String(job.options["spaceId"]);
    const passages = this.passagesFor(job.bookId, version);
    if (this.firstMissing(job.bookId, version, spaceId, passages) !== (passages[passages.length - 1]?.endSeq ?? null))
      throw new JobError("incomplete_steps", "some passages have no vector");
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE facet_status SET state = 'ready', reason = NULL, content_version = ?, space_id = ?, active_version = ?, active_space = ?,
             stale_reasons = '[]', ready_through = ?, approved_by = NULL, updated_at = ? WHERE book_id = ? AND facet = 'passages'`,
        )
        .run(
          version,
          spaceId,
          version,
          spaceId,
          passages[passages.length - 1]?.endSeq ?? null,
          this.clock.now().toISOString(),
          job.bookId,
        );
      this.db
        .prepare(`DELETE FROM passage_vectors WHERE book_id = ? AND NOT (content_version = ? AND space_id = ?)`)
        .run(job.bookId, version, spaceId);
      this.db.prepare(`DELETE FROM passages WHERE book_id = ? AND content_version != ?`).run(job.bookId, version);
    });
    for (const k of [...this.cache.keys()]) if (k.startsWith(`${job.bookId}\n`)) this.cache.delete(k);
    this.log.info("book is searchable", { bookId: job.bookId, passages: passages.length, space: spaceId });
  }

  ended(job: JobView, state: "failed" | "cancelled"): void {
    if (state === "failed") {
      this.log.warn("passage indexing failed", { bookId: job.bookId, code: job.error?.code });
      this.write(job.bookId, { state: "failed", reason: job.error?.code ?? "error" });
    }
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
    opts: {
      limit?: number;
      payerUserId?: string;
      within?: (h: Omit<SearchHit, "score">) => boolean;
      /** A conversation turn's accounting and query-vector reuse (AI-19, AI-20). */
      turn?: TurnScope;
    } = {},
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
    const key = queryKey(s.active.spaceId, query);
    try {
      const reused = opts.turn?.queryVectors.get(key);
      if (reused) q = reused;
      else {
        const r = await this.layer.embed(
          {
            purpose: "search",
            bookId,
            ...(opts.payerUserId ? { payerUserId: opts.payerUserId } : {}),
            ...turnFields(opts.turn),
          },
          { texts: [query], inputType: "query", spaceId: s.active.spaceId },
        );
        if (r.spaceId !== s.active.spaceId) return { status: "reindexing", reason: "the embedding space changed" };
        q = r.vectors[0]!;
        opts.turn?.queryVectors.set(key, q);
      }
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

/** The runner side of the `passages` kind: one embedding call per batch, vectors as base64 float32. */
export const passagesExecutor: Executor = {
  kind: KIND,
  async run(bundle: unknown, ctx: ExecContext): Promise<ExecResult> {
    const b = bundle as { spaceId: string; texts: string[] };
    const r = await ctx.layer.embed(ctx.call, { texts: b.texts, inputType: "document", spaceId: b.spaceId });
    return {
      raw: {
        spaceId: r.spaceId,
        vectors: r.vectors.map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64")),
      },
      calls: 1,
      tokensIn: r.usage.inputTokens,
      tokensOut: 0,
    };
  },
};

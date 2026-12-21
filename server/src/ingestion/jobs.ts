// SPDX-License-Identifier: AGPL-3.0-only
// The job and lease protocol (ingestion §6.1, ING-1 to ING-7, ING-9, ING-12 to ING-14, RL4). Every heavy
// background task is a job: a list of steps, planned with a cost estimate, approved (automatically when
// the high estimate is at or below the auto-approve threshold, ING-14), then leased by a runner. The
// in-process runner and a future worker (ING-8) use exactly these operations (ING-7, ING-D1), so there is
// one behaviour to test.
//
// What a job does is its kind's business: a `KindHandler` plans the steps, assembles each step's input
// bundle, validates and stores a step's result, and finishes the job. The protocol owns the rest:
// - at most one open job per (book, kind, facet), by a database constraint (ING-2);
// - leases that expire unless renewed, each with a fencing generation and a secret token; results from a
//   lease that is not current are refused (ING-4);
// - the step result cache: a step whose inputs hash is cached is applied from the cache with no provider
//   call, on resume and on later runs (ING-3, ING-I6);
// - cooperative cancel: the next heartbeat, input or upload answers `cancelled` (ING-5);
// - attempts: a step failing a configured number of times fails the job with a coded reason (ING-6).
//
// Only the server writes (ING-I3): runners submit raw results, which the handler validates first.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import type { Clock, Ids } from "../determinism.ts";
import { uuid7 } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { PinnedTarget, Role } from "../ai/types.ts";
import type { JobEstimate } from "./estimate.ts";

export type JobState = "estimated" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
export const openStates: readonly JobState[] = ["estimated", "queued", "running"];

export type JobErrorCode =
  | "no_binding"
  | "tier_capped"
  | "budget_exceeded"
  | "forbidden"
  | "lease_lost"
  | "cancelled"
  | "stale_inputs"
  | "validation_failed"
  | "incomplete_steps"
  | "not_found"
  | "not_estimated"
  | "plan_changed";

/** A refusal from the protocol, with one of the codes in ingestion §6.1. */
export class JobError extends Error {
  readonly code: JobErrorCode;
  constructor(code: JobErrorCode, message: string) {
    super(message);
    this.name = "JobError";
    this.code = code;
  }
}

export function isJobError(e: unknown, code?: JobErrorCode): e is JobError {
  return e instanceof JobError && (code === undefined || e.code === code);
}

export interface StepPlan {
  key: string;
  /** Steps that must be done first. */
  deps: string[];
  /** Calls a model (counted in estimates and needs a binding). */
  model: boolean;
  /** Names the text before the step's horizon plus facet, pass, prompt and model; see the migration. */
  prefixKey?: string;
}

export interface Plan {
  steps: StepPlan[];
  estimate: JobEstimate;
  /** Roles whose bindings approval pins (ING-12). */
  roles: Role[];
}

export interface JobView {
  id: string;
  kind: string;
  bookId: string;
  facet: string;
  contentVersion: string;
  state: JobState;
  options: Record<string, unknown>;
  estimate: JobEstimate | null;
  /** Calls sent, tokens and cost; `refused` counts calls refused before sending (caps, budget). */
  actual: StepCost & { micros: number; refused?: number };
  pinnedBindings: Record<string, PinnedTarget | null>;
  approvedBy: string | null;
  approvedAt: string | null;
  autoApproved: boolean;
  ceilingMicros: number | null;
  attempts: number;
  generation: number;
  runId: string | null;
  error: { code: string; message: string; retryable: boolean } | null;
  progress: { done: number; total: number; cached: number };
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface StepCost {
  calls: number;
  tokensIn: number;
  tokensOut: number;
  micros: number;
}

/** What a handler answers for a step's input: a bundle for the runner, or a result it computed itself. */
export type StepInput =
  | { hash: string; bundle: unknown; cache?: boolean }
  /** A deterministic step the server runs itself (term index, quotation detection): no runner call. */
  | { hash: string; compute: () => unknown; cache?: boolean };

export type Accepted =
  | { status: "accepted"; stored: unknown; summary?: Record<string, unknown> }
  /** Hindsight lint found terms (ING-34): the runner regenerates once with them named. */
  | { status: "regenerate"; hint: string[] }
  | { status: "invalid"; message: string };

export interface KindHandler {
  readonly kind: string;
  plan(req: { bookId: string; facet: string; contentVersion: string; options: Record<string, unknown> }): Plan;
  /** At approval: create what the run writes into (an extraction run). Returns its id, if any. */
  started?(job: JobView): string | null;
  /** Whether the job may be leased now (facet dependencies, ING-21). */
  ready?(job: JobView): boolean;
  input(job: JobView, key: string): StepInput;
  accept(job: JobView, key: string, bundle: unknown, raw: unknown, final: boolean): Accepted;
  /** Materialise a stored (validated) result. Idempotent (ING-41). */
  apply(job: JobView, key: string, stored: unknown): void;
  complete(job: JobView): void;
  /** The job failed or was cancelled. */
  ended?(job: JobView, state: "failed" | "cancelled"): void;
}

export interface LeaseCapabilities {
  /** Job kinds the runner takes; all when absent (ING-9). */
  kinds?: string[];
  /** Model ids it can serve; any when absent. A job is leased only if its pinned models are here. */
  models?: string[];
  /** Library books only, never private ones (ING-9). */
  libraryOnly?: boolean;
}

export interface Lease {
  jobId: string;
  kind: string;
  bookId: string;
  token: string;
  generation: number;
  expiresAt: string;
  steps: string[];
  /** The spending cap the runner's provider layer enforces (ING-13), and what is spent already. */
  spendingCapMicros: number;
  spentMicros: number;
  /** Calls the job has sent already (its call cap carries across leases, AI-20). */
  callsMade: number;
  payerUserId: string | null;
  /** The targets approval pinned per role; the runner's calls may use only these (ING-12). */
  pinned: Record<string, PinnedTarget | null>;
}

/** A job's usage from the provider's call records: sent calls, refused ones apart (ING-15). */
export interface JobUsage {
  calls: number;
  refused: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface ProtocolOptions {
  leaseSeconds: number;
  maxStepAttempts: number;
  /** Highest estimate, in the instance currency, that starts without an admin (ING-14; default 0). */
  autoApproveMax: number;
}

interface JobRow {
  id: string;
  kind: string;
  book_id: string;
  facet: string;
  content_version: string;
  state: JobState;
  options: string;
  estimate: string | null;
  actual: string;
  pinned_bindings: string;
  approved_by: string | null;
  approved_at: string | null;
  auto_approved: number;
  ceiling_micros: number | null;
  lease_holder: string | null;
  lease_token_hash: string | null;
  lease_generation: number;
  lease_expires_at: string | null;
  attempts: number;
  run_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

const MICROS = 1_000_000;
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** A stable JSON form (sorted keys), for inputs hashes. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

export function hashOf(v: unknown): string {
  return sha(stableJson(v));
}

export class JobProtocol {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly log: Logger;
  private readonly handlers = new Map<string, KindHandler>();
  private readonly opts: ProtocolOptions;
  private readonly budgetRemaining: () => { enabled: boolean; remaining: number; currency: string };
  private readonly bindingOf: (role: Role) => PinnedTarget | null;
  private readonly usageOf: ((jobId: string) => JobUsage) | null;
  /** Told when a job becomes leasable, so an idle runner wakes. */
  onQueued: () => void = () => {};
  /** Told after any job's state changes. */
  onChange: (job: JobView) => void = () => {};

  constructor(d: {
    db: DatabaseSync;
    clock: Clock;
    ids: Ids;
    log: Logger;
    options: ProtocolOptions;
    budgetRemaining: () => { enabled: boolean; remaining: number; currency: string };
    bindingOf: (role: Role) => PinnedTarget | null;
    /**
     * What the provider records say a job's calls used (purpose ref = job id): the source of a job's
     * `actual` when given, so parallel steps sharing one spending cap are never counted twice (ING-15).
     */
    usageOf?: (jobId: string) => JobUsage;
  }) {
    this.db = d.db;
    this.clock = d.clock;
    this.ids = d.ids;
    this.log = d.log;
    this.opts = d.options;
    this.budgetRemaining = d.budgetRemaining;
    this.bindingOf = d.bindingOf;
    this.usageOf = d.usageOf ?? null;
  }

  register(h: KindHandler): void {
    this.handlers.set(h.kind, h);
  }

  private handler(kind: string): KindHandler {
    const h = this.handlers.get(kind);
    if (!h) throw new Error(`no handler for job kind ${kind}`);
    return h;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }

  // ---- Reading ------------------------------------------------------------------------------------

  private row(id: string): JobRow | undefined {
    return this.db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as JobRow | undefined;
  }

  private view(r: JobRow): JobView {
    const p = this.db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(state = 'done') AS done, SUM(cached) AS cached FROM job_steps WHERE job_id = ?`,
      )
      .get(r.id) as { total: number; done: number | null; cached: number | null };
    return {
      id: r.id,
      kind: r.kind,
      bookId: r.book_id,
      facet: r.facet,
      contentVersion: r.content_version,
      state: r.state,
      options: JSON.parse(r.options) as Record<string, unknown>,
      estimate: r.estimate ? (JSON.parse(r.estimate) as JobEstimate) : null,
      actual: JSON.parse(r.actual) as JobView["actual"],
      pinnedBindings: JSON.parse(r.pinned_bindings) as JobView["pinnedBindings"],
      approvedBy: r.approved_by,
      approvedAt: r.approved_at,
      autoApproved: r.auto_approved === 1,
      ceilingMicros: r.ceiling_micros,
      attempts: r.attempts,
      generation: r.lease_generation,
      runId: r.run_id,
      error: r.error ? (JSON.parse(r.error) as JobView["error"]) : null,
      progress: { done: p.done ?? 0, total: p.total, cached: p.cached ?? 0 },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      finishedAt: r.finished_at,
    };
  }

  get(id: string): JobView | undefined {
    const r = this.row(id);
    return r ? this.view(r) : undefined;
  }

  /** The open job for (book, kind, facet), if any. */
  open(bookId: string, kind: string, facet = ""): JobView | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM jobs WHERE book_id = ? AND kind = ? AND facet = ? AND state IN ('estimated', 'queued', 'running')`,
      )
      .get(bookId, kind, facet) as JobRow | undefined;
    return r ? this.view(r) : undefined;
  }

  /** The latest job for (book, kind, facet), open or not. */
  latest(bookId: string, kind: string, facet = ""): JobView | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM jobs WHERE book_id = ? AND kind = ? AND facet = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(bookId, kind, facet) as JobRow | undefined;
    return r ? this.view(r) : undefined;
  }

  list(q: { state?: JobState; kind?: string; bookId?: string; limit?: number } = {}): JobView[] {
    const filters: [string, string | undefined][] = [
      ["state = ?", q.state],
      ["kind = ?", q.kind],
      ["book_id = ?", q.bookId],
    ];
    const used = filters.filter((f): f is [string, string] => f[1] !== undefined);
    const where = used.map((f) => f[0]);
    const args = used.map((f) => f[1]);
    const rows = this.db
      .prepare(
        `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...args, q.limit ?? 200) as unknown as JobRow[];
    return rows.map((r) => this.view(r));
  }

  // ---- Plan and approve ---------------------------------------------------------------------------

  /**
   * Plans a job with its estimate (`estimated`), or returns the open one (ING-2). A plan whose high
   * estimate is at or below the auto-approve threshold, with every price known, is approved at once and
   * recorded as automatic (ING-14, ING-D4). Handlers refuse with `no_binding` or `tier_capped`.
   */
  plan(req: {
    kind: string;
    bookId: string;
    facet?: string;
    contentVersion: string;
    options?: Record<string, unknown>;
  }): JobView {
    const facet = req.facet ?? "";
    const existing = this.open(req.bookId, req.kind, facet);
    if (existing) return existing;
    const h = this.handler(req.kind);
    const options = req.options ?? {};
    const plan = h.plan({ bookId: req.bookId, facet, contentVersion: req.contentVersion, options });
    const id = uuid7(this.ids, this.clock.now());
    const now = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO jobs (id, kind, book_id, facet, content_version, state, options, estimate, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'estimated', ?, ?, ?, ?)`,
        )
        .run(
          id,
          req.kind,
          req.bookId,
          facet,
          req.contentVersion,
          JSON.stringify(options),
          JSON.stringify(plan.estimate),
          now,
          now,
        );
      const ins = this.db.prepare(
        `INSERT INTO job_steps (job_id, step_key, ordinal, deps, prefix_key, model_step, state) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      );
      plan.steps.forEach((s, i) => ins.run(id, s.key, i, JSON.stringify(s.deps), s.prefixKey ?? null, s.model ? 1 : 0));
      this.db
        .prepare(`UPDATE jobs SET pinned_bindings = ? WHERE id = ?`)
        .run(JSON.stringify(Object.fromEntries(plan.roles.map((r) => [r, null]))), id);
    });
    const job = this.get(id)!;
    this.onChange(job);
    if (this.autoApprovable(plan.estimate)) {
      try {
        return this.approve(id, null, { auto: true });
      } catch (e) {
        // Over the budget: the plan stays estimated, with the reason visible on the job (ING-13).
        if (!isJobError(e, "budget_exceeded")) throw e;
        this.setError(id, { code: e.code, message: e.message, retryable: false });
        return this.get(id)!;
      }
    }
    return job;
  }

  private autoApprovable(e: JobEstimate): boolean {
    return e.unknownPrices.length === 0 && e.notConfigured.length === 0 && e.money.high <= this.opts.autoApproveMax;
  }

  /**
   * Approves an estimated job (ING-12 to ING-14): checks the high estimate (or the admin's lower
   * ceiling) against the budget, pins the bindings of the roles it uses, and queues it.
   */
  approve(id: string, by: string | null, o: { auto?: boolean; ceiling?: number } = {}): JobView {
    const r = this.row(id);
    if (!r) throw new JobError("not_found", "no such job");
    if (r.state !== "estimated") {
      if (openStates.includes(r.state)) return this.view(r);
      throw new JobError("not_estimated", "the job is not waiting for approval");
    }
    const job = this.view(r);
    const e = job.estimate!;
    if (e.notConfigured.length) throw new JobError("no_binding", `no binding for ${e.notConfigured.join(", ")}`);
    // The spending cap: the high estimate plus room for one worst-case call, because the provider layer
    // refuses any call whose worst case would cross it (ING-13, RL3). An admin's ceiling is a hard limit.
    const room = e.money.high + (e.maxCallMoney ?? 0);
    const cap = o.ceiling !== undefined ? Math.min(o.ceiling, room) : room;
    const b = this.budgetRemaining();
    if (b.enabled && e.unknownPrices.length === 0 && Math.min(cap, e.money.high) > b.remaining + 1e-9)
      throw new JobError(
        "budget_exceeded",
        `the estimate (up to ${e.money.high.toFixed(2)} ${b.currency}) does not fit the ${b.remaining.toFixed(2)} ${b.currency} left in the budget`,
      );
    const pinned: Record<string, PinnedTarget | null> = {};
    for (const role of Object.keys(job.pinnedBindings) as Role[]) {
      const bound = this.bindingOf(role);
      if (!bound) throw new JobError("no_binding", `no binding for ${role}`);
      pinned[role] = bound;
    }
    const now = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE jobs SET state = 'queued', approved_by = ?, approved_at = ?, auto_approved = ?, ceiling_micros = ?,
             pinned_bindings = ?, error = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(by, now, o.auto ? 1 : 0, Math.round(cap * MICROS), JSON.stringify(pinned), now, id);
      const runId = this.handler(job.kind).started?.(this.get(id)!) ?? null;
      if (runId) this.db.prepare(`UPDATE jobs SET run_id = ? WHERE id = ?`).run(runId, id);
    });
    const out = this.get(id)!;
    this.onChange(out);
    this.onQueued();
    return out;
  }

  private setError(id: string, error: JobView["error"]): void {
    this.db
      .prepare(`UPDATE jobs SET error = ?, updated_at = ? WHERE id = ?`)
      .run(error ? JSON.stringify(error) : null, this.now(), id);
  }

  // ---- Leases -------------------------------------------------------------------------------------

  /** Leases whose expiry passed go back to the queue, and their attempt count rises (§6.1). */
  private requeueExpired(): void {
    const now = this.now();
    const rows = this.db.prepare(`SELECT id FROM jobs WHERE state = 'running' AND lease_expires_at <= ?`).all(now) as {
      id: string;
    }[];
    for (const r of rows) {
      this.db
        .prepare(
          `UPDATE jobs SET state = 'queued', lease_holder = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             lease_generation = lease_generation + 1, attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'running'`,
        )
        .run(now, r.id);
      this.log.info("job lease expired; requeued", { jobId: r.id });
    }
  }

  /**
   * A runner stopping on purpose hands its job back: queued again at once, finished steps kept, and the
   * old token dead (the generation moved on). Not an attempt: nothing went wrong (RL4).
   */
  release(token: string): void {
    let r: JobRow;
    try {
      r = this.current(token);
    } catch {
      return;
    }
    this.db
      .prepare(
        `UPDATE jobs SET state = 'queued', lease_holder = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
           lease_generation = lease_generation + 1, updated_at = ? WHERE id = ? AND state = 'running'`,
      )
      .run(this.now(), r.id);
    this.onChange(this.get(r.id)!);
  }

  /**
   * At start: jobs leased by an earlier in-process runner of this instance are requeued at once. The
   * database is opened by one process only, so that runner is gone (crashed); its lease need not run out.
   */
  reclaim(currentHolder: string): number {
    const rows = this.db
      .prepare(`SELECT id FROM jobs WHERE state = 'running' AND lease_holder LIKE 'in-process:%' AND lease_holder != ?`)
      .all(currentHolder) as { id: string }[];
    for (const r of rows) {
      this.db
        .prepare(
          `UPDATE jobs SET state = 'queued', lease_holder = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             lease_generation = lease_generation + 1, attempts = attempts + 1, updated_at = ? WHERE id = ?`,
        )
        .run(this.now(), r.id);
      this.log.info("job of a stopped runner requeued", { jobId: r.id });
    }
    return rows.length;
  }

  /** The step keys that can run now: pending, with every dependency done, in plan order. */
  private readySteps(jobId: string): string[] {
    const rows = this.db
      .prepare(`SELECT step_key, deps, state FROM job_steps WHERE job_id = ? ORDER BY ordinal`)
      .all(jobId) as { step_key: string; deps: string; state: string }[];
    const done = new Set(rows.filter((r) => r.state === "done").map((r) => r.step_key));
    return rows
      .filter((r) => r.state === "pending" && (JSON.parse(r.deps) as string[]).every((d) => done.has(d)))
      .map((r) => r.step_key);
  }

  private allDone(jobId: string): boolean {
    return (
      this.db.prepare(`SELECT 1 FROM job_steps WHERE job_id = ? AND state != 'done' LIMIT 1`).get(jobId) === undefined
    );
  }

  /**
   * Leases the oldest queued job the runner can serve (only jobs whose pinned bindings match its
   * capabilities), or none. Exactly one runner wins a race: the claim is one conditional update.
   */
  lease(holder: string, caps: LeaseCapabilities = {}): Lease | null {
    this.requeueExpired();
    const rows = this.db
      .prepare(`SELECT * FROM jobs WHERE state = 'queued' ORDER BY created_at, rowid`)
      .all() as unknown as JobRow[];
    for (const r of rows) {
      if (caps.kinds && !caps.kinds.includes(r.kind)) continue;
      const pinned = JSON.parse(r.pinned_bindings) as JobView["pinnedBindings"];
      if (caps.models && !Object.values(pinned).every((b) => !b || caps.models!.includes(b.modelId))) continue;
      if (caps.libraryOnly && !this.onLibraryShelf(r.book_id)) continue;
      const job = this.view(r);
      if (this.handler(r.kind).ready?.(job) === false) continue;
      const token = this.ids.hex(24);
      const generation = r.lease_generation + 1;
      const expires = new Date(this.clock.now().getTime() + this.opts.leaseSeconds * 1000).toISOString();
      const won = this.db
        .prepare(
          `UPDATE jobs SET state = 'running', lease_holder = ?, lease_token_hash = ?, lease_generation = ?,
             lease_expires_at = ?, updated_at = ? WHERE id = ? AND state = 'queued' AND lease_generation = ?`,
        )
        .run(holder, sha(token), generation, expires, this.now(), r.id, r.lease_generation);
      if (Number(won.changes) !== 1) continue;
      const leased = this.get(r.id)!;
      this.onChange(leased);
      const owner = this.db.prepare(`SELECT owner_user_id AS o FROM books WHERE id = ?`).get(r.book_id) as
        { o: string | null } | undefined;
      return {
        jobId: r.id,
        kind: r.kind,
        bookId: r.book_id,
        token,
        generation,
        expiresAt: expires,
        steps: this.readySteps(r.id),
        spendingCapMicros: r.ceiling_micros ?? 0,
        spentMicros: leased.actual.micros,
        callsMade: leased.actual.calls,
        payerUserId: r.approved_by ?? owner?.o ?? null,
        pinned: leased.pinnedBindings,
      };
    }
    return null;
  }

  private onLibraryShelf(bookId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM book_shelves bs JOIN shelves s ON s.id = bs.shelf_id WHERE bs.book_id = ? AND s.kind = 'library'`,
        )
        .get(bookId) !== undefined
    );
  }

  /** The job behind a lease token, if the lease is current; otherwise `cancelled` or `lease_lost`. */
  private current(token: string): JobRow {
    const r = this.db.prepare(`SELECT * FROM jobs WHERE lease_token_hash = ?`).get(sha(token)) as JobRow | undefined;
    if (!r) throw new JobError("lease_lost", "the lease is no longer current");
    if (r.state === "cancelled") throw new JobError("cancelled", "the job was cancelled");
    if (r.state !== "running") throw new JobError("lease_lost", "the lease is no longer current");
    if (r.lease_expires_at! <= this.now()) {
      this.requeueExpired();
      throw new JobError("lease_lost", "the lease expired");
    }
    return r;
  }

  /** Renews the lease and returns the steps that can run now (ING-4, ING-5). */
  heartbeat(token: string): { expiresAt: string; steps: string[]; done: boolean } {
    const r = this.current(token);
    const expires = new Date(this.clock.now().getTime() + this.opts.leaseSeconds * 1000).toISOString();
    this.db.prepare(`UPDATE jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ?`).run(expires, this.now(), r.id);
    return { expiresAt: expires, steps: this.readySteps(r.id), done: this.allDone(r.id) };
  }

  private step(jobId: string, key: string): { state: string; attempts: number; inputs_hash: string | null } {
    const s = this.db
      .prepare(`SELECT state, attempts, inputs_hash FROM job_steps WHERE job_id = ? AND step_key = ?`)
      .get(jobId, key) as { state: string; attempts: number; inputs_hash: string | null } | undefined;
    if (!s) throw new JobError("not_found", `no step ${key}`);
    return s;
  }

  private cachedResult(hash: string): unknown {
    const r = this.db.prepare(`SELECT result FROM step_results WHERE inputs_hash = ?`).get(hash) as
      { result: string } | undefined;
    return r ? (JSON.parse(r.result) as unknown) : undefined;
  }

  private finishStep(
    job: JobView,
    key: string,
    hash: string,
    stored: unknown,
    cache: boolean,
    cached: boolean,
    cost?: StepCost,
  ): void {
    transaction(this.db, () => {
      if (cache && !cached)
        this.db
          .prepare(
            `INSERT OR REPLACE INTO step_results (inputs_hash, book_id, kind, result, model, facet_version, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            hash,
            job.bookId,
            job.kind,
            JSON.stringify(stored ?? null),
            Object.values(job.pinnedBindings).find(Boolean)?.modelId ?? null,
            typeof job.options["facetVersion"] === "string" ? job.options["facetVersion"] : null,
            this.now(),
          );
      this.db
        .prepare(
          `UPDATE job_steps SET state = 'done', inputs_hash = ?, cached = ?, calls = calls + ?, cost_micros = cost_micros + ?
           WHERE job_id = ? AND step_key = ?`,
        )
        .run(hash, cached ? 1 : 0, cost?.calls ?? 0, cost?.micros ?? 0, job.id, key);
      this.handler(job.kind).apply(job, key, stored);
      if (cost && (cost.calls || cost.micros || cost.tokensIn || cost.tokensOut)) this.addCost(job, cost);
    });
  }

  /**
   * The input bundle for a step. A step whose inputs hash is cached, or that the server computes itself,
   * is applied here and answered `{ cached: true }`: the runner makes no call for it (ING-3).
   */
  input(token: string, key: string): { cached: true } | { cached: false; bundle: unknown } {
    const r = this.current(token);
    const job = this.view(r);
    const s = this.step(job.id, key);
    if (s.state === "done") return { cached: true };
    const inp = this.handler(job.kind).input(job, key);
    const cache = inp.cache !== false;
    const hit = cache ? this.cachedResult(inp.hash) : undefined;
    if (hit !== undefined) {
      this.finishStep(job, key, inp.hash, hit, cache, true);
      return { cached: true };
    }
    if ("compute" in inp) {
      this.finishStep(job, key, inp.hash, inp.compute(), cache, false);
      return { cached: true };
    }
    this.db
      .prepare(`UPDATE job_steps SET inputs_hash = ? WHERE job_id = ? AND step_key = ?`)
      .run(inp.hash, job.id, key);
    return { cached: false, bundle: inp.bundle };
  }

  /**
   * A step's raw result. The handler validates it against the inputs it assembles again now; if the
   * inputs changed since `input` (the content version moved), the answer is `stale_inputs`.
   */
  submitStep(
    token: string,
    key: string,
    raw: unknown,
    cost: StepCost,
    final = false,
  ): { status: "accepted"; summary?: Record<string, unknown> } | { status: "regenerate"; hint: string[] } {
    const r = this.current(token);
    const job = this.view(r);
    const s = this.step(job.id, key);
    if (s.state === "done") return { status: "accepted" };
    const h = this.handler(job.kind);
    const inp = h.input(job, key);
    if (s.inputs_hash !== inp.hash || !("bundle" in inp))
      throw new JobError("stale_inputs", "the step's inputs changed since they were fetched");
    const a = h.accept(job, key, inp.bundle, raw, final);
    // A regenerated or rejected attempt's calls are the step's too, so its cost adds up to the records.
    const spent = (): void => this.stepSpent(job, key, cost);
    if (a.status === "regenerate" && !final) {
      spent();
      return a;
    }
    if (a.status !== "accepted") {
      spent();
      throw new JobError("validation_failed", a.status === "invalid" ? a.message : "the step's result was rejected");
    }
    this.finishStep(job, key, inp.hash, a.stored, inp.cache !== false, false, cost);
    return { status: "accepted", ...(a.summary ? { summary: a.summary } : {}) };
  }

  /** An attempt that did not finish the step: its calls count for the step and the job (ING-15). */
  private stepSpent(job: JobView, key: string, cost: StepCost): void {
    this.db
      .prepare(
        `UPDATE job_steps SET calls = calls + ?, cost_micros = cost_micros + ? WHERE job_id = ? AND step_key = ?`,
      )
      .run(cost.calls, cost.micros, job.id, key);
    this.addCost(job, cost);
  }

  /**
   * Updates a job's `actual`. From the provider's records when the protocol has them: every call the job
   * made, retries, repairs and regenerations included, each once however steps overlap; calls refused
   * before sending are counted apart and cost nothing. Without records (a worker's own report), the
   * step's reported cost is added.
   */
  private addCost(job: JobView, cost: StepCost): void {
    let next: JobView["actual"];
    if (this.usageOf) {
      const u = this.usageOf(job.id);
      next = {
        calls: u.calls,
        tokensIn: u.inputTokens,
        tokensOut: u.outputTokens,
        micros: u.costMicros,
        ...(u.refused ? { refused: u.refused } : {}),
      };
    } else {
      const a = this.get(job.id)!.actual;
      next = {
        calls: a.calls + cost.calls,
        tokensIn: a.tokensIn + cost.tokensIn,
        tokensOut: a.tokensOut + cost.tokensOut,
        micros: a.micros + cost.micros,
      };
    }
    this.db
      .prepare(`UPDATE jobs SET actual = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(next), this.now(), job.id);
  }

  /**
   * A step failed in the runner (ING-6). Transient errors were retried inside the step already; this
   * counts an attempt, and fails the job with the coded reason once the step has failed the configured
   * number of times or the error is not retryable. Completed steps stay cached.
   */
  stepFailed(
    token: string,
    key: string,
    e: { code: string; message: string; retryable: boolean },
    cost?: StepCost,
  ): { jobFailed: boolean } {
    const r = this.current(token);
    const job = this.view(r);
    if (cost) this.stepSpent(job, key, cost);
    const s = this.step(job.id, key);
    const attempts = s.attempts + 1;
    this.db.prepare(`UPDATE job_steps SET attempts = ? WHERE job_id = ? AND step_key = ?`).run(attempts, job.id, key);
    if (!e.retryable || attempts >= this.opts.maxStepAttempts) {
      this.end(job.id, "failed", { code: e.code, message: e.message, retryable: e.retryable });
      return { jobFailed: true };
    }
    return { jobFailed: false };
  }

  /** Finishes the job: every step must be done; the handler switches the active run (ING-42). */
  complete(token: string): JobView {
    const r = this.current(token);
    if (!this.allDone(r.id)) throw new JobError("incomplete_steps", "some steps are not done");
    const job = this.view(r);
    const now = this.now();
    transaction(this.db, () => {
      this.handler(job.kind).complete(job);
      this.db
        .prepare(
          `UPDATE jobs SET state = 'succeeded', lease_holder = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             error = NULL, finished_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(now, now, r.id);
    });
    const out = this.get(r.id)!;
    this.onChange(out);
    return out;
  }

  /** The runner gives the job up: back to the queue when retryable, otherwise failed (§6.1). */
  fail(token: string, e: { code: string; message: string; retryable: boolean }): JobView {
    const r = this.current(token);
    if (e.retryable && r.attempts + 1 < this.opts.maxStepAttempts) {
      this.db
        .prepare(
          `UPDATE jobs SET state = 'queued', lease_holder = NULL, lease_token_hash = NULL, lease_expires_at = NULL,
             lease_generation = lease_generation + 1, attempts = attempts + 1, error = ?, updated_at = ? WHERE id = ?`,
        )
        .run(JSON.stringify(e), this.now(), r.id);
      const out = this.get(r.id)!;
      this.onChange(out);
      this.onQueued();
      return out;
    }
    return this.end(r.id, "failed", e);
  }

  /** Cancels an open job (idempotent, ING-5). A running runner learns at its next call. */
  cancel(id: string, reason = "cancelled"): JobView | undefined {
    const r = this.row(id);
    if (!r) return undefined;
    if (!openStates.includes(r.state)) return this.view(r);
    return this.end(id, "cancelled", { code: "cancelled", message: reason, retryable: false });
  }

  /** Cancels every open job of a book (all kinds, or one kind and facet). */
  cancelBook(bookId: string, reason: string, kind?: string, facet?: string): void {
    const rows = this.db
      .prepare(
        `SELECT id FROM jobs WHERE book_id = ? AND state IN ('estimated', 'queued', 'running')
           ${kind ? "AND kind = ?" : ""} ${facet !== undefined ? "AND facet = ?" : ""}`,
      )
      .all(bookId, ...(kind ? [kind] : []), ...(facet !== undefined ? [facet] : [])) as { id: string }[];
    for (const r of rows) this.cancel(r.id, reason);
  }

  private end(id: string, state: "failed" | "cancelled", error: JobView["error"]): JobView {
    const now = this.now();
    // The token hash stays, so the lease holder is told `cancelled` rather than `lease_lost`.
    this.db
      .prepare(
        `UPDATE jobs SET state = ?, error = ?, lease_expires_at = NULL, finished_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(state, JSON.stringify(error), now, now, id);
    const job = this.get(id)!;
    try {
      this.handler(job.kind).ended?.(job, state);
    } catch (e) {
      this.log.error("job end handler failed", { jobId: id, error: (e as Error).message });
    }
    this.onChange(job);
    return job;
  }

  /** Whether any job is queued (for the runner's wake-up). */
  hasQueued(): boolean {
    this.requeueExpired();
    return this.db.prepare(`SELECT 1 FROM jobs WHERE state = 'queued' LIMIT 1`).get() !== undefined;
  }

  /** A book was deleted: its jobs and cached step results go (its knowledge goes with its runs). */
  bookDeleted(bookId: string): void {
    this.cancelBook(bookId, "book deleted");
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM step_results WHERE book_id = ?`).run(bookId);
      this.db.prepare(`DELETE FROM jobs WHERE book_id = ?`).run(bookId);
    });
  }

  /** Whether some done step anywhere has this prefix key (for estimates of cached steps, ING-12). */
  prefixDone(prefixKey: string): boolean {
    return (
      this.db.prepare(`SELECT 1 FROM job_steps WHERE prefix_key = ? AND state = 'done' LIMIT 1`).get(prefixKey) !==
      undefined
    );
  }
}

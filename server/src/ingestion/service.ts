// SPDX-License-Identifier: AGPL-3.0-only
// The ingestion service: wires the job protocol, the in-process runner, the extraction, passage and term
// index job kinds and the knowledge store, and keeps each book's capability and facet status current
// (ingestion §6.4, ING-10, ING-11, ING-42, ING-43, LIB-43).
//
// Library events drive it. Every per-book derived thing here handles all four: `book.ready` and
// `book.contentVersionChanged` plan the term index and every enabled facet (old jobs are cancelled and
// ready facets become stale, LIB-43, while their unchanged knowledge carries forward, ING-44);
// `book.profileChanged` plans newly enabled facets; `book.deleted` removes jobs, runs and knowledge.
//
// A facet is planned automatically only when the book's tier cap (instance setting or per-book override,
// ING-11) is `full`; an admin may start one explicitly. Plans above the auto-approve threshold wait for
// approval (ING-14), and stale facets are never re-run automatically above it (ING-43).
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Ai } from "../ai/service.ts";
import { isLoopback } from "../ai/providers.ts";
import type { PinnedTarget, Role } from "../ai/types.ts";
import type { TermStore } from "../boundary/unbounded.ts";
import type { TextView } from "../boundary/view.ts";
import type { Clock, Ids } from "../determinism.ts";
import { uuid7 } from "../determinism.ts";
import type { CanonicalText } from "../library/text.ts";
import type { Logger } from "../log/logger.ts";
import type { Capability, PassageIndex, StatusState, Tier } from "../search/indexer.ts";
import { passagesExecutor } from "../search/indexer.ts";
import { EXTRACT, ExtractionKind, extractionExecutor, type JobOptions } from "./extraction.ts";
import { isJobError, JobError, JobProtocol, type JobView } from "./jobs.ts";
import { type EntityClassification, KnowledgeStore } from "./knowledge.ts";
import { FacetRegistry, structureFacets, type FacetModule } from "./registry.ts";
import { Runner } from "./runner.ts";

/** One place a waiting job's text may be sent (ING-12, D27). */
export interface Destination {
  role: Role;
  fallback: boolean;
  providerId: string | null;
  /** The provider's name; null for a model inside Lore. */
  provider: string | null;
  modelId: string;
  model: string;
  /** Inside Lore or at a loopback address: the text stays on this machine. */
  local: boolean;
}

export interface ApprovalPreview {
  jobId: string;
  revision: string;
  destinations: Destination[];
}
import { TERMS, TermsKind, termsExecutor } from "./terms-kind.ts";

export interface IngestionConfig {
  autoTier: Tier;
  leaseSeconds: number;
  maxStepAttempts: number;
  autoApproveMax: number;
  runner: boolean;
  /** Days a superseded run's rows are kept before the bulk purge (RL6). */
  supersededRetentionDays: number;
}

export interface FacetStatus {
  state: StatusState;
  reason: string | null;
  readyThrough: number | null;
  activeRun: string | null;
  staleReasons: string[];
  jobId: string | null;
}

export interface FullCapability extends Capability {
  facets: Record<string, FacetStatus>;
}

export const facetReasons = {
  awaitingApproval: "awaiting-approval",
  autoTier: "auto-tier",
  noProvider: "no-extraction-provider",
  unavailable: "facet-unavailable",
  waitingFor: "waiting-for-dependency",
} as const;

const tiers: Tier[] = ["readable", "searchable", "full"];

export class IngestionService {
  readonly jobs: JobProtocol;
  readonly knowledge: KnowledgeStore;
  readonly facets: FacetRegistry;
  readonly runner: Runner;
  readonly extraction: ExtractionKind;
  passages!: PassageIndex;
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly log: Logger;
  private readonly text: CanonicalText;
  private readonly ai: Ai;
  private readonly cfg: IngestionConfig;
  private readonly holder: string;
  private readonly backup: (reason: string) => Promise<unknown>;

  constructor(d: {
    db: DatabaseSync;
    clock: Clock;
    ids: Ids;
    log: Logger;
    text: CanonicalText;
    ai: Ai;
    terms: TermStore;
    config: IngestionConfig;
    facets?: readonly FacetModule[];
    /** The admin's real-person classifications of a book's entities (SRV-44). */
    classifications?: (bookId: string) => ReadonlyMap<string, EntityClassification>;
    backup: (reason: string) => Promise<unknown>;
  }) {
    this.db = d.db;
    this.clock = d.clock;
    this.ids = d.ids;
    this.log = d.log;
    this.text = d.text;
    this.ai = d.ai;
    this.cfg = d.config;
    this.backup = d.backup;
    this.facets = new FacetRegistry();
    for (const m of d.facets ?? []) this.facets.register(m);
    const view = (bookId: string, version: string): TextView => d.text.view(bookId, version);
    this.knowledge = new KnowledgeStore({
      db: d.db,
      view: (b, v) => {
        try {
          return view(b, v);
        } catch {
          return null;
        }
      },
      terms: (v) => d.terms.terms(v),
      exemptions: (b) => d.terms.exemptions(b),
      facets: this.facets,
      ...(d.classifications ? { classifications: d.classifications } : {}),
    });
    this.jobs = new JobProtocol({
      db: d.db,
      clock: d.clock,
      ids: d.ids,
      log: d.log,
      options: {
        leaseSeconds: d.config.leaseSeconds,
        maxStepAttempts: d.config.maxStepAttempts,
        autoApproveMax: d.config.autoApproveMax,
      },
      budgetRemaining: () => {
        const b = d.ai.budgets.instance();
        return { enabled: b.enabled, remaining: b.limit - b.spent - b.reserved, currency: b.currency };
      },
      usageOf: (jobId) => {
        const u = d.ai.records.usageOf(jobId);
        return {
          calls: u.sent,
          refused: u.refused,
          inputTokens: u.inputTokens,
          outputTokens: u.outputTokens,
          costMicros: u.costMicros ?? 0,
        };
      },
      bindingOf: (role: Role) => this.bindingOf(role),
    });
    this.extraction = new ExtractionKind({
      db: d.db,
      clock: d.clock,
      log: d.log,
      view,
      layer: d.ai.layer,
      facets: this.facets,
      knowledge: this.knowledge,
      terms: (v) => d.terms.terms(v),
      exemptions: (b) => d.terms.exemptions(b),
      contribute: (v, t) => d.terms.contribute(v, t),
      prefixDone: (k) => this.jobs.prefixDone(k),
      progress: (job, through) => this.writeStatus(job.bookId, job.facet, { readyThrough: through }),
    });
    this.jobs.register(this.extraction);
    this.jobs.register(new TermsKind({ view, build: (v) => d.terms.build(v).length, layer: d.ai.layer }));
    this.holder = `in-process:${d.ids.hex(6)}`;
    this.runner = new Runner({
      protocol: this.jobs,
      layer: d.ai.layer,
      log: d.log,
      executors: [extractionExecutor, passagesExecutor, termsExecutor],
      holder: this.holder,
      heartbeatMs: Math.max(250, Math.floor((d.config.leaseSeconds * 1000) / 3)),
      enabled: d.config.runner,
    });
    this.jobs.onQueued = () => setImmediate(() => this.runner.wake());
    this.jobs.onChange = (job) => this.jobChanged(job);
  }

  // ---- Status -------------------------------------------------------------------------------------

  private statusRow(bookId: string, facet: string): Record<string, unknown> | undefined {
    return this.db.prepare(`SELECT * FROM facet_status WHERE book_id = ? AND facet = ?`).get(bookId, facet) as
      Record<string, unknown> | undefined;
  }

  private writeStatus(
    bookId: string,
    facet: string,
    p: Partial<{
      state: StatusState;
      reason: string | null;
      contentVersion: string | null;
      readyThrough: number | null;
      staleReasons: string[];
    }>,
  ): void {
    const cur = this.statusRow(bookId, facet);
    if (!this.db.prepare(`SELECT 1 FROM books WHERE id = ?`).get(bookId)) return;
    this.db
      .prepare(
        `INSERT INTO facet_status (book_id, facet, state, reason, content_version, ready_through, stale_reasons, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (book_id, facet) DO UPDATE SET state = excluded.state, reason = excluded.reason,
           content_version = excluded.content_version, ready_through = excluded.ready_through,
           stale_reasons = excluded.stale_reasons, updated_at = excluded.updated_at`,
      )
      .run(
        bookId,
        facet,
        p.state ?? (cur?.["state"] as string | undefined) ?? "pending",
        p.reason !== undefined ? p.reason : ((cur?.["reason"] as string | null | undefined) ?? null),
        p.contentVersion !== undefined
          ? p.contentVersion
          : ((cur?.["content_version"] as string | null | undefined) ?? null),
        p.readyThrough !== undefined ? p.readyThrough : ((cur?.["ready_through"] as number | null | undefined) ?? null),
        JSON.stringify(p.staleReasons ?? (cur ? (JSON.parse(String(cur["stale_reasons"])) as string[]) : [])),
        this.clock.now().toISOString(),
      );
  }

  facetStatus(bookId: string, facet: string): FacetStatus {
    const r = this.statusRow(bookId, facet);
    const active = this.knowledge.activeRun(bookId, facet);
    const open = this.jobs.open(bookId, EXTRACT, facet);
    return {
      state: (r?.["state"] as StatusState | undefined) ?? "pending",
      reason:
        (r?.["reason"] as string | null | undefined) ?? (this.facets.has(facet) ? null : facetReasons.unavailable),
      readyThrough: (r?.["ready_through"] as number | null | undefined) ?? null,
      activeRun: active?.id ?? null,
      staleReasons: r ? (JSON.parse(String(r["stale_reasons"])) as string[]) : [],
      jobId: open?.id ?? null,
    };
  }

  /** Knowledge facets the book's profile enables (structure facets run at import, LIB-18). */
  enabledFacets(bookId: string): string[] {
    const r = this.db.prepare(`SELECT facets FROM book_profiles WHERE book_id = ?`).get(bookId) as
      { facets: string } | undefined;
    return r ? (JSON.parse(r.facets) as string[]).filter((f) => !structureFacets.has(f)) : [];
  }

  /**
   * The book's capability (ingestion §6.4): `searchable` needs current passages embedded with the current
   * binding; `full` also needs every enabled knowledge facet ready for the current content version.
   */
  capability(bookId: string): FullCapability {
    const base = this.passages.capability(bookId);
    const facets: Record<string, FacetStatus> = {};
    for (const f of this.enabledFacets(bookId)) facets[f] = this.facetStatus(bookId, f);
    const list = Object.entries(facets);
    const full =
      base.tier === "searchable" &&
      list.length > 0 &&
      list.every(
        ([f, s]) => s.state === "ready" && this.knowledge.activeRun(bookId, f)?.content_version === base.contentVersion,
      );
    return { ...base, tier: full ? "full" : base.tier, facets };
  }

  /** The highest tier reached automatically for a book: its override, else the instance setting (ING-11). */
  autoTier(bookId: string): Tier {
    const r = this.db.prepare(`SELECT auto_tier FROM book_ingestion WHERE book_id = ?`).get(bookId) as
      { auto_tier: Tier | null } | undefined;
    return r?.auto_tier ?? this.cfg.autoTier;
  }

  setAutoTier(bookId: string, tier: Tier | null): void {
    this.db
      .prepare(
        `INSERT INTO book_ingestion (book_id, auto_tier, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (book_id) DO UPDATE SET auto_tier = excluded.auto_tier, updated_at = excluded.updated_at`,
      )
      .run(bookId, tier, this.clock.now().toISOString());
    this.scheduleAll(bookId);
  }

  private jobChanged(job: JobView): void {
    if (job.kind !== EXTRACT) return;
    const active = this.knowledge.activeRun(job.bookId, job.facet);
    switch (job.state) {
      case "estimated":
        this.writeStatus(job.bookId, job.facet, {
          state: active ? "stale" : "pending",
          reason: job.error?.code === "budget_exceeded" ? "budget-exceeded" : facetReasons.awaitingApproval,
          contentVersion: job.contentVersion,
        });
        break;
      case "queued":
      case "running":
        this.writeStatus(job.bookId, job.facet, { state: "running", reason: null, contentVersion: job.contentVersion });
        break;
      case "succeeded":
        if ((job.options as JobOptions).deterministicOnly)
          this.writeStatus(job.bookId, job.facet, {
            state: "pending",
            reason: facetReasons.noProvider,
            staleReasons: [],
          });
        else this.writeStatus(job.bookId, job.facet, { state: "ready", reason: null, staleReasons: [] });
        break;
      case "failed":
        this.writeStatus(job.bookId, job.facet, { state: "failed", reason: job.error?.code ?? "error" });
        break;
      case "cancelled":
        break;
    }
  }

  // ---- Scheduling ---------------------------------------------------------------------------------

  /** Why the active run no longer matches the book, its facet and its bindings (ING-43). */
  staleReasons(bookId: string, facet: string): string[] {
    const run = this.knowledge.activeRun(bookId, facet);
    const m = this.facets.get(facet);
    if (!run || !m) return [];
    const out: string[] = [];
    const cv = this.currentVersion(bookId);
    if (cv && run.content_version !== cv) out.push("content-version-changed");
    if (run.extraction_version !== m.extractionVersion) out.push("facet-version");
    const pinned = JSON.parse(run.bindings) as Record<string, { modelId: string } | null>;
    const now = this.ai.layer.available("extract").ok ? this.ai.layer.capabilities("extract").id : null;
    if ((pinned["extract"]?.modelId ?? null) !== now) out.push("binding-changed");
    return out;
  }

  private currentVersion(bookId: string): string | null {
    const b = this.db.prepare(`SELECT current_content_version AS v, status FROM books WHERE id = ?`).get(bookId) as
      { v: string | null; status: string } | undefined;
    return b?.status === "ready" ? b.v : null;
  }

  /** Plans every enabled facet of a book that needs it. */
  scheduleAll(bookId: string): void {
    for (const f of this.enabledFacets(bookId)) this.schedule(bookId, f);
  }

  /**
   * Plans a facet run if it needs one. `explicit` is an admin starting it: the tier cap does not apply,
   * and with `approve` the plan is approved at once (still checked against the budget).
   */
  schedule(
    bookId: string,
    facet: string,
    explicit?: { by: string; approve?: boolean; ceiling?: number },
  ): JobView | null {
    const cv = this.currentVersion(bookId);
    if (!cv) return null;
    const m = this.facets.get(facet);
    if (!m) {
      this.writeStatus(bookId, facet, { state: "pending", reason: facetReasons.unavailable, contentVersion: cv });
      return null;
    }
    const active = this.knowledge.activeRun(bookId, facet);
    const stale = this.staleReasons(bookId, facet);
    if (active && stale.length === 0 && !explicit) {
      const cur = this.statusRow(bookId, facet);
      if (cur?.["state"] !== "ready" && cur?.["reason"] !== facetReasons.noProvider)
        this.writeStatus(bookId, facet, { state: "ready", reason: null, contentVersion: cv, staleReasons: [] });
      return null;
    }
    const open = this.jobs.open(bookId, EXTRACT, facet);
    const model = this.ai.layer.available("extract").ok ? this.ai.layer.capabilities("extract").id : null;
    if (open && open.contentVersion === cv && (open.options as JobOptions).model === model) {
      if (explicit?.approve && open.state === "estimated")
        return this.jobs.approve(
          open.id,
          explicit.by,
          explicit.ceiling !== undefined ? { ceiling: explicit.ceiling } : {},
        );
      return open;
    }
    if (open) this.jobs.cancel(open.id, "superseded");
    const idle = { state: (active ? "stale" : "pending") as StatusState, contentVersion: cv, staleReasons: stale };
    if (!explicit && tiers.indexOf(this.autoTier(bookId)) < tiers.indexOf("full")) {
      // Above the automatic tier a stale facet is refreshed only when that costs nothing: every model
      // step is already cached (a structure-only change, ING-44), so no model is called (ING-43).
      if (active) {
        const free = this.planFree(bookId, facet, cv);
        if (free) return free;
      }
      this.writeStatus(bookId, facet, { ...idle, reason: facetReasons.autoTier });
      return null;
    }
    try {
      this.writeStatus(bookId, facet, { ...idle, reason: null });
      const job = this.jobs.plan({ kind: EXTRACT, bookId, facet, contentVersion: cv });
      if (explicit?.approve && job.state === "estimated")
        return this.jobs.approve(
          job.id,
          explicit.by,
          explicit.ceiling !== undefined ? { ceiling: explicit.ceiling } : {},
        );
      return job;
    } catch (e) {
      if (isJobError(e, "no_binding")) {
        this.writeStatus(bookId, facet, { ...idle, reason: facetReasons.noProvider });
        return null;
      }
      throw e;
    }
  }

  /** Plans a run and keeps it only if it needs no model call; otherwise it is withdrawn. */
  private planFree(bookId: string, facet: string, cv: string): JobView | null {
    try {
      const job = this.jobs.plan({ kind: EXTRACT, bookId, facet, contentVersion: cv });
      const e = job.estimate;
      if (job.state === "queued" && e && e.modelSteps === e.cachedSteps) return job;
      this.jobs.cancel(job.id, "needs model calls above the automatic tier");
      return null;
    } catch (e) {
      if (isJobError(e, "no_binding")) return null;
      throw e;
    }
  }

  private planTerms(bookId: string): void {
    const cv = this.currentVersion(bookId);
    if (!cv) return;
    const open = this.jobs.open(bookId, TERMS);
    if (open && open.contentVersion === cv) return;
    if (open) this.jobs.cancel(open.id, "superseded");
    this.jobs.plan({ kind: TERMS, bookId, contentVersion: cv });
  }

  // ---- Library events -----------------------------------------------------------------------------

  private safely(what: string, bookId: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.log.error(`ingestion: ${what} failed`, { bookId, error: (e as Error).message });
    }
  }

  bookReady(bookId: string): void {
    this.safely("planning", bookId, () => {
      this.planTerms(bookId);
      this.scheduleAll(bookId);
    });
  }

  /**
   * New text (LIB-43): open extraction jobs for the old version are cancelled and ready facets become
   * stale; knowledge on unchanged blocks keeps serving (ING-44) until the new runs complete.
   */
  contentVersionChanged(bookId: string): void {
    this.safely("re-planning", bookId, () => {
      this.jobs.cancelBook(bookId, "the book's text changed", EXTRACT);
      for (const f of this.enabledFacets(bookId)) {
        const s = this.statusRow(bookId, f);
        if (s && s["state"] !== "pending")
          this.writeStatus(bookId, f, { state: "stale", staleReasons: ["content-version-changed"] });
      }
      this.planTerms(bookId);
      this.scheduleAll(bookId);
    });
  }

  profileChanged(bookId: string): void {
    this.safely("re-planning", bookId, () => {
      const enabled = new Set(this.enabledFacets(bookId));
      for (const j of this.jobs.list({ bookId, kind: EXTRACT }))
        if (!enabled.has(j.facet)) this.jobs.cancel(j.id, "the facet was disabled");
      this.scheduleAll(bookId);
    });
  }

  bookDeleted(bookId: string): void {
    this.safely("removal", bookId, () => {
      this.jobs.bookDeleted(bookId);
      this.knowledge.bookDeleted(bookId);
      this.db.prepare(`DELETE FROM facet_status WHERE book_id = ? AND facet != 'passages'`).run(bookId);
    });
  }

  /** A binding changed: facets whose runs used another model become stale and are re-planned (ING-43). */
  bindingChanged(role: Role): void {
    if (role !== "extract" && role !== "judge") return;
    const books = this.db
      .prepare(`SELECT DISTINCT book_id FROM facet_status WHERE facet != 'passages' ORDER BY book_id`)
      .all() as { book_id: string }[];
    for (const b of books)
      this.safely("re-planning", b.book_id, () => {
        for (const f of this.enabledFacets(b.book_id)) {
          const stale = this.staleReasons(b.book_id, f);
          if (stale.length) this.writeStatus(b.book_id, f, { state: "stale", staleReasons: stale });
          this.schedule(b.book_id, f);
        }
      });
  }

  /** At start: plan what each ready book is missing; leased jobs whose runner died resume (RL4). */
  resume(): void {
    this.jobs.reclaim(this.holder);
    const books = this.db
      .prepare(
        `SELECT id, current_content_version AS v FROM books WHERE status = 'ready' AND current_content_version IS NOT NULL ORDER BY id`,
      )
      .all() as { id: string; v: string }[];
    for (const b of books)
      this.safely("planning", b.id, () => {
        const built = this.db
          .prepare(`SELECT 1 FROM term_index_builds WHERE book_id = ? AND content_version = ?`)
          .get(b.id, b.v);
        if (!built) this.planTerms(b.id);
        this.scheduleAll(b.id);
      });
    setImmediate(() => this.runner.wake());
  }

  // ---- Admin --------------------------------------------------------------------------------------

  /** The targets a run would pin for a role now: the live binding with its fallbacks (ING-12). */
  bindingOf(role: Role): PinnedTarget | null {
    const b = this.ai.providers.binding(role);
    if (b)
      return b.enabled
        ? {
            modelId: b.modelId,
            providerId: b.providerId,
            fallbacks: b.fallbacks.map((f) => ({ providerId: f.providerId, modelId: f.modelId })),
          }
        : null;
    // An unbound embed role uses the bundled model (AI-10): that is the binding a run pins.
    return role === "embed" && this.ai.layer.available("embed").ok
      ? { modelId: this.ai.layer.capabilities("embed").id, providerId: null }
      : null;
  }

  /**
   * What approving a waiting job would do: every place its text may go (each role's primary and fallbacks,
   * and whether each is this machine), and a revision over the plan, its estimate and those targets. The
   * admin approves a revision; if anything changed since, approval is refused (ING-12, D27).
   */
  preview(jobId: string): ApprovalPreview {
    const job = this.jobs.get(jobId);
    if (!job) throw new JobError("not_found", "no such job");
    const destinations: Destination[] = [];
    const pins: Record<string, PinnedTarget | null> = {};
    for (const role of Object.keys(job.pinnedBindings) as Role[]) {
      const pin = this.bindingOf(role);
      pins[role] = pin;
      if (!pin) continue;
      for (const [i, t] of [pin, ...(pin.fallbacks ?? [])].entries()) {
        const provider = t.providerId ? (this.ai.providers.get(t.providerId) ?? null) : null;
        destinations.push({
          role,
          fallback: i > 0,
          providerId: t.providerId,
          provider: provider?.name ?? null,
          modelId: t.modelId,
          model: this.ai.catalogue.get(t.modelId)?.model ?? t.modelId,
          local: t.providerId === null || (provider !== null && isLoopback(provider.baseUrl)),
        });
      }
    }
    const revision = createHash("sha256")
      .update(JSON.stringify({ u: job.updatedAt, s: job.state, e: job.estimate, p: pins }))
      .digest("hex")
      .slice(0, 24);
    return { jobId, revision, destinations };
  }

  /** Approves a job, refusing if the reviewed revision is given and no longer current. */
  approve(jobId: string, by: string, ceiling?: number, revision?: string): JobView {
    if (revision !== undefined && this.preview(jobId).revision !== revision)
      throw new JobError("plan_changed", "the plan, its estimate or where it sends text changed since it was shown");
    return this.jobs.approve(jobId, by, ceiling !== undefined ? { ceiling } : {});
  }

  cancel(jobId: string): JobView {
    const j = this.jobs.cancel(jobId, "cancelled by an admin");
    if (!j) throw new JobError("not_found", "no such job");
    return j;
  }

  /** Books with stale or waiting facets, with what refreshing them would cost (ING-43). */
  stale(): {
    bookId: string;
    facet: string;
    state: StatusState;
    reason: string | null;
    staleReasons: string[];
    job: JobView | null;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT book_id, facet, state, reason, stale_reasons FROM facet_status
         WHERE state = 'stale' OR reason = 'awaiting-approval' ORDER BY book_id, facet`,
      )
      .all() as { book_id: string; facet: string; state: StatusState; reason: string | null; stale_reasons: string }[];
    return rows.map((r) => ({
      bookId: r.book_id,
      facet: r.facet,
      state: r.state,
      reason: r.reason,
      staleReasons: JSON.parse(r.stale_reasons) as string[],
      job:
        this.jobs.open(
          r.book_id,
          r.facet === "passages" ? "passages" : EXTRACT,
          r.facet === "passages" ? "" : r.facet,
        ) ?? null,
    }));
  }

  /** Per-run measures (ING-15, ING-26, ING-34): estimate against actual, rejection, verification and lint rates. */
  report(jobId: string): {
    job: JobView;
    events: Record<string, number>;
    verificationRate: number | null;
    rejectionRate: number | null;
    lintHits: number;
    estimateError: number | null;
  } {
    const job = this.jobs.get(jobId);
    if (!job) throw new JobError("not_found", "no such job");
    const rows = this.db
      .prepare(`SELECT kind, rule, COUNT(*) AS n FROM ingestion_events WHERE job_id = ? GROUP BY kind, rule`)
      .all(jobId) as { kind: string; rule: string; n: number }[];
    const events: Record<string, number> = {};
    for (const r of rows) events[`${r.kind}:${r.rule}`] = r.n;
    const count = (k: string): number => rows.filter((r) => r.kind === k).reduce((n, r) => n + r.n, 0);
    const facts = job.runId
      ? (this.db.prepare(`SELECT COUNT(*) AS n FROM facts WHERE run_id = ?`).get(job.runId) as { n: number }).n
      : 0;
    const verified = count("verified");
    const unverified = count("unverified");
    const rejected = count("rejected");
    const high = job.estimate?.money.high ?? 0;
    return {
      job,
      events,
      verificationRate: verified + unverified ? verified / (verified + unverified) : null,
      rejectionRate: facts + rejected ? rejected / (facts + rejected) : null,
      lintHits: count("lint-hit"),
      estimateError: high > 0 && job.state === "succeeded" ? job.actual.micros / 1_000_000 / high : null,
    };
  }

  /**
   * Lint hit rates per facet and pinned extraction binding (ING-36): the provider and model a job pinned
   * for `extract`, so the same model id behind two providers counts apart. Eligible steps are the uncached
   * extraction model steps (registry, passes, speakers) that finished, and those that failed after the
   * lint caught them; judge steps (support checks) never count. `bookIds` limits the cohort (an eval run
   * passes its own books, so its fixtures never mix with a household's library and the reverse). A flagged
   * binding recalls famous books from memory more than the facet accepts; the admin and the eval report
   * show it.
   */
  lintRates(q: { facet?: string; bookIds?: readonly string[] } = {}): {
    facet: string;
    providerId: string | null;
    model: string;
    jobs: number;
    modelSteps: number;
    lintHits: number;
    rate: number;
    threshold: number;
    flagged: boolean;
  }[] {
    const where = [`kind = ?`, `state IN ('succeeded', 'failed')`];
    const args: string[] = [EXTRACT];
    if (q.facet) {
      where.push(`facet = ?`);
      args.push(q.facet);
    }
    if (q.bookIds) {
      where.push(`book_id IN (${q.bookIds.map(() => "?").join(", ") || "NULL"})`);
      args.push(...q.bookIds);
    }
    const jobs = this.db
      .prepare(`SELECT id, facet, pinned_bindings FROM jobs WHERE ${where.join(" AND ")} ORDER BY id`)
      .all(...args) as { id: string; facet: string; pinned_bindings: string }[];
    const stepsOf = this.db.prepare(
      `SELECT COUNT(*) AS n FROM job_steps s WHERE s.job_id = ? AND s.model_step = 1 AND s.cached = 0
         AND s.step_key NOT LIKE 'ver:%' AND s.step_key NOT LIKE 'same:%'
         AND (s.state = 'done' OR (s.state = 'failed' AND EXISTS (
           SELECT 1 FROM ingestion_events e WHERE e.job_id = s.job_id AND e.step_key = s.step_key AND e.kind = 'lint-hit')))`,
    );
    const hitsOf = this.db.prepare(
      `SELECT COUNT(*) AS n FROM ingestion_events WHERE job_id = ? AND kind = 'lint-hit' AND step_key NOT LIKE 'ver:%'`,
    );
    const acc = new Map<
      string,
      { facet: string; providerId: string | null; model: string; jobs: number; steps: number; hits: number }
    >();
    for (const j of jobs) {
      const b = (JSON.parse(j.pinned_bindings) as JobView["pinnedBindings"])["extract"];
      if (!b?.modelId) continue;
      const key = `${j.facet}\u0000${b.providerId ?? ""}\u0000${b.modelId}`;
      const a = acc.get(key) ?? {
        facet: j.facet,
        providerId: b.providerId ?? null,
        model: b.modelId,
        jobs: 0,
        steps: 0,
        hits: 0,
      };
      a.jobs++;
      a.steps += (stepsOf.get(j.id) as { n: number }).n;
      a.hits += (hitsOf.get(j.id) as { n: number }).n;
      acc.set(key, a);
    }
    return [...acc.values()].map((a) => {
      const threshold = this.facets.get(a.facet)?.lintThreshold ?? 0.1;
      const rate = a.steps ? a.hits / a.steps : 0;
      return {
        facet: a.facet,
        providerId: a.providerId,
        model: a.model,
        jobs: a.jobs,
        modelSteps: a.steps,
        lintHits: a.hits,
        rate,
        threshold,
        flagged: rate > threshold,
      };
    });
  }

  /** The registry of a facet's active run: proposals awaiting a decision, and the admin's decisions (ING-29). */
  registry(
    bookId: string,
    facet: string,
  ): {
    runId: string | null;
    proposals: { name: string; kind: string; candidates: string[] }[];
    decisions: { id: string; kind: string; subject: unknown; decidedAt: string; revertedAt: string | null }[];
  } {
    const run =
      this.knowledge.activeRun(bookId, facet) ?? this.knowledge.servingRuns(bookId).find((r) => r.facet === facet);
    const proposals = run
      ? (
          this.db
            .prepare(
              `SELECT entities, evidence FROM registry_events WHERE run_id = ? AND kind = 'proposal' ORDER BY seq`,
            )
            .all(run.id) as {
            entities: string;
            evidence: string;
          }[]
        ).map((r) => {
          const ev = JSON.parse(r.evidence) as { name: string; kind: string };
          return { name: ev.name, kind: ev.kind, candidates: JSON.parse(r.entities) as string[] };
        })
      : [];
    const decisions = (
      this.db
        .prepare(
          `SELECT id, kind, subject, decided_at, reverted_at FROM registry_decisions WHERE book_id = ? AND facet = ? ORDER BY decided_at, id`,
        )
        .all(bookId, facet) as {
        id: string;
        kind: string;
        subject: string;
        decided_at: string;
        reverted_at: string | null;
      }[]
    ).map((r) => ({
      id: r.id,
      kind: r.kind,
      subject: JSON.parse(r.subject) as unknown,
      decidedAt: r.decided_at,
      revertedAt: r.reverted_at,
    }));
    return { runId: run?.id ?? null, proposals, decisions };
  }

  /**
   * Everyone a book's knowledge names who can carry a real-person classification (SRV-44), wherever they
   * come in the book. Unbounded, for the admin's list behind its spoiler warning only.
   */
  people(bookId: string): (EntityClassification & { id: string; name: string; kind: string })[] {
    const kinds = new Set(
      this.facets.all().flatMap((m) => m.entityKinds.filter((k) => k.realPerson).map((k) => k.kind)),
    );
    const v = this.text.view(bookId);
    return this.knowledge
      .source()
      .entities(bookId, v.contentVersion)
      .filter((e) => kinds.has(e.kind))
      .map((e) => ({
        id: e.id,
        name: e.name,
        kind: e.kind,
        realPerson: e.realPerson ?? "living-public",
        policyRole: e.policyRole ?? null,
        ...(e.also ? { also: e.also } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** Records an admin's registry decision and re-materialises the runs that serve (no model call, ING-I6). */
  decide(
    bookId: string,
    facet: string,
    kind: "merge" | "separate",
    subject: Record<string, string>,
    by: string,
  ): string {
    const id = uuid7(this.ids, this.clock.now());
    this.db
      .prepare(
        `INSERT INTO registry_decisions (id, book_id, facet, kind, subject, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, bookId, facet, kind, JSON.stringify(subject), by, this.clock.now().toISOString());
    this.rematerialise(bookId, facet);
    return id;
  }

  /** Reverts a decision (recorded, never deleted) and re-materialises. */
  revert(bookId: string, facet: string, decisionId: string, by: string): boolean {
    const r = this.db
      .prepare(
        `UPDATE registry_decisions SET reverted_at = ?, reverted_by = ? WHERE id = ? AND book_id = ? AND facet = ? AND reverted_at IS NULL`,
      )
      .run(this.clock.now().toISOString(), by, decisionId, bookId, facet);
    if (Number(r.changes) === 0) return false;
    this.rematerialise(bookId, facet);
    return true;
  }

  /** Rebuilds the stored rows of the runs that serve from cached step results (no model call, ING-41). */
  rematerialise(bookId: string, facet: string): void {
    for (const run of this.knowledge.servingRuns(bookId)) {
      if (run.facet !== facet || !run.job_id) continue;
      const job = this.jobs.get(run.job_id);
      if (job) this.extraction.rematerialise(job);
    }
  }

  /**
   * The bulk removal of superseded runs (ING-42, RL6): once a superseded run is past the retention, a
   * consistent backup is taken first, then its rows go. Its step results stay cached.
   */
  async purgeSuperseded(): Promise<number> {
    const before = new Date(this.clock.now().getTime() - this.cfg.supersededRetentionDays * 86_400_000).toISOString();
    const runs = this.db
      .prepare(
        `SELECT id FROM extraction_runs WHERE active = 0 AND state IN ('superseded', 'failed', 'cancelled') AND COALESCE(superseded_at, started_at) <= ?`,
      )
      .all(before) as { id: string }[];
    if (runs.length === 0) return 0;
    const withRows = runs.filter(
      (r) =>
        this.db
          .prepare(`SELECT 1 FROM entities WHERE run_id = ? UNION ALL SELECT 1 FROM facts WHERE run_id = ? LIMIT 1`)
          .get(r.id, r.id) !== undefined,
    );
    if (withRows.length) await this.backup(`purge ${withRows.length} superseded extraction runs`);
    const del = this.db.prepare(`DELETE FROM extraction_runs WHERE id = ?`);
    for (const r of runs) del.run(r.id);
    return runs.length;
  }

  async close(): Promise<void> {
    await this.runner.close();
  }
}

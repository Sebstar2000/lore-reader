// SPDX-License-Identifier: AGPL-3.0-only
// The runner (ING-7, ING-D1): leases a job, fetches each step's input bundle, runs it through the
// executor for the job's kind and submits the raw result. It talks only through the job protocol, so the
// in-process runner here and a worker (ING-8, after Release 1) behave the same; a worker would wrap the
// same operations in HTTP. Book knowledge is written by the server when it accepts a result (ING-I3).
//
// Every call a step makes carries the job's call cap (AI-20) and the lease's spending cap (ING-13), and
// is made with the step's abort signal, so a cancelled job stops at its next call (ING-5). Steps whose
// dependencies are done run in parallel up to `concurrency` (ING-16); the provider layer's per-binding
// gates keep each provider under its own limit (ING-22).
import type { CallContext } from "../ai/types.ts";
import { CallCap, capSizes, isAiError, SpendCap } from "../ai/types.ts";
import type { ProviderLayer } from "../ai/layer.ts";
import type { Logger } from "../log/logger.ts";
import { isJobError, type JobProtocol, type Lease, type LeaseCapabilities, type StepCost } from "./jobs.ts";

export interface ExecContext {
  layer: ProviderLayer;
  /** Spread into every provider call: purpose, book, payer, caps, signal. */
  call: Omit<CallContext, "role">;
  /** Terms the server's hindsight lint found in the first result; name them and regenerate (ING-34). */
  hint?: string[];
  /** The first result, when regenerating (an executor may merge it with the second). */
  previous?: unknown;
}

export interface ExecResult {
  raw: unknown;
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export interface Executor {
  readonly kind: string;
  run(bundle: unknown, ctx: ExecContext): Promise<ExecResult>;
}

export interface RunnerOptions {
  protocol: JobProtocol;
  layer: ProviderLayer;
  log: Logger;
  executors: Executor[];
  holder: string;
  capabilities?: LeaseCapabilities;
  /** Jobs leased at once. */
  jobs?: number;
  /** Steps of one job run at once. */
  concurrency?: number;
  /** Heartbeat interval in milliseconds (a third of the lease is sensible). */
  heartbeatMs: number;
  /** Off by config (ING-7): the runner then never leases. */
  enabled?: boolean;
}

export class Runner {
  private readonly o: RunnerOptions;
  private readonly executors: Map<string, Executor>;
  private readonly active = new Set<Promise<void>>();
  private readonly controllers = new Set<AbortController>();
  private closed = false;
  private pumping = false;
  private release = true;

  constructor(o: RunnerOptions) {
    this.o = o;
    this.executors = new Map(o.executors.map((e) => [e.kind, e]));
  }

  /** Looks for work (called whenever a job is queued). */
  wake(): void {
    if (this.closed || this.o.enabled === false || this.pumping) return;
    this.pumping = true;
    try {
      while (this.active.size < (this.o.jobs ?? 2)) {
        const lease = this.o.protocol.lease(this.o.holder, {
          kinds: [...this.executors.keys()],
          ...this.o.capabilities,
        });
        if (!lease) break;
        const p: Promise<void> = this.runJob(lease).finally(() => {
          this.active.delete(p);
          // A job ending may unblock another (facet dependencies) or free a slot.
          setImmediate(() => this.wake());
        });
        this.active.add(p);
      }
    } catch (e) {
      this.o.log.error("job lease failed", { error: (e as Error).message });
    } finally {
      this.pumping = false;
    }
  }

  /** Resolves when no job is running and none can be leased (tests, shutdown). */
  async idle(): Promise<void> {
    for (;;) {
      this.wake();
      if (this.active.size === 0) return;
      await Promise.all([...this.active]);
      await new Promise((r) => setImmediate(r));
    }
  }

  /**
   * Stops. With `release: false` it is a crash: leases are left to expire and another runner resumes
   * them from their first incomplete step (tests use this; RL4).
   */
  async close(o: { release?: boolean } = {}): Promise<void> {
    this.closed = true;
    this.release = o.release !== false;
    for (const c of this.controllers) c.abort();
    if (o.release === false) return;
    await Promise.allSettled([...this.active]);
  }

  private async runJob(lease: Lease): Promise<void> {
    const p = this.o.protocol;
    const executor = this.executors.get(lease.kind)!;
    const abort = new AbortController();
    this.controllers.add(abort);
    let stop: "cancelled" | "lost" | null = null;
    const halt = (e: unknown): boolean => {
      if (isJobError(e, "cancelled")) stop = "cancelled";
      else if (isJobError(e, "lease_lost")) stop = "lost";
      else return false;
      abort.abort();
      return true;
    };
    const beat = setInterval(() => {
      try {
        p.heartbeat(lease.token);
      } catch (e) {
        if (!halt(e)) this.o.log.warn("heartbeat failed", { jobId: lease.jobId, error: (e as Error).message });
      }
    }, this.o.heartbeatMs);
    beat.unref();
    const estimated = p.get(lease.jobId)?.estimate?.calls.high ?? 0;
    const cap = new CallCap("job", capSizes.job(estimated));
    // The cap counts every call the job has made, across leases (a re-lease does not restart it).
    cap.used = lease.callsMade;
    const spend = new SpendCap(lease.spendingCapMicros, lease.spentMicros);
    const call: Omit<CallContext, "role"> = {
      purpose: lease.kind === "passages" ? "passages" : "extraction",
      purposeRef: lease.jobId,
      bookId: lease.bookId,
      jobId: lease.jobId,
      ...(lease.payerUserId ? { payerUserId: lease.payerUserId } : {}),
      caps: [cap],
      spend: [spend],
      pinned: lease.pinned,
      signal: abort.signal,
    };
    try {
      for (;;) {
        if (this.closed || stop) return;
        const hb = p.heartbeat(lease.token);
        if (hb.done) {
          p.complete(lease.token);
          return;
        }
        if (hb.steps.length === 0) {
          // Nothing runnable and not done: a step failed for good, or the plan is inconsistent.
          p.fail(lease.token, { code: "stalled", message: "no step can run", retryable: false });
          return;
        }
        const batch = hb.steps.slice(0, this.o.concurrency ?? 4);
        const failed = await Promise.all(batch.map((key) => this.runStep(lease, key, executor, call, spend, halt)));
        if (failed.some(Boolean)) return;
      }
    } catch (e) {
      if (!halt(e)) {
        this.o.log.error("job failed in the runner", { jobId: lease.jobId, error: (e as Error).message });
        try {
          p.fail(lease.token, { code: "runner-error", message: (e as Error).message, retryable: true });
        } catch {
          /* the lease is gone */
        }
      }
    } finally {
      clearInterval(beat);
      this.controllers.delete(abort);
      if (this.closed && this.release && !stop) p.release(lease.token);
    }
  }

  /** Runs one step; returns true when the job must stop (failed, cancelled, lease lost). */
  private async runStep(
    lease: Lease,
    key: string,
    executor: Executor,
    call: Omit<CallContext, "role">,
    spend: SpendCap,
    halt: (e: unknown) => boolean,
  ): Promise<boolean> {
    const p = this.o.protocol;
    // This step's own meter beside the job's shared cap: parallel steps settle into the same job total, so
    // a step's cost is what its own calls settled, never a difference of the shared total (M28a review).
    const meter = new SpendCap(Number.POSITIVE_INFINITY);
    const stepCall: Omit<CallContext, "role"> = { ...call, spend: [spend, meter] };
    let charged = 0;
    const unsent = (r: Partial<ExecResult>[]): StepCost => {
      const c = {
        calls: r.reduce((n, x) => n + (x.calls ?? 0), 0),
        tokensIn: r.reduce((n, x) => n + (x.tokensIn ?? 0), 0),
        tokensOut: r.reduce((n, x) => n + (x.tokensOut ?? 0), 0),
        micros: meter.spentMicros - charged,
      };
      charged = meter.spentMicros;
      return c;
    };
    try {
      const inp = p.input(lease.token, key);
      if (inp.cached) return false;
      const first = await executor.run(inp.bundle, { layer: this.o.layer, call: stepCall });
      const r = p.submitStep(lease.token, key, first.raw, unsent([first]));
      if (r.status === "regenerate") {
        const second = await executor.run(inp.bundle, {
          layer: this.o.layer,
          call: stepCall,
          hint: r.hint,
          previous: first.raw,
        });
        p.submitStep(lease.token, key, second.raw, unsent([second]), true);
      }
      return false;
    } catch (e) {
      if (halt(e)) return true;
      // Shutting down aborts calls in flight: that is not the step's failure, and the job is released.
      if (this.closed) return true;
      const code = isAiError(e) ? e.code : isJobError(e) ? e.code : "error";
      const retryable = isAiError(e)
        ? e.transient || e.code === "SchemaInvalid" || e.code === "Truncated"
        : isJobError(e, "validation_failed");
      this.o.log.warn("step failed", { jobId: lease.jobId, step: key, code, error: (e as Error).message });
      try {
        // The costs of a failed attempt still count against the job (ING-15), including a failed
        // regeneration after the first answer was submitted: whatever this step settled and has not reported.
        const r = p.stepFailed(lease.token, key, { code, message: (e as Error).message, retryable }, unsent([]));
        return r.jobFailed;
      } catch (e2) {
        if (halt(e2)) return true;
        throw e2;
      }
    }
  }
}

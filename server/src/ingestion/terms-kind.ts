// SPDX-License-Identifier: AGPL-3.0-only
// Term indexing as a job (ING-1, ING-35): one deterministic step that builds the book's term index for a
// content version, with no AI, at the `readable` tier. It runs through the same protocol as every other
// heavy task, so it is single-runner per book and resumes after a restart. The boundary still builds an
// index on first use if none is stored, so screening never runs on an empty set (B12).
import { termIndexVersion } from "../boundary/terms.ts";
import type { TextView } from "../boundary/view.ts";
import { estimateRun } from "./estimate.ts";
import type { ProviderLayer } from "../ai/layer.ts";
import { hashOf, type Accepted, type JobView, type KindHandler, type Plan, type StepInput } from "./jobs.ts";
import type { Executor } from "./runner.ts";

export const TERMS = "terms";

export class TermsKind implements KindHandler {
  readonly kind = TERMS;
  private readonly d: {
    view: (bookId: string, version: string) => TextView;
    build: (v: TextView) => number;
    layer: ProviderLayer;
  };

  constructor(d: {
    view: (bookId: string, version: string) => TextView;
    build: (v: TextView) => number;
    layer: ProviderLayer;
  }) {
    this.d = d;
  }

  plan(): Plan {
    return {
      steps: [{ key: "build", deps: [], model: false }],
      estimate: estimateRun(this.d.layer, [], { steps: 1, modelSteps: 0, cachedSteps: 0 }),
      roles: [],
    };
  }

  input(job: JobView): StepInput {
    return {
      hash: hashOf(["terms", termIndexVersion, job.bookId, job.contentVersion]),
      compute: () => ({ terms: this.d.build(this.d.view(job.bookId, job.contentVersion)) }),
      cache: false,
    };
  }

  accept(): Accepted {
    return { status: "invalid", message: "the term index is built by the server" };
  }

  apply(): void {}

  complete(): void {}
}

/** The term index has no runner-side work: its one step is computed by the server. */
export const termsExecutor: Executor = {
  kind: TERMS,
  run: () => Promise.reject(new Error("the term index is built by the server")),
};

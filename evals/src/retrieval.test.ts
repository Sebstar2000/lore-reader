// SPDX-License-Identifier: AGPL-3.0-only
// The passage that answers a question reaches the model (BND-35, BND-37), on real books and with no model call:
// `pnpm evals retrieval` prints the misses. The floors sit just under what was measured when they were set, so a
// change that loses passages fails here; raise them with a change that finds more.
import { describe, expect, it } from "vitest";
import { measureRetrieval, scores, summariseRetrieval } from "./retrieval.ts";

describe("answering passages reach the model", { tags: ["deterministic"] }, () => {
  it("for direct questions, follow-ups and a change of subject", { timeout: 120_000 }, async () => {
    const results = await measureRetrieval();
    const share = (group: string): number => {
      const s = scores(results).filter((x) => x.group === group);
      return s.reduce((n, x) => n + x.found, 0) / s.reduce((n, x) => n + x.of, 0);
    };
    const report = summariseRetrieval(results);
    expect(share("direct"), report).toBeGreaterThanOrEqual(0.93);
    expect(share("follow-up"), report).toBeGreaterThanOrEqual(0.95);
    expect(share("new subject"), report).toBeGreaterThanOrEqual(0.92);
  });
});

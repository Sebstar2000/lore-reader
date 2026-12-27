// SPDX-License-Identifier: AGPL-3.0-only
// The extraction cost tool (M16, D21): the offline run measures the real prompts on the flagship fixture
// with no network, and a live run is refused without a budget and a call cap or in CI.
import { describe, expect, it } from "vitest";
import { measureExtraction } from "./extraction.ts";
import { loadProfiles } from "./runtime.ts";

const profile = () => loadProfiles(undefined).get("extraction-estimate")!;

describe("pnpm evals extraction", { tags: ["integration"], timeout: 60000 }, () => {
  it("estimates and measures a narrative run offline, per 100,000 words", async () => {
    const r = await measureExtraction({ fixture: "stevenson-jekyll-hyde", mode: "dry-run", profile: profile() });
    expect(r.actual.state).toBe("succeeded");
    expect(r.words).toBeGreaterThan(20_000);
    expect(r.actual.calls).toBeGreaterThan(0);
    expect(r.actual.calls).toBeLessThanOrEqual(r.estimate.calls[1]);
    // The estimate covers the prompts the pipeline really sends (ING-12). (Its low end assumes a model's
    // volume of facts to check, which the stand-in does not produce, so only the high end is compared.)
    expect(r.actual.tokensIn).toBeLessThanOrEqual(r.estimate.tokensIn[1]);
    expect(r.perPass.map((p) => p.pass).sort()).toEqual([
      "facts",
      "knowledge",
      "registry",
      "same-person",
      "snapshots",
      "speakers",
      "verify:facts",
      "verify:knowledge",
    ]);
    // Verification is priced at the judge's rates, extraction at the chat model's.
    const judge = r.actual.byRole.find((x) => x.role === "judge")!;
    expect(judge.calls).toBeGreaterThan(0);
    const p = profile().judge.prices!;
    expect(judge.usd).toBeCloseTo((judge.tokensIn * p.input + judge.tokensOut * p.output) / 1e6, 3);
    expect(r.actual.byRole.reduce((n, x) => n + x.calls, 0)).toBe(r.actual.calls);
    // Coverage is read through the bounded layer, and the lint rate for the binding is reported.
    expect(r.coverage).toMatchObject({ full: true, failedSteps: 0 });
    expect(r.coverage.sectionsReady).toBe(r.coverage.sections);
    expect(r.coverage.facts).toBeGreaterThan(100);
    expect(r.lint).toHaveLength(1);
    expect(r.lint[0]!.flagged).toBe(false);
  });

  it("has no dry run for a facet without a stand-in, and no replay without the record-time report", async () => {
    await expect(
      measureExtraction({ fixture: "synthetic-story", facet: "ideas", mode: "dry-run", profile: profile() }),
    ).rejects.toThrow(/no scripted stand-in/);
    await expect(measureExtraction({ fixture: "synthetic-story", mode: "replay", profile: profile() })).rejects.toThrow(
      /record it first|record-time report/,
    );
  });

  it("refuses a live run without a budget and a call cap, and in CI", async () => {
    await expect(
      measureExtraction({ fixture: "stevenson-jekyll-hyde", mode: "record", profile: profile(), env: {} }),
    ).rejects.toThrow(/budget and call cap/);
    await expect(
      measureExtraction({
        fixture: "stevenson-jekyll-hyde",
        mode: "record",
        profile: profile(),
        budget: 1,
        maxCalls: 10,
        env: { CI: "true" },
      }),
    ).rejects.toThrow(/refused in CI/);
  });
});

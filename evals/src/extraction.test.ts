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
    // The estimate covers the prompts the pipeline really sends (ING-12).
    expect(r.actual.tokensIn).toBeLessThanOrEqual(r.estimate.tokensIn[1]);
    expect(r.estimate.tokensIn[0]).toBeLessThanOrEqual(r.actual.tokensIn);
    expect(r.perPass.map((p) => p.pass).sort()).toEqual(["facts", "registry", "speakers", "verify:facts"]);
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

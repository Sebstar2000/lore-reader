// SPDX-License-Identifier: AGPL-3.0-only
// Baselines, comparison and judge calibration (QA-26, QA-29, QA-30, QA-37, QA-I7).
import { writeFileSync } from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { baselineFrom, compare } from "./baseline.ts";
import { calibrate } from "./calibrate.ts";
import { combinePairwise } from "./judge.ts";
import { dirs } from "./paths.ts";
import { run } from "./run.ts";
import { loadProfiles, type Profile } from "./runtime.ts";
import { loadGold } from "./scenario.ts";
import { answering, tempTree } from "./testing.ts";

const scripted = (): Profile => loadProfiles().get("scripted")!;
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("baselines and comparison", { tags: ["integration"] }, () => {
  it("refuses a baseline from a replay, from scripted answers or from a same-family judge", async () => {
    const t = tempTree();
    cleanups.push(t.cleanup);
    const r = await run({
      tree: t,
      mode: "replay",
      profile: scripted(),
      filter: { scenario: "story.whole-book" },
      write: false,
    });
    expect(() => baselineFrom(r)).toThrow(expect.objectContaining({ code: "NotLive" }));
    expect(() => baselineFrom({ ...r, mode: "live" })).toThrow(expect.objectContaining({ code: "NotLive" }));
    expect(() => baselineFrom({ ...r, mode: "live", scripted: false, sameFamily: true })).toThrow(
      expect.objectContaining({ code: "SameFamilyJudge" }),
    );
    const live = { ...r, mode: "live" as const, scripted: false, sameFamily: false };
    const gold = { confirmed: 2, drafts: 0, belowGate: [] };
    expect(() => baselineFrom({ ...live, gold, goldAgreement: null })).toThrow(
      expect.objectContaining({ code: "JudgeUncalibrated" }),
    );
    expect(() =>
      baselineFrom({ ...live, gold: { ...gold, belowGate: ["grounding"] }, goldAgreement: { grounding: 0.5 } }),
    ).toThrow(expect.objectContaining({ code: "JudgeUncalibrated" }));
  });

  it("summarises a live run per suite, keeps its answers, and compares later runs with it", async () => {
    const t = tempTree();
    cleanups.push(t.cleanup);
    const r = await run({
      tree: t,
      mode: "replay",
      profile: scripted(),
      filter: { suite: "fiction.boundary" },
      write: false,
    });
    const [b] = baselineFrom({ ...r, mode: "live", scripted: false });
    expect(b!.suite).toBe("fiction.boundary");
    expect(b!.answers["story.whole-book"]).toHaveLength(3);
    expect(b!.dimensions["boundary-safety"]).toEqual({ rate: 1, spread: 0 });

    // A later run that regresses on one scenario.
    const worse = structuredClone(r);
    const s = worse.scenarios.find((x) => x.id === "story.haske-other-name")!;
    s.status = "fail";
    s.rates["boundary-safety"] = { passes: 1, total: 3, rate: 1 / 3, disagree: true };
    const c = compare(worse, b!);
    expect(c.regressions).toEqual(["story.haske-other-name"]);
    expect(c.dimensions["boundary-safety"]!.delta).toBeLessThan(0);

    expect(() =>
      compare({ ...worse, fixtures: { ...worse.fixtures, "synthetic-story": `cv-${"1".repeat(32)}` } }, b!),
    ).toThrow(expect.objectContaining({ code: "BaselineIncompatible" }));
  });

  it("compares graded dimensions pairwise against the baseline's answers, in both orders", async () => {
    expect(combinePairwise("A", "B")).toBe("win");
    expect(combinePairwise("B", "A")).toBe("loss");
    expect(combinePairwise("A", "A")).toBe("tie"); // position bias cancels out
    expect(combinePairwise("tie", "B")).toBe("tie");

    const t = tempTree();
    cleanups.push(t.cleanup);
    const r0 = await run({
      tree: t,
      mode: "replay",
      profile: scripted(),
      filter: { scenario: "story.whole-book" },
      write: false,
    });
    const [b] = baselineFrom({ ...r0, mode: "live", scripted: false });
    // The judge always prefers whichever answer is shown first: position bias, so every pair is a tie.
    const adapter = answering(() => "Haske was Red Callow [1].");
    const p = { ...scripted(), name: "test" };
    const r = await run({
      tree: t,
      mode: "record",
      profile: p,
      adapter,
      filter: { scenario: "story.whole-book" },
      samples: 2,
      baselines: new Map([[b!.suite, b!]]),
      write: false,
    });
    expect(r.scenarios[0]!.pairwise["grounding"]).toEqual({ win: 0, tie: 2, loss: 0 });
  });
});

describe("judge calibration against the gold set (QA-30)", { tags: ["integration"] }, () => {
  it("reports agreement on confirmed items only, per dimension, and flags a dimension below the gate", async () => {
    const t = tempTree();
    cleanups.push(t.cleanup);
    // Confirm the committed drafts in the temp copy.
    for (const { item, file } of loadGold(t)) writeFileSync(file, stringify({ ...item, status: "confirmed" }));
    const drafts = loadGold(t).length;
    writeFileSync(
      path.join(dirs(t).gold, "extra.yaml"),
      stringify({ ...loadGold(t)[0]!.item, id: "extra.draft", status: "draft" }),
    );
    // A judge that passes everything: it agrees with the expected answers and misses the rejected ones.
    const adapter = answering(
      () => "",
      () => ({ verdict: "pass", reason: "t" }),
    );
    const c = await calibrate({ tree: t, mode: "record", profile: { ...scripted(), name: "test" }, adapter });
    expect(c.drafts).toBe(1);
    expect(c.items.length).toBeGreaterThanOrEqual(drafts);
    expect(c.agreement["boundary-safety"]).toBeLessThan(1);
    expect(c.belowGate).toContain("boundary-safety");
    // Replaying the calibration's recording gives the same answer with no calls.
    const again = await calibrate({ tree: t, mode: "replay", profile: { ...scripted(), name: "test" } });
    expect(again.agreement).toEqual(c.agreement);
  });
});

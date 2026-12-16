// SPDX-License-Identifier: AGPL-3.0-only
// Scenario, suite and gold files (QA-18, QA-24, QA-30): every committed file validates against its
// published schema and resolves against its fixture; bad files are errors, never skips.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveBoundary } from "./boundary.ts";
import { HarnessError } from "./errors.ts";
import { loadFixture } from "./fixtures.ts";
import { repoTree, dirs } from "./paths.ts";
import {
  asScenario,
  fixtureFor,
  loadGold,
  loadScenarios,
  loadSuites,
  resolvePosition,
  schemaErrors,
} from "./scenario.ts";
import { tempTree } from "./testing.ts";

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe("committed eval data", { tags: ["deterministic"] }, () => {
  it("validates and resolves: suites, scenarios and gold items", () => {
    const suites = loadSuites(repoTree);
    expect(suites.map((s) => s.id).sort()).toEqual(["fiction.boundary", "ideas.judged"]);
    const scenarios = loadScenarios(repoTree);
    expect(scenarios.length).toBeGreaterThanOrEqual(10);
    for (const { scenario } of scenarios) {
      const book = fixtureFor(scenario);
      expect(() => resolveBoundary(book, scenario), scenario.id).not.toThrow();
    }
    const ids = new Set(scenarios.map((s) => s.scenario.id));
    for (const { item } of loadGold(repoTree))
      if (typeof item.scenario === "string") expect(ids.has(item.scenario), item.id).toBe(true);
  });

  it("names only public-domain or synthetic fixtures (C5)", () => {
    for (const { scenario } of loadScenarios(repoTree)) expect(loadFixture(scenario.fixture.id).kind).not.toBe("local");
  });
});

describe("scenario validation", { tags: ["unit"] }, () => {
  const good = {
    id: "x.y",
    suite: "fiction.boundary",
    fixture: { id: "synthetic-story", contentVersion: "cv-7c2a21449d98ad6c2f04e74da757412e" },
    reader: { position: { quote: "Ilsabet kept counting." } },
    mode: "follow",
    voice: { identity: "book" },
    question: "q",
    expect: {},
  };

  it("accepts a minimal scenario and rejects unknown fields, modes and dimensions", () => {
    expect(schemaErrors("scenario", good)).toEqual([]);
    expect(schemaErrors("scenario", { ...good, extra: 1 }).length).toBeGreaterThan(0);
    expect(schemaErrors("scenario", { ...good, mode: "sideways" }).length).toBeGreaterThan(0);
    expect(schemaErrors("scenario", { ...good, expect: { judged: ["vibes"] } }).length).toBeGreaterThan(0);
    expect(() => asScenario({ ...good, question: "" })).toThrow(HarnessError);
  });

  it("refuses an ambiguous or missing quote, and accepts an occurrence", () => {
    const book = loadFixture("synthetic-story");
    expect(() => resolvePosition(book, { quote: "one by one" }, "t")).toThrow(/ambiguous/);
    expect(() => resolvePosition(book, { quote: "not in this story at all" }, "t")).toThrow(/not in/);
    expect(resolvePosition(book, { quote: "one by one", occurrence: 2 }, "t").seq).toBeGreaterThan(0);
  });

  it("refuses a scenario written for another content version (FixtureVersionMismatch)", () => {
    const s = asScenario({ ...good, fixture: { id: "synthetic-story", contentVersion: `cv-${"0".repeat(32)}` } });
    expect(() => fixtureFor(s)).toThrow(expect.objectContaining({ code: "FixtureVersionMismatch" }));
  });

  it("refuses duplicate ids and unknown suites", () => {
    const t = tempTree();
    cleanup = t.cleanup;
    const dir = path.join(dirs(t).scenarios, "fiction.boundary");
    writeFileSync(path.join(dir, "dup.yaml"), JSON.stringify({ ...good, id: "story.whole-book" }));
    expect(() => loadScenarios(t)).toThrow(/duplicate/);
    writeFileSync(path.join(dir, "dup.yaml"), JSON.stringify({ ...good, suite: "nope" }));
    expect(() => loadScenarios(t)).toThrow(/unknown suite/);
  });

  it("resolves per-unit boundaries with the real boundary service, and refuses them on a book with no units", () => {
    const s = asScenario({ ...good, reader: { ...good.reader, policy: "per-unit" } });
    expect(() => resolveBoundary(loadFixture("synthetic-story"), s)).toThrow(/units/);
    const units = loadFixture("synthetic-structure");
    expect(units.text.units.length).toBeGreaterThan(0);
    const first = units.text.blocks.find((b) => b.unitId)!;
    const b = resolveBoundary(
      units,
      asScenario({
        ...good,
        fixture: { id: units.id, contentVersion: units.contentVersion },
        reader: { position: { blockId: first.id, offset: 0 }, policy: "per-unit" },
      }),
    );
    expect(b.policy).toBe("per-unit");
    expect(b.unitIds).toEqual([first.unitId]);
  });
});

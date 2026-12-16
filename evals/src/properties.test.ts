// SPDX-License-Identifier: AGPL-3.0-only
// Boundary property tests (QA-14, B2 to B6, D03) on every fixture and generated book, under the
// progressive and open policies and all four modes, at sampled points that always include section
// ends, sentinel and alias points, presence points and apparatus blocks. Each planted defect (an
// unbounded read, a straddling block, a later turn in history, apparatus as a source) must make them
// fail. The stand-in boundary and assembly are replaced at M12 and M13; these properties stay.
import { describe, expect, it } from "vitest";
import { fixtureIds, loadFixture } from "./fixtures.ts";
import { samplePoints, violations, type Probe } from "./properties.ts";
import type { Mode, Policy } from "./scenario.ts";

const seed = Number(process.env["TEST_SEED"] ?? 20261213);
const modes: Mode[] = ["follow", "furthest", "whole", "up-to-here"];
const policies: Policy[] = ["progressive", "open"];

describe("boundary properties (QA-14)", { tags: ["deterministic"] }, () => {
  for (const id of fixtureIds()) {
    it(`hold on ${id} at every sampled point, policy and mode`, () => {
      const book = loadFixture(id);
      const points = samplePoints(book, seed, id.startsWith("synthetic") ? 8 : 4);
      const last = book.text.blocks.at(-1)!;
      const frontierLater = { seq: last.seq, offset: last.text.length };
      const failures: string[] = [];
      for (const position of points)
        for (const policy of policies)
          for (const mode of modes) {
            // A frontier at the position, and one further on (the reader went back).
            for (const frontier of [position, frontierLater]) {
              const p: Probe = { position, frontier, mode, policy };
              for (const v of violations(book, p)) failures.push(`${JSON.stringify(p)}: ${v}`);
            }
          }
      if (failures.length) console.error(`TEST_SEED=${seed}`);
      expect(failures.slice(0, 5)).toEqual([]);
    });
  }

  const planted = ["unbounded", "straddle", "later-turn", "apparatus"] as const;
  for (const plant of planted) {
    it(`fail when the context is built with a planted defect: ${plant}`, () => {
      const book = loadFixture(plant === "apparatus" ? "synthetic-apparatus" : "synthetic-basic");
      const points = samplePoints(book, seed, 8);
      const last = book.text.blocks.at(-1)!;
      const found = points.some((position) =>
        [position, { seq: last.seq, offset: last.text.length }].some(
          (frontier) =>
            violations(book, { position, frontier, mode: "follow", policy: "progressive" }, plant).length > 0,
        ),
      );
      expect(found).toBe(true);
    });
  }
});

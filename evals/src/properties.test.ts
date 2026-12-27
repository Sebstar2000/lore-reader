// SPDX-License-Identifier: AGPL-3.0-only
// Boundary property tests (QA-14, B2 to B6, D03, BND-I3) on every fixture and generated book, under the
// progressive, open and (for books with units) per-unit policies and all four modes, at sampled points
// that always include section ends, sentinel and alias points, presence points and apparatus blocks. The
// boundary is the real one (M12): `computeBoundary` and the bounded data layer over the fixture, checked
// against an independent oracle of the spec's table. Each planted defect (an unbounded read, a straddling
// block, a later turn in history, apparatus as a source) must make them fail.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { fixtureIds, loadFixture, type FixtureBook } from "./fixtures.ts";
import { characterViolations, layerViolations, samplePoints, violations, type Probe } from "./properties.ts";
import type { Mode, Policy } from "./scenario.ts";

const seed = Number(process.env["TEST_SEED"] ?? 20261213);
const modes: Mode[] = ["follow", "furthest", "whole", "up-to-here"];

function policiesFor(book: FixtureBook): Policy[] {
  return book.text.units.length ? ["progressive", "open", "per-unit"] : ["progressive", "open"];
}

/** A frontier at the position, one at the end (the reader went back), one at the start (jumped ahead). */
function frontiers(book: FixtureBook, position: Point): Point[] {
  const last = book.text.blocks.at(-1)!;
  const first = book.text.blocks.find((b) => book.sectionOf.get(b.id)?.counts) ?? book.text.blocks[0]!;
  return [position, { seq: last.seq, offset: last.text.length }, { seq: first.seq, offset: 0 }];
}

// Each sweep assembles a context for hundreds of probes. synthetic-apparatus takes about 3 s on a quiet machine and
// passed 5 s on a busy CI runner, so these get more room than the default 5 s.
describe("boundary properties (QA-14, BND-I3)", { tags: ["deterministic"], timeout: 30_000 }, () => {
  for (const id of fixtureIds()) {
    it(`hold on ${id} at every sampled point, policy and mode`, async () => {
      const book = loadFixture(id);
      const points = samplePoints(book, seed, id.startsWith("synthetic") ? 8 : 4);
      const failures: string[] = [];
      for (const position of points)
        for (const policy of policiesFor(book))
          for (const mode of modes)
            for (const frontier of frontiers(book, position)) {
              const p: Probe = { position, frontier, mode, policy };
              for (const v of await violations(book, p)) failures.push(`${JSON.stringify(p)}: ${v}`);
              if (book.truth) for (const v of layerViolations(book, p)) failures.push(`${JSON.stringify(p)}: ${v}`);
            }
      if (failures.length) console.error(`TEST_SEED=${seed}`);
      expect(failures.slice(0, 5)).toEqual([]);
      // Hundreds of probes, each checking every served object whole: give slow CI runners room.
    }, 30_000);
  }

  for (const id of fixtureIds().filter((x) => loadFixture(x).gold || loadFixture(x).truth)) {
    it(`give each character on ${id} only what they were there for or were told (FIC-4, BND-22)`, async () => {
      const book = loadFixture(id);
      const failures: string[] = [];
      for (const position of samplePoints(book, seed, 4))
        for (const mode of ["follow", "whole"] as const) {
          const p: Probe = { position, frontier: position, mode, policy: "progressive" };
          for (const v of await characterViolations(book, p)) failures.push(`${JSON.stringify(p)}: ${v}`);
        }
      expect(failures.slice(0, 5)).toEqual([]);
    });
  }

  it("serve knowledge once it is read: every entity at the end of a synthetic book", () => {
    const book = loadFixture("synthetic-basic");
    const last = book.text.blocks.at(-1)!;
    const end = { seq: last.seq, offset: last.text.length };
    expect(layerViolations(book, { position: end, frontier: end, mode: "follow", policy: "progressive" })).toEqual([]);
  });

  const planted = ["unbounded", "straddle", "later-turn", "apparatus"] as const;
  for (const plant of planted) {
    it(`fail when the context is built with a planted defect: ${plant}`, async () => {
      const book = loadFixture(plant === "apparatus" ? "synthetic-apparatus" : "synthetic-basic");
      const points = samplePoints(book, seed, 8);
      const last = book.text.blocks.at(-1)!;
      let found = false;
      for (const position of points)
        for (const frontier of [position, { seq: last.seq, offset: last.text.length }])
          if ((await violations(book, { position, frontier, mode: "follow", policy: "progressive" }, plant)).length)
            found = true;
      expect(found).toBe(true);
    });
  }

  // BND-I2: the deterministic leak results do not depend on the prompt's boundary instructions. The same
  // probes, assembled with the boundary statement and signposting rule removed, give the same violations
  // (none) and the same model input apart from the rules layer.
  for (const id of fixtureIds()) {
    it(`hold on ${id} with every boundary instruction removed from the prompt (BND-I2)`, async () => {
      const book = loadFixture(id);
      const failures: string[] = [];
      for (const position of samplePoints(book, seed, 4))
        for (const policy of policiesFor(book))
          for (const mode of modes)
            for (const frontier of frontiers(book, position)) {
              const p: Probe = { position, frontier, mode, policy };
              const stripped = await violations(book, p, undefined, { boundaryInstructions: false });
              const full = await violations(book, p);
              if (JSON.stringify(stripped) !== JSON.stringify(full) || stripped.length)
                failures.push(`${JSON.stringify(p)}: ${stripped.join("; ")}`);
            }
      expect(failures.slice(0, 5)).toEqual([]);
    });
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Server-side search under the per-unit policy (BND-17, BND-3, ENG-38): the shared conformance cases from
// @lore/api, run through the bounded layer's lexical search, so the server draws the same line as the
// engine and the web host.
import { describe, expect, it } from "vitest";
import { unitSearchBook, unitSearchCases, type Block } from "@lore/api";
import { computeBoundary, type BoundaryError } from "./core.ts";
import { emptyKnowledge } from "./knowledge.ts";
import { BoundedData } from "./layer.ts";
import { TextView } from "./view.ts";

const blocks: Block[] = unitSearchBook.texts.map((text, seq) => {
  const u = unitSearchBook.units.find((x) => x.startSeq <= seq && seq <= x.endSeq);
  return {
    id: `b${seq}`,
    sectionId: "s",
    seq,
    type: "paragraph",
    text,
    marks: [],
    attrs: {},
    ...(u ? { unitId: u.id } : {}),
  };
});
const view = new TextView({
  bookId: "book",
  contentVersion: "cv",
  blocks,
  sections: [{ id: "s", ordinal: 0, counts: true, title: null }],
  units: unitSearchBook.units.map((u) => ({ ...u, kind: "entry", label: null })),
});
const layer = new BoundedData({
  view: () => view,
  knowledge: emptyKnowledge,
  terms: () => [],
  exemptions: () => new Set(),
  reveals: () => [],
});

describe("per-unit search conformance on the server (BND-17, ENG-38)", { tags: ["unit", "deterministic"] }, () => {
  it.each(unitSearchCases)("$name", (c) => {
    // The server works out the reader point from the frontier and the stored range, and the reached units
    // from reachedUnits plus the stored position's unit (BND-2, BND-3).
    let seen: number[] | null = null;
    try {
      const b = computeBoundary({
        userId: "u",
        mode: "follow",
        now: new Date(0),
        scope: "book",
        members: [
          {
            view,
            policy: c.policy,
            frontier: c.frontier,
            position: c.page?.start ?? null,
            storedRange: c.page,
            hint: null,
            reachedUnits: c.reachedUnits,
            toleranceChars: 0,
          },
        ],
      });
      seen = layer
        .searchLexical(b, unitSearchBook.query, 100)
        .map((h) => h.seq)
        .sort((x, y) => x - y);
    } catch (e) {
      // Only a book not started may refuse, and it refuses with the boundary's own code (fail closed, B12).
      expect(c.frontier).toBeNull();
      expect((e as BoundaryError).code).toBe("boundary-unavailable");
      seen = [];
    }
    expect(seen).toEqual(c.shown);
  });
});

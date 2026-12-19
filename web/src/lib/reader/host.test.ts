// SPDX-License-Identifier: AGPL-3.0-only
import type { Locator, PositionReport } from "@lore/engine";
import { describe, expect, it } from "vitest";
import { caseReaderPoint, eligibleUnitRanges, unitSearchBook, unitSearchCases } from "@lore/api";
import { ReaderPoint } from "./host.ts";

// Locators in one block, ordered by offset.
const at = (offset: number): Locator => ({ blockId: "b", offset });
const point = (frontier: number): ReaderPoint => new ReaderPoint(at(frontier), (l) => l.offset);
const turn = (start: number, end: number): PositionReport =>
  ({ movement: "read", readingSpan: { start: at(start), end: at(end) } }) as PositionReport;
const page = (start: number, end: number): PositionReport["visibleRange"] => ({ start: at(start), end: at(end) });

describe("the reader's local point (WEB-24, SYNC-23, BND-2)", { tags: ["unit"] }, () => {
  it("moves with in-order page turns only", () => {
    const p = point(100);
    expect(p.advance(turn(50, 200))).toBe(true);
    expect(p.frontier).toEqual(at(200));
    // A turn that starts past the point (after a declined jump) moves nothing.
    expect(p.advance(turn(900, 1000))).toBe(false);
    expect(p.frontier).toEqual(at(200));
    // Jumps and reflows carry no span.
    expect(p.advance({ movement: "jump" } as PositionReport)).toBe(false);
  });

  it("bounds search at the page end when reading or re-reading, at the frontier when ahead", () => {
    const p = point(500);
    expect(p.searchContext("progressive", page(450, 600)).boundary).toEqual(at(600));
    expect(p.searchContext("progressive", page(100, 200)).boundary).toEqual(at(200));
    expect(p.searchContext("progressive", page(800, 900)).boundary).toEqual(at(500));
    const ranges = [{ startSeq: 1, endSeq: 2 }];
    expect(p.searchContext("per-unit", page(100, 200), ranges)).toMatchObject({
      boundary: at(200),
      eligible: ranges,
    });
    expect(p.searchContext("progressive", page(100, 200), ranges).eligible).toBeUndefined();
  });

  it("draws the marker only when the reader is ahead of the frontier", () => {
    const p = point(500);
    expect(p.context("progressive", page(450, 600)).boundary).toBeUndefined();
    expect(p.context("progressive", page(100, 200)).boundary).toBeUndefined();
    expect(p.context("progressive", page(800, 900)).boundary).toEqual(at(500));
  });
});

describe("per-unit search conformance in the web host (ENG-38, BND-3)", { tags: ["unit"] }, () => {
  // The shared cases from @lore/api: the host works out the reader point from the frontier and the page,
  // and sends the reached units plus the unit of the stored position (the page's start), never the unit
  // the page ends in.
  const seqOf = (l: Locator): number => Number(l.blockId.slice(1));
  const loc = (p: { seq: number; offset: number }): Locator => ({ blockId: `b${p.seq}`, offset: p.offset });
  const order = (l: Locator): number => seqOf(l) * 1e7 + l.offset;
  it.each(unitSearchCases.filter((c) => c.policy === "per-unit" && c.frontier !== null))("$name", (c) => {
    const p = new ReaderPoint(loc(c.frontier!), order);
    const page = c.page ? { start: loc(c.page.start), end: loc(c.page.end) } : undefined;
    const ctx = p.searchContext(
      "per-unit",
      page,
      eligibleUnitRanges(unitSearchBook.units, c.reachedUnits, c.page ? c.page.start.seq : null),
    );
    const expected = caseReaderPoint(c)!;
    expect(ctx.boundary).toEqual(loc(expected));
    const shown = unitSearchBook.texts
      .map((t, seq) => ({ seq, end: t.indexOf("lamp") + 4 }))
      .filter(({ seq, end }) => {
        const inUnit = unitSearchBook.units.some((u) => u.startSeq <= seq && seq <= u.endSeq);
        return inUnit
          ? ctx.eligible!.some((r) => r.startSeq <= seq && seq <= r.endSeq)
          : order({ blockId: `b${seq}`, offset: end }) <= order(ctx.boundary!);
      })
      .map((x) => x.seq);
    expect(shown).toEqual(c.shown);
  });
});

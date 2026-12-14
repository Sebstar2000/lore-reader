// SPDX-License-Identifier: AGPL-3.0-only
import type { Locator, PositionReport } from "@lore/engine";
import { describe, expect, it } from "vitest";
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
    expect(p.searchContext("per-unit", page(100, 200), () => at(300)).boundary).toEqual(at(300));
  });

  it("draws the marker only when the reader is ahead of the frontier", () => {
    const p = point(500);
    expect(p.context("progressive", page(450, 600)).boundary).toBeUndefined();
    expect(p.context("progressive", page(100, 200)).boundary).toBeUndefined();
    expect(p.context("progressive", page(800, 900)).boundary).toEqual(at(500));
  });
});

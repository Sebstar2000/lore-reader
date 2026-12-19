// SPDX-License-Identifier: AGPL-3.0-only
// When "Mark as read up to here?" is offered (SYNC-24): only after reading ahead, never on a quick jump or on
// small scrolls, at most once per section, and never after "Don't ask again". Positions are numbers in
// reading order (block * 1000 + offset); a screen is 300 units, the book has sections s1 (frontier), s2, s3.
import { describe, expect, it } from "vitest";
import type { PositionReport } from "@lore/engine";
import { MarkReadOffer } from "./mark-offer.ts";

const sectionOf: Record<string, number> = { s1: 1, s2: 2, s3: 3 };
const FRONTIER = 1000;
const SCREEN = 300;
const loc = (n: number) => ({ blockId: `b${Math.floor(n / 1000)}`, offset: n % 1000 });

function world(o: { frontierSection?: number } = {}) {
  let enabled = true;
  let frontier = FRONTIER;
  const shown: PositionReport[] = [];
  const timers: (() => void)[] = [];
  const offer = new MarkReadOffer({
    enabled: () => enabled,
    ahead: (r) => order(r.visibleRange.start) > frontier,
    frontierSection: () => o.frontierSection ?? 1,
    sectionIndex: (id) => sectionOf[id] ?? 0,
    order: (l) => order(l),
    show: (r) => shown.push(r),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => timers.splice(0),
  });
  function order(l: { blockId: string; offset: number }): number {
    return Number(l.blockId.slice(1)) * 1000 + l.offset;
  }
  let at = 0;
  const report = (start: number, movement: PositionReport["movement"], sectionId: string, extra = {}) => {
    const r = {
      locator: loc(start),
      visibleRange: { start: loc(start), end: loc(start + SCREEN) },
      sectionId,
      movement,
      ...(movement === "read" && start > at ? { readingSpan: { start: loc(at), end: loc(start) } } : {}),
      ...extra,
    } as PositionReport;
    at = start;
    offer.position(r);
  };
  return {
    offer,
    shown,
    /** Land at a point with a jump (past the frontier when it is). */
    jump: (to: number, sectionId: string) => report(to, "jump", sectionId, { pastFrontier: to > frontier }),
    /** Move forward by reading: a page turn (one screen) or a scroll of any distance. */
    read: (by: number, sectionId: string) => report(at + by, "read", sectionId),
    stalled: () => offer.stalled(),
    elapse: () => timers.splice(0).forEach((f) => f()),
    setEnabled: (v: boolean) => (enabled = v),
    setFrontier: (v: number) => (frontier = v),
  };
}

describe("the mark-as-read offer", { tags: ["unit"] }, () => {
  it("does not ask when a jump lands ahead; it asks once the reader has turned three pages there", () => {
    const w = world();
    w.jump(30_000, "s3");
    expect(w.shown).toEqual([]);
    w.read(SCREEN, "s3");
    w.read(SCREEN, "s3");
    expect(w.shown).toEqual([]);
    w.read(SCREEN, "s3");
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.sectionId).toBe("s3");
  });

  it("small scrolls add up: many short scrolls count as one screen each time a whole screen is passed", () => {
    const w = world();
    w.jump(30_000, "s3");
    // Nine scrolls of a sixth of a screen are one and a half screens: no offer.
    for (let i = 0; i < 9; i++) w.read(SCREEN / 6, "s3");
    expect(w.shown).toEqual([]);
    // Three whole screens of scrolling in all: the offer.
    for (let i = 0; i < 9; i++) w.read(SCREEN / 6, "s3");
    expect(w.shown).toHaveLength(1);
  });

  it("asks after the reader has stayed ahead a while", () => {
    const w = world();
    w.jump(20_000, "s2");
    w.elapse();
    expect(w.shown).toHaveLength(1);
  });

  it("another jump starts the wait and the count again", () => {
    const w = world();
    w.jump(20_000, "s2");
    w.read(SCREEN, "s2");
    w.read(SCREEN, "s2");
    // A jump to another later section just before the wait runs out: nothing carries over.
    w.jump(30_000, "s3");
    w.read(SCREEN, "s3");
    expect(w.shown).toEqual([]);
    w.read(SCREEN, "s3");
    w.read(SCREEN, "s3");
    expect(w.shown).toHaveLength(1);
  });

  it("never asks for a jump or reading inside the section being read", () => {
    const w = world({ frontierSection: 2 });
    w.jump(20_000, "s2");
    for (let i = 0; i < 5; i++) w.read(SCREEN, "s2");
    w.elapse();
    expect(w.shown).toEqual([]);
  });

  it("cancels when the reader goes back behind the frontier", () => {
    const w = world();
    w.jump(30_000, "s3");
    w.jump(500, "s1");
    w.elapse();
    for (let i = 0; i < 5; i++) w.read(SCREEN / 3, "s1");
    expect(w.shown).toEqual([]);
  });

  it("asks after sustained reading past the frontier that the server did not count, once per section", () => {
    const w = world({ frontierSection: 2 });
    w.setFrontier(20_000);
    w.jump(25_000, "s2");
    // In the frontier's section a jump never starts the count; the server's stalled answer does.
    for (let i = 0; i < 3; i++) w.read(SCREEN, "s2");
    expect(w.shown).toEqual([]);
    w.stalled();
    for (let i = 0; i < 3; i++) w.read(SCREEN, "s2");
    expect(w.shown).toHaveLength(1);
    w.stalled();
    for (let i = 0; i < 5; i++) w.read(SCREEN, "s2");
    w.elapse();
    expect(w.shown).toHaveLength(1);
    w.read(SCREEN, "s3");
    w.stalled();
    w.elapse();
    expect(w.shown).toHaveLength(2);
  });

  it("never asks after Don't ask again", () => {
    const w = world();
    w.setEnabled(false);
    w.jump(30_000, "s3");
    for (let i = 0; i < 5; i++) w.read(SCREEN, "s3");
    w.stalled();
    w.elapse();
    expect(w.shown).toEqual([]);
  });
});

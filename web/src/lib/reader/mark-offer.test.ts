// SPDX-License-Identifier: AGPL-3.0-only
// When "Mark as read up to here?" is offered (SYNC-24): only after reading ahead, never on a quick jump or a
// scroll inside the chapter being read, at most once per section, and never after "Don't ask again".
import { describe, expect, it } from "vitest";
import type { PositionReport } from "@lore/engine";
import { MarkReadOffer } from "./mark-offer.ts";

const sectionOf: Record<string, number> = { s1: 1, s2: 2, s3: 3 };

function world(o: { frontierSection?: number } = {}) {
  let enabled = true;
  let ahead = true;
  const shown: PositionReport[] = [];
  const timers: (() => void)[] = [];
  const offer = new MarkReadOffer({
    enabled: () => enabled,
    ahead: () => ahead,
    frontierSection: () => o.frontierSection ?? 1,
    sectionIndex: (id) => sectionOf[id] ?? 0,
    show: (r) => shown.push(r),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => timers.splice(0),
  });
  return {
    offer,
    shown,
    elapse: () => timers.splice(0).forEach((f) => f()),
    setEnabled: (v: boolean) => (enabled = v),
    setAhead: (v: boolean) => (ahead = v),
  };
}

const at = (sectionId: string, movement: PositionReport["movement"], extra: Partial<PositionReport> = {}) =>
  ({
    locator: { blockId: `${sectionId}-b`, offset: 0 },
    visibleRange: { start: { blockId: `${sectionId}-b`, offset: 0 }, end: { blockId: `${sectionId}-b`, offset: 9 } },
    sectionId,
    movement,
    ...(movement === "read"
      ? { readingSpan: { start: { blockId: "x", offset: 0 }, end: { blockId: "y", offset: 0 } } }
      : {}),
    ...extra,
  }) as PositionReport;

describe("the mark-as-read offer", { tags: ["unit"] }, () => {
  it("does not ask the moment a jump lands ahead; it asks once the reader turns a few pages there", () => {
    const w = world();
    w.offer.position(at("s3", "jump", { pastFrontier: true }));
    expect(w.shown).toEqual([]);
    for (let i = 1; i < MarkReadOffer.turns; i++) w.offer.position(at("s3", "read"));
    expect(w.shown).toEqual([]);
    w.offer.position(at("s3", "read"));
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.sectionId).toBe("s3");
  });

  it("asks after the reader has stayed ahead a while", () => {
    const w = world();
    w.offer.position(at("s2", "jump", { pastFrontier: true }));
    w.elapse();
    expect(w.shown).toHaveLength(1);
  });

  it("never asks for a jump or a scroll inside the section being read", () => {
    const w = world({ frontierSection: 2 });
    w.offer.position(at("s2", "jump", { pastFrontier: true }));
    for (let i = 0; i < 5; i++) w.offer.position(at("s2", "read"));
    w.elapse();
    expect(w.shown).toEqual([]);
  });

  it("cancels when the reader goes back behind the frontier", () => {
    const w = world();
    w.offer.position(at("s3", "jump", { pastFrontier: true }));
    w.setAhead(false);
    w.offer.position(at("s1", "jump", { jumpSource: "back" }));
    w.setAhead(true);
    w.elapse();
    for (let i = 0; i < 5; i++) w.offer.position(at("s1", "read"));
    expect(w.shown).toEqual([]);
  });

  it("asks after sustained reading past the frontier, once per section", () => {
    const w = world();
    w.offer.position(at("s2", "read"));
    w.offer.stalled();
    for (let i = 0; i < MarkReadOffer.turns; i++) w.offer.position(at("s2", "read"));
    expect(w.shown).toHaveLength(1);
    w.offer.stalled();
    for (let i = 0; i < 5; i++) w.offer.position(at("s2", "read"));
    w.elapse();
    expect(w.shown).toHaveLength(1);
    w.offer.position(at("s3", "read"));
    w.offer.stalled();
    w.elapse();
    expect(w.shown).toHaveLength(2);
  });

  it("never asks after Don't ask again", () => {
    const w = world();
    w.setEnabled(false);
    w.offer.position(at("s3", "jump", { pastFrontier: true }));
    for (let i = 0; i < 5; i++) w.offer.position(at("s3", "read"));
    w.offer.stalled();
    w.elapse();
    expect(w.shown).toEqual([]);
  });
});

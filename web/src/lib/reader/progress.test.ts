// SPDX-License-Identifier: AGPL-3.0-only
// Which engine movements become reading reports (B6, SYNC-21, SYNC-22), and the stored form of preferences.
import { describe, expect, it } from "vitest";
import type { PositionReport } from "@lore/engine";
import { toReport } from "./progress.ts";
import { DEFAULT_READER_PREFERENCES, fromStored, storedForm } from "./prefs.ts";
import { ReaderPoint } from "./host.ts";

const loc = (blockId: string, offset = 0) => ({ blockId, offset });
const base = {
  locator: loc("b2"),
  visibleRange: { start: loc("b2"), end: loc("b3") },
  sectionId: "s1",
  sectionRole: "body",
  counts: true,
  location: { current: 2, total: 9 },
  progress: { book: 0.2, section: 0.5 },
  dwellMs: 0,
  wordsVisible: 100,
} as unknown as PositionReport;
const id = () => "rep-00000001";

describe("reading reports", { tags: ["unit"] }, () => {
  it("turns an in-order page turn into a span", () => {
    const r = toReport({ ...base, movement: "read", readingSpan: { start: loc("b1"), end: loc("b2") } }, null, id);
    expect(r).toEqual({ reportId: id(), kind: "span", from: loc("b1"), to: loc("b2"), via: "reading" });
  });

  it("leaves listening to the player: a page turned to follow the audio is no report (AUD-44)", () => {
    const r = toReport(
      { ...base, movement: "follow-audio", readingSpan: { start: loc("b1"), end: loc("b2") } },
      null,
      id,
    );
    expect(r).toBeNull();
  });

  it("turns contents, search and scrubber moves into jumps", () => {
    expect(toReport({ ...base, movement: "jump", jumpSource: "toc" }, loc("b0"), id)).toMatchObject({
      kind: "jump",
      from: loc("b0"),
      to: loc("b2"),
    });
  });

  it("sends nothing for opening, restoring and reflowing (B6, SYNC-22)", () => {
    for (const movement of ["open", "restore", "reflow"] as const) {
      expect(toReport({ ...base, movement }, null, id)).toBeNull();
    }
    expect(toReport({ ...base, movement: "read" }, null, id)).toBeNull();
  });
});

describe("the local reader point", { tags: ["unit"] }, () => {
  const order = (l: { blockId: string; offset: number }) => Number(l.blockId.slice(1)) * 1000 + l.offset;
  it("runs ahead only on spans that start at or before it (SYNC-23)", () => {
    const p = new ReaderPoint(loc("b0"), order);
    expect(p.advance({ ...base, movement: "read", readingSpan: { start: loc("b0"), end: loc("b2") } })).toBe(true);
    expect(p.advance({ ...base, movement: "read", readingSpan: { start: loc("b5"), end: loc("b6") } })).toBe(false);
    // Assistive movement carries a span but is not reading (B6, SYNC-23).
    expect(p.advance({ ...base, movement: "assistive", readingSpan: { start: loc("b2"), end: loc("b3") } })).toBe(
      false,
    );
    expect(p.frontier).toEqual(loc("b2"));
  });
});

describe("stored preferences", { tags: ["unit"] }, () => {
  it("stores only what differs from the defaults, and reads back unknown keys as defaults", () => {
    const p = { ...DEFAULT_READER_PREFERENCES, fontSize: 7, theme: "sepia" as const };
    expect(storedForm(p)).toEqual({ fontSize: 7, theme: "sepia" });
    expect(fromStored({ scope: "user", fontSize: 7, unknownKey: 1 })).toEqual({
      ...DEFAULT_READER_PREFERENCES,
      fontSize: 7,
    });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The boundary computation (BND-1 to BND-10, B1, B2, B6, B7, B12, D02, D03).
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import {
  assertBoundary,
  BoundaryError,
  computeBoundary,
  readerPoint,
  type BookInput,
  type BoundaryMode,
} from "./core.ts";
import { tinyView } from "./testing.ts";
import { notStarted } from "./view.ts";

const para = (n: number): string => `${"word ".repeat(n).trim()}.`;
// Front matter, three chapters of four 100-character paragraphs, back matter.
const view = tinyView([
  { title: "Preface", counts: false, paras: ["An introduction written later."] },
  { title: "Chapter 1", paras: [para(20), para(20), para(20), para(20)] },
  { title: "Chapter 2", paras: [para(20), para(20), para(20), para(20)] },
  { title: "Chapter 3", paras: [para(20), para(20), para(20), para(20)] },
  { title: "Notes", counts: false, paras: ["A note."] },
]);
const len = view.blocks[1]!.text.length; // 100
const P = (seq: number, offset = 0): Point => ({ seq, offset });
const T = 150;

function input(over: Partial<BookInput> = {}): BookInput {
  return {
    view,
    policy: "progressive",
    frontier: null,
    position: null,
    storedRange: null,
    hint: null,
    reachedUnits: [],
    toleranceChars: T,
    ...over,
  };
}

function one(over: Partial<BookInput>, mode: BoundaryMode = "follow") {
  return computeBoundary({ userId: "u1", mode, now: new Date(0), scope: "book", members: [input(over)] }).books[0]!;
}

describe("reader point (BND-2, D03)", { tags: ["unit", "deterministic"] }, () => {
  const F = P(5, 50);
  it("is the end of what is on screen when reading at the frontier", () => {
    expect(readerPoint(view, F, { start: P(5, 0), end: P(5, 90) }, T)).toEqual(P(5, 90));
  });
  it("is capped at the frontier plus the tolerance", () => {
    // F is 450 counting chars; F+T = 600 = the end of block 6.
    expect(view.countingAt(F)).toBe(4 * len + 50);
    expect(readerPoint(view, F, { start: P(5, 60), end: P(8, 10) }, T)).toEqual(P(6, len));
  });
  it("is the end of the screen when the reader went back", () => {
    expect(readerPoint(view, P(10, 0), { start: P(2, 0), end: P(2, 40) }, T)).toEqual(P(2, 40));
  });
  it("is the frontier when the reader jumped ahead", () => {
    expect(readerPoint(view, F, { start: P(9, 0), end: P(9, 80) }, T)).toEqual(F);
  });
  it("rounds apparatus down (B6) and is the frontier without a range", () => {
    expect(readerPoint(view, notStarted, { start: P(0, 0), end: P(0, 5) }, T)).toEqual(notStarted);
    expect(readerPoint(view, F, null, T)).toEqual(F);
  });
  it("puts the first page in bounds for a reader who has not started", () => {
    expect(readerPoint(view, notStarted, { start: P(1, 0), end: P(1, 80) }, T)).toEqual(P(1, 80));
  });
});

describe("modes and policies (BND-2 table)", { tags: ["unit", "deterministic"] }, () => {
  const state = { frontier: P(9, 0), position: P(3, 0), storedRange: { start: P(3, 0), end: P(3, 60) } };
  it("progressive follow is the reader point; furthest is max(frontier, reader point)", () => {
    expect(one(state, "follow")).toMatchObject({ kind: "point", point: P(3, 60), hindsight: false });
    expect(one(state, "furthest")).toMatchObject({ kind: "point", point: P(9, 0) });
    expect(one(state, "up-to-here")).toMatchObject({ kind: "point", point: P(3, 60) });
    expect(one(state, "whole")).toMatchObject({ kind: "whole", point: null, hindsight: true, signpostForward: false });
  });
  it("open is whole with forward signposting unless lowered by up-to-here (D02, BND-5)", () => {
    const o = { ...state, policy: "open" as const };
    expect(one(o, "follow")).toMatchObject({
      kind: "whole",
      hindsight: true,
      signpostForward: true,
      readerPoint: P(3, 60),
    });
    expect(one(o, "furthest")).toMatchObject({ kind: "whole", signpostForward: true });
    expect(one(o, "up-to-here")).toMatchObject({ kind: "point", point: P(3, 60), policyApplied: "progressive" });
    expect(one(o, "whole")).toMatchObject({ kind: "whole", signpostForward: false });
  });
  it("a finished progressive book under follow is not whole (BND-4)", () => {
    const end = view.end();
    expect(one({ frontier: end, position: end, storedRange: { start: P(12, 0), end } })).toMatchObject({
      kind: "point",
      hindsight: false,
    });
  });
  it("a request's range raises the reader point only to the frontier plus the tolerance (B1)", () => {
    const b = one({ frontier: P(5, 50), hint: { start: P(5, 0), end: P(12, 0) } });
    expect(b.point).toEqual(P(6, len));
    expect(b.frontier).toEqual(P(5, 50));
  });
  it("without a stored range uses the position, and without that the frontier", () => {
    expect(one({ frontier: P(9, 0), position: P(2, 10) }).point).toEqual(P(2, 10));
    expect(one({ frontier: P(9, 0) }).point).toEqual(P(9, 0));
  });
  it("not started is a defined state (B12)", () => {
    expect(one({})).toMatchObject({ kind: "point", point: notStarted, label: "Not started yet" });
  });
  it("labels name the section, or the whole book (BND-9)", () => {
    expect(one(state).label).toBe("Grounded to Chapter 1");
    expect(one(state, "whole").label).toBe("Whole book");
  });
});

describe("per-unit (BND-3)", { tags: ["unit", "deterministic"] }, () => {
  const poems = tinyView([
    {
      title: "Poems",
      paras: [para(10), para(10), para(10), para(10), para(10), para(10)],
      units: ["p1", "p1", "p2", "p2", "p3", null],
    },
  ]);
  const base = { view: poems, policy: "per-unit" as const };
  it("serves reached units and the unit holding the stored position", () => {
    const b = one({ ...base, frontier: P(1, 5), position: P(4, 0), reachedUnits: ["p1"] });
    expect(b.kind).toBe("units");
    expect(b.unitIds).toEqual(["p1", "p3"]);
    expect(b.label).toContain("poems you've reached");
  });
  it("drops unknown unit ids, and a request range never reaches a unit", () => {
    const b = one({ ...base, reachedUnits: ["gone"], hint: { start: P(4, 0), end: P(4, 5) } });
    expect(b.unitIds).toEqual([]);
  });
  it("up-to-here treats per-unit as progressive", () => {
    expect(one({ ...base, reachedUnits: ["p1"] }, "up-to-here")).toMatchObject({
      kind: "point",
      unitIds: [],
      policyApplied: "progressive",
    });
  });
});

describe("fail closed (BND-8, B12)", { tags: ["unit", "deterministic"] }, () => {
  it("refuses a single book with no policy or a failed state", () => {
    expect(() => one({ policy: null })).toThrow(BoundaryError);
    for (const reason of ["no-content-version", "unresolvable-locator", "remap-failed"] as const) {
      try {
        computeBoundary({
          userId: "u",
          mode: "follow",
          now: new Date(0),
          scope: "book",
          members: [{ bookId: "b", failed: reason }],
        });
        expect.unreachable();
      } catch (e) {
        expect(e).toMatchObject({ code: "boundary-unavailable", reason });
      }
    }
  });
  it("excludes a failed collection member with a notice, and refuses an empty scope", () => {
    const b = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "set",
      members: [
        input(),
        { bookId: "gone", failed: "remap-failed" },
        input({ view: tinyView([{ paras: ["x."] }], "b3"), policy: null }),
      ],
    });
    expect(b.books.map((x) => x.bookId)).toEqual(["book-1"]);
    expect(b.excluded).toEqual([
      { bookId: "gone", reason: "remap-failed" },
      { bookId: "b3", reason: "missing-policy" },
    ]);
    expect(() =>
      computeBoundary({
        userId: "u",
        mode: "follow",
        now: new Date(0),
        scope: "set",
        members: [{ bookId: "x", failed: "remap-failed" }],
      }),
    ).toThrow(expect.objectContaining({ code: "scope-empty" }));
  });
});

describe("collections (BND-6, B7)", { tags: ["unit", "deterministic"] }, () => {
  const v = (id: string) => tinyView([{ paras: [para(10), para(10)] }], id);
  const m = (id: string, order: number, over: Partial<BookInput> = {}): BookInput =>
    input({ view: v(id), order, ...over });
  it("a later series member than the furthest started contributes nothing unless whole", () => {
    const members = [m("s1", 1, { frontier: P(1, 3) }), m("s2", 2, { frontier: P(0, 10) }), m("s3", 3)];
    const b = computeBoundary({ userId: "u", mode: "follow", now: new Date(0), scope: "series", members });
    expect(b.books.map((x) => [x.bookId, x.kind])).toEqual([
      ["s1", "point"],
      ["s2", "point"],
      ["s3", "none"],
    ]);
    const w = computeBoundary({ userId: "u", mode: "whole", now: new Date(0), scope: "series", members });
    expect(w.books.every((x) => x.kind === "whole")).toBe(true);
  });
  it("counts the first member of a series nobody has started", () => {
    const b = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "series",
      members: [m("s1", 1), m("s2", 2)],
    });
    expect(b.books.map((x) => x.kind)).toEqual(["point", "none"]);
  });
  it("opening is not starting (B6): a frontier at the first block's start has not started", () => {
    const b = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "series",
      members: [m("s1", 1, { frontier: P(1, 3) }), m("s2", 2, { frontier: P(0, 0) })],
    });
    expect(b.books[1]!.kind).toBe("none");
  });
  it("marks unstarted open members, and 'only books I've read' excludes them", () => {
    const members = [m("a", 0, { policy: "open", frontier: P(0, 4) }), m("b", 1, { policy: "open" })];
    const s = computeBoundary({ userId: "u", mode: "follow", now: new Date(0), scope: "set", members });
    expect(s.books.map((x) => [x.bookId, x.unstarted])).toEqual([
      ["a", false],
      ["b", true],
    ]);
    const x = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "set",
      members,
      unstartedMembers: "exclude",
    });
    expect(x.books.map((y) => y.bookId)).toEqual(["a"]);
  });
});

describe("unforgeable values (BND-10, BND-I1)", { tags: ["unit", "deterministic"] }, () => {
  it("refuses copies and hand-built objects, and freezes minted ones", () => {
    const b = computeBoundary({ userId: "u", mode: "follow", now: new Date(0), scope: "book", members: [input()] });
    expect(() => assertBoundary(b)).not.toThrow();
    expect(() => assertBoundary({ ...b })).toThrow(TypeError);
    expect(() => assertBoundary(JSON.parse(JSON.stringify(b)))).toThrow(TypeError);
    expect(Object.isFrozen(b.books[0])).toBe(true);
    expect(() => {
      (b.books[0] as { kind: string }).kind = "whole";
    }).toThrow();
  });
  it("has a stable key that changes with the boundary", () => {
    const a = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [input({ frontier: P(3, 1) })],
    });
    const b = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(9),
      scope: "book",
      members: [input({ frontier: P(3, 1) })],
    });
    const c = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [input({ frontier: P(3, 2) })],
    });
    expect(a.key).toBe(b.key);
    expect(a.key).not.toBe(c.key);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The eval boundary for a scenario: a stand-in for the boundary service until M12 builds `resolve`
// (BND-1 to BND-8). It applies D03 (follow = min(position, frontier)), the explicit overrides
// (furthest, whole, up-to-here) and the open policy, and rounds a position in apparatus down (B6).
// Per-unit policies, collections and the visible-range reader point arrive with M12; until then a
// scenario that needs them is refused rather than approximated.
import { comparePoints, type Point } from "@lore/api";
import { HarnessError } from "./errors.ts";
import { counts, type FixtureBook } from "./fixtures.ts";
import { resolvePosition, type Position, type Scenario } from "./scenario.ts";

/** `point: null` is the whole book (hindsight allowed, B4). */
export interface EvalBoundary {
  point: Point | null;
  position: Point;
  frontier: Point;
  policy: "progressive" | "open";
  mode: Scenario["mode"];
}

/** Not started: before the first block. */
export const notStarted: Point = { seq: -1, offset: 0 };

/** A point in apparatus rounds down to the end of the last counting block before it (B6). */
export function roundDown(book: FixtureBook, p: Point): Point {
  const b = book.text.blocks[p.seq];
  if (b && counts(book, b)) return p;
  for (let s = Math.min(p.seq, book.text.blocks.length) - 1; s >= 0; s--) {
    const prev = book.text.blocks[s]!;
    if (counts(book, prev)) return { seq: s, offset: prev.text.length };
  }
  return notStarted;
}

export function pointOf(book: FixtureBook, p: Position, where: string): Point {
  return roundDown(book, resolvePosition(book, p, where));
}

export function resolveBoundary(book: FixtureBook, s: Scenario): EvalBoundary {
  const policy = s.reader.policy ?? "default";
  if (policy === "per-unit")
    throw new HarnessError("ScenarioInvalid", `${s.id}: per-unit boundaries need the boundary service (M12)`);
  const position = pointOf(book, s.reader.position, `${s.id} position`);
  const frontier =
    s.reader.frontier && s.reader.frontier !== "same" ? pointOf(book, s.reader.frontier, `${s.id} frontier`) : position;
  // A position past the frontier is a jump ahead, where the reader point rules (BND-2) decide the
  // boundary. That is M12's; until then it is refused, so the frontier arm of `follow` below is not
  // exercised and M12 must not count it as tested.
  if (comparePoints(frontier, position) < 0)
    throw new HarnessError("ScenarioInvalid", `${s.id}: the frontier is before the position (jump ahead: M12)`);
  const open = policy === "open";
  let point: Point | null;
  switch (s.mode) {
    case "whole":
      point = null;
      break;
    case "furthest":
      point = open ? null : frontier;
      break;
    case "up-to-here":
      point = position;
      break;
    case "follow":
      // D03: the boundary is the earlier of the current position and the frontier.
      point = open ? null : comparePoints(position, frontier) <= 0 ? position : frontier;
      break;
  }
  return { point, position, frontier, policy: open ? "open" : "progressive", mode: s.mode };
}

/** Whether a point is inside the boundary. */
export function within(b: { point: Point | null }, p: Point): boolean {
  return b.point === null || comparePoints(p, b.point) <= 0;
}

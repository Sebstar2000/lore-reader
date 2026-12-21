// SPDX-License-Identifier: MPL-2.0
// Search under the per-unit policy (ENG-38, BND-3, BND-17), shared by the engine, the web host and the
// server so all three draw the same line. Under `per-unit`, a place inside a unit is in bounds when the
// unit is reached (in the reading state's reached units, or holding the reader point); a place outside
// every unit follows the point, as under `progressive`. So a later unit the reader has read is searched in
// full, and an earlier one they skipped is not.

/** A unit as search needs it: its block range. */
export interface UnitSpan {
  id: string;
  startSeq: number;
  endSeq: number;
}

/** A block range, inclusive. */
export interface SeqRange {
  startSeq: number;
  endSeq: number;
}

/**
 * The unit ranges searchable under per-unit (BND-3): every reached unit, and the unit holding the reader's
 * stored position (the start of the page their device last reported, as the server keeps it). Never the
 * unit holding the reader point or the end of the page on screen: a page that ends just inside the next
 * unit does not open it. Units the reader has not reached are not eligible, wherever they sit.
 */
export function eligibleUnitRanges(
  units: readonly UnitSpan[],
  reachedUnits: readonly string[],
  positionSeq: number | null,
): SeqRange[] {
  const reached = new Set(reachedUnits);
  return units
    .filter((u) => reached.has(u.id) || (positionSeq !== null && u.startSeq <= positionSeq && positionSeq <= u.endSeq))
    .map((u) => ({ startSeq: u.startSeq, endSeq: u.endSeq }));
}

/** A place in the conformance book: a block and an offset in it. */
export interface CasePoint {
  seq: number;
  offset: number;
}

/**
 * A conformance case: a reading state and the blocks whose match a bounded search shows. The reader point
 * is worked out by each host from the frontier and the page on screen (BND-2): the page's end when the
 * page starts at or before the frontier, else the frontier. The stored position is the page's start.
 */
export interface UnitSearchCase {
  name: string;
  policy: "progressive" | "per-unit";
  /** What the reader has read; null when nothing is (fails closed). */
  frontier: CasePoint | null;
  /** The page last reported, which is also the stored position's range; null for none. */
  page: { start: CasePoint; end: CasePoint } | null;
  reachedUnits: string[];
  /** Blocks whose match is shown without revealing later matches. */
  shown: number[];
}

/**
 * The book every case searches: each block holds the word "lamp" once, never at its start. Blocks 0 and 7
 * lie outside every unit; units u1 to u3 hold blocks 1-2, 3-4 and 5-6.
 */
export const unitSearchBook: { texts: string[]; units: UnitSpan[]; query: string } = {
  texts: [
    "A preface beside the lamp.",
    "The first piece lights a lamp.",
    "The lamp burns low in the first piece.",
    "The second piece carries a lamp.",
    "The lamp goes out in the second piece.",
    "The third piece finds the lamp.",
    "The lamp is mended in the third piece.",
    "An afterword about the lamp.",
  ],
  units: [
    { id: "u1", startSeq: 1, endSeq: 2 },
    { id: "u2", startSeq: 3, endSeq: 4 },
    { id: "u3", startSeq: 5, endSeq: 6 },
  ],
  query: "lamp",
};

/** The end of a block of the conformance book. */
const endOf = (seq: number): CasePoint => ({ seq, offset: unitSearchBook.texts[seq]!.length });
const pageOf = (seq: number, end: CasePoint = endOf(seq)) => ({ start: { seq, offset: 0 }, end });

export const unitSearchCases: UnitSearchCase[] = [
  {
    name: "reading the first unit searches the preface and that whole unit",
    policy: "per-unit",
    frontier: endOf(1),
    page: pageOf(1),
    reachedUnits: [],
    shown: [0, 1, 2],
  },
  {
    name: "a jump into the third unit searches it and the reached first unit, not the skipped second",
    policy: "per-unit",
    frontier: endOf(5),
    page: pageOf(5),
    reachedUnits: ["u1"],
    shown: [0, 1, 2, 5, 6],
  },
  {
    name: "going back to the first unit keeps the reached third unit searchable",
    policy: "per-unit",
    frontier: endOf(5),
    page: pageOf(1),
    reachedUnits: ["u1", "u3"],
    shown: [0, 1, 2, 5, 6],
  },
  {
    name: "text after the units follows the point",
    policy: "per-unit",
    frontier: endOf(7),
    page: pageOf(7),
    reachedUnits: ["u1", "u2", "u3"],
    shown: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    name: "progressive ignores units",
    policy: "progressive",
    frontier: endOf(4),
    page: pageOf(4),
    reachedUnits: ["u3"],
    shown: [0, 1, 2, 3, 4],
  },
  {
    name: "a book not started shows nothing",
    policy: "per-unit",
    frontier: null,
    page: null,
    reachedUnits: [],
    shown: [],
  },
  {
    name: "a page that ends just inside the next unit does not open it",
    policy: "per-unit",
    frontier: { seq: 3, offset: 5 },
    page: { start: { seq: 2, offset: 0 }, end: { seq: 3, offset: 5 } },
    reachedUnits: ["u1"],
    shown: [0, 1, 2],
  },
  {
    name: "a point at offset zero at the very start still keeps the reached units",
    policy: "per-unit",
    frontier: { seq: 0, offset: 0 },
    page: null,
    reachedUnits: ["u3"],
    shown: [5, 6],
  },
  {
    name: "outside units a point part-way through a block hides a match after it",
    policy: "per-unit",
    frontier: { seq: 7, offset: 5 },
    page: pageOf(7, { seq: 7, offset: 5 }),
    reachedUnits: ["u1", "u2", "u3"],
    shown: [0, 1, 2, 3, 4, 5, 6],
  },
  {
    name: "a jump ahead of the frontier opens the unit of the stored position, the point stays at the frontier",
    policy: "per-unit",
    frontier: endOf(1),
    page: pageOf(5),
    reachedUnits: [],
    shown: [0, 5, 6],
  },
];

/** The reader point a host works out for a case (BND-2), for tests of what the engine does with it. */
export function caseReaderPoint(c: UnitSearchCase): CasePoint | null {
  if (!c.frontier) return null;
  if (!c.page) return c.frontier;
  const before =
    c.page.start.seq < c.frontier.seq ||
    (c.page.start.seq === c.frontier.seq && c.page.start.offset <= c.frontier.offset);
  return before ? c.page.end : c.frontier;
}

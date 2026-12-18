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
 * The unit ranges searchable under per-unit (BND-3): every reached unit, and the unit holding the reader
 * point. Units the reader has not reached are not eligible, wherever they sit.
 */
export function eligibleUnitRanges(
  units: readonly UnitSpan[],
  reachedUnits: readonly string[],
  pointSeq: number | null,
): SeqRange[] {
  const reached = new Set(reachedUnits);
  return units
    .filter((u) => reached.has(u.id) || (pointSeq !== null && u.startSeq <= pointSeq && pointSeq <= u.endSeq))
    .map((u) => ({ startSeq: u.startSeq, endSeq: u.endSeq }));
}

/** A conformance case: a small book, a reading state and the blocks whose matches a bounded search shows. */
export interface UnitSearchCase {
  name: string;
  policy: "progressive" | "per-unit";
  /** The reader point, at the end of this block; null for none (fails closed). */
  pointSeq: number | null;
  reachedUnits: string[];
  /** Blocks whose match is shown without revealing later matches. */
  visible: number[];
}

/**
 * The book every case searches: each block holds the word "lamp" once. Blocks 0 and 7 lie outside every
 * unit; units u1 to u3 hold blocks 1-2, 3-4 and 5-6.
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

export const unitSearchCases: UnitSearchCase[] = [
  {
    name: "reading the first unit searches the preface and that whole unit",
    policy: "per-unit",
    pointSeq: 1,
    reachedUnits: [],
    visible: [0, 1, 2],
  },
  {
    name: "a jump into the third unit searches it and the reached first unit, not the skipped second",
    policy: "per-unit",
    pointSeq: 5,
    reachedUnits: ["u1"],
    visible: [0, 1, 2, 5, 6],
  },
  {
    name: "going back to the first unit keeps the reached third unit searchable",
    policy: "per-unit",
    pointSeq: 1,
    reachedUnits: ["u1", "u3"],
    visible: [0, 1, 2, 5, 6],
  },
  {
    name: "text after the units follows the point",
    policy: "per-unit",
    pointSeq: 7,
    reachedUnits: ["u1", "u2", "u3"],
    visible: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    name: "progressive ignores units",
    policy: "progressive",
    pointSeq: 4,
    reachedUnits: ["u3"],
    visible: [0, 1, 2, 3, 4],
  },
  {
    name: "a book not started shows nothing",
    policy: "per-unit",
    pointSeq: null,
    reachedUnits: [],
    visible: [],
  },
];

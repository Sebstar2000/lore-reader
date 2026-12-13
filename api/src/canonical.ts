// SPDX-License-Identifier: MPL-2.0
// Canonical text shapes shared by every area (spec/foundation/data-model.md §1, §2).
// These are the cross-area shapes; library-and-import (M04) owns how they are produced and stored.

/** A section's role. `body` and `part` count for position; the rest are apparatus. */
export type SectionRole = "front" | "body" | "part" | "back" | "notes";

export const COUNTING_ROLES: ReadonlySet<SectionRole> = new Set(["body", "part"]);

export interface Section {
  id: string;
  ordinal: number;
  role: SectionRole;
  /** Whether the section counts for position and frontier (body and part only). */
  counts: boolean;
  title?: string;
  level?: number;
}

export type BlockType =
  "heading" | "paragraph" | "line" | "speaker" | "stage" | "figure" | "table" | "quote" | "note" | "separator";

export type MarkKind = "emphasis" | "strong" | "smallcaps" | "link" | "noteref" | "lang";

/** An inline range over a block's normalised text, in UTF-16 code units. */
export interface Mark {
  kind: MarkKind;
  start: number;
  end: number;
  /** For `link` and `noteref`: the target block id. For `lang`: a BCP 47 tag. */
  value?: string;
}

export interface BlockAttrs {
  /** Script blocks. */
  speechId?: string;
  speaker?: string;
  /** Verse blocks. */
  stanzaId?: string;
  lineNumber?: number;
  indent?: number;
  splitPart?: number;
  /** Figures. */
  figure?: string;
  alt?: string;
  caption?: string;
  lang?: string;
}

export interface Block {
  id: string;
  sectionId: string;
  /** Position in reading order across the whole book, unique within a content version. */
  seq: number;
  type: BlockType;
  /** Normalised text: Unicode NFC, whitespace collapsed, soft hyphens removed. */
  text: string;
  marks: Mark[];
  attrs: BlockAttrs;
  unitId?: string;
}

/** A contiguous range of blocks: a poem, essay, story, letter, play, case, entry or dialogue. */
export interface Unit {
  id: string;
  kind: string;
  label?: string;
  startBlockId: string;
  endBlockId: string;
}

export interface CanonicalText {
  sections: Section[];
  blocks: Block[];
  units: Unit[];
}

/** `offset` counts UTF-16 code units into the block's normalised text. */
export interface Locator {
  blockId: string;
  offset: number;
}

export interface TextRange {
  start: Locator;
  end: Locator;
}

/** The comparable form of a locator. All boundary comparisons use points. */
export interface Point {
  seq: number;
  offset: number;
}

export function comparePoints(a: Point, b: Point): number {
  return a.seq - b.seq || a.offset - b.offset;
}

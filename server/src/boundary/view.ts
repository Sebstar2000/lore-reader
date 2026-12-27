// SPDX-License-Identifier: AGPL-3.0-only
// A read-only view of one content version of a book, in the shape the boundary needs: blocks by seq,
// which sections count, units as seq ranges, and counting-character arithmetic for the tolerance (SO2).
// It holds no data access of its own: the server builds one from the canonical text store, and the eval
// harness builds one from a fixture, so both run the same boundary code (M12 replaces the harness's
// stand-in resolver this way).
import { comparePoints, type Block, type Point } from "@lore/api";

export interface ViewSection {
  id: string;
  ordinal: number;
  counts: boolean;
  title: string | null;
}

export interface ViewUnit {
  id: string;
  kind: string;
  label: string | null;
  startSeq: number;
  endSeq: number;
}

/** Before the first block: where a reader who has read nothing stands (B12: "not started"). */
export const notStarted: Point = Object.freeze({ seq: -1, offset: 0 });

export class TextView {
  readonly bookId: string;
  readonly contentVersion: string;
  readonly blocks: readonly Block[];
  readonly sections: readonly ViewSection[];
  readonly units: readonly ViewUnit[];
  private readonly sectionById: Map<string, ViewSection>;
  private readonly unitById: Map<string, ViewUnit>;
  /** Counting characters before each block (apparatus counts nothing, B6). */
  private readonly countingBefore: Int32Array;
  readonly countingLength: number;
  /** Seq of the first and last counting blocks, or -1. */
  readonly firstCounting: number;
  readonly lastCounting: number;

  constructor(d: {
    bookId: string;
    contentVersion: string;
    blocks: readonly Block[];
    sections: readonly ViewSection[];
    units: readonly ViewUnit[];
  }) {
    this.bookId = d.bookId;
    this.contentVersion = d.contentVersion;
    this.blocks = d.blocks;
    this.sections = d.sections;
    this.units = d.units;
    this.sectionById = new Map(d.sections.map((s) => [s.id, s]));
    this.unitById = new Map(d.units.map((u) => [u.id, u]));
    this.countingBefore = new Int32Array(d.blocks.length);
    let n = 0;
    let first = -1;
    let last = -1;
    for (const b of d.blocks) {
      this.countingBefore[b.seq] = n;
      if (this.sectionById.get(b.sectionId)?.counts) {
        n += b.text.length;
        if (first < 0) first = b.seq;
        last = b.seq;
      }
    }
    this.countingLength = n;
    this.firstCounting = first;
    this.lastCounting = last;
  }

  counts(seq: number): boolean {
    const b = this.blocks[seq];
    return !!b && this.sectionById.get(b.sectionId)?.counts === true;
  }

  section(seq: number): ViewSection | undefined {
    const b = this.blocks[seq];
    return b ? this.sectionById.get(b.sectionId) : undefined;
  }

  unit(id: string): ViewUnit | undefined {
    return this.unitById.get(id);
  }

  /** The end of the book's counting text. */
  end(): Point {
    if (this.lastCounting < 0) return notStarted;
    return { seq: this.lastCounting, offset: this.blocks[this.lastCounting]!.text.length };
  }

  /** The end of a block, as a point. */
  blockEnd(seq: number): Point {
    return { seq, offset: this.blocks[seq]?.text.length ?? 0 };
  }

  /** Whether a point names a real place in this version. */
  valid(p: Point): boolean {
    if (comparePoints(p, notStarted) === 0) return true;
    const b = this.blocks[p.seq];
    return !!b && Number.isInteger(p.offset) && p.offset >= 0 && p.offset <= b.text.length;
  }

  /** A point in apparatus rounds down to the end of the last counting block before it (B6). */
  roundDown(p: Point): Point {
    if (p.seq < 0) return notStarted;
    if (this.counts(p.seq)) return p;
    for (let s = Math.min(p.seq, this.blocks.length) - 1; s >= 0; s--) if (this.counts(s)) return this.blockEnd(s);
    return notStarted;
  }

  /** Counting characters before a point. */
  countingAt(p: Point): number {
    if (p.seq < 0) return 0;
    if (p.seq >= this.blocks.length) return this.countingLength;
    return this.countingBefore[p.seq]! + (this.counts(p.seq) ? Math.min(p.offset, this.blocks[p.seq]!.text.length) : 0);
  }

  /** The point with `n` counting characters before it, inside counting text (capped at the end). */
  pointAtCounting(n: number): Point {
    if (this.lastCounting < 0) return notStarted;
    if (n >= this.countingLength) return this.end();
    if (n <= 0) return { seq: this.firstCounting, offset: 0 };
    // The last counting block that starts before n: a point at a block join is the end of the earlier
    // block, never the start of the next.
    let lo = 0;
    let hi = this.blocks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.countingBefore[mid]! < n) lo = mid;
      else hi = mid - 1;
    }
    let s = lo;
    while (s > 0 && (!this.counts(s) || this.countingBefore[s]! >= n)) s--;
    const b = this.blocks[s]!;
    return { seq: s, offset: Math.min(b.text.length, n - this.countingBefore[s]!) };
  }

  /**
   * How to name the unit a place is in: its kind, its own label, and the section's title when the unit is
   * that whole section (an essay, a discourse; §4.1).
   */
  unitNamed(p: Point): { id: string; kind: string; label: string | null; title: string | null } | null {
    const u = this.unitAt(p);
    if (!u) return null;
    const s = this.section(u.startSeq);
    const whole =
      !!s &&
      this.section(u.endSeq)?.id === s.id &&
      (u.startSeq === 0 || this.section(u.startSeq - 1)?.id !== s.id) &&
      (u.endSeq + 1 >= this.blocks.length || this.section(u.endSeq + 1)?.id !== s.id);
    return { id: u.id, kind: u.kind, label: u.label, title: whole ? s.title : null };
  }

  /** The unit a point is inside, if any. */
  unitAt(p: Point): ViewUnit | undefined {
    const b = this.blocks[p.seq];
    return b?.unitId ? this.unitById.get(b.unitId) : undefined;
  }
}

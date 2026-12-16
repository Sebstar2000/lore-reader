// SPDX-License-Identifier: AGPL-3.0-only
// Test helpers for the boundary: small books built in memory as TextViews.
import type { Block } from "@lore/api";
import { TextView, type ViewSection, type ViewUnit } from "./view.ts";

export interface TinySection {
  title?: string;
  counts?: boolean;
  paras: string[];
  /** Mark these paragraphs (by index) as one unit each, or group them by a unit key. */
  units?: (string | null)[];
}

/** A TextView from sections of paragraphs; unit keys become units of kind `poem`. */
export function tinyView(sections: TinySection[], bookId = "book-1", version = "cv-1"): TextView {
  const blocks: Block[] = [];
  const secs: ViewSection[] = [];
  const unitSpans = new Map<string, { start: number; end: number }>();
  sections.forEach((s, i) => {
    const id = `sec-${i}`;
    secs.push({ id, ordinal: i, counts: s.counts ?? true, title: s.title ?? null });
    s.paras.forEach((text, j) => {
      const seq = blocks.length;
      const unit = s.units?.[j] ?? null;
      const b: Block = { id: `blk-${seq}`, sectionId: id, seq, type: "paragraph", text, marks: [], attrs: {} };
      if (unit) {
        b.unitId = unit;
        const span = unitSpans.get(unit) ?? { start: seq, end: seq };
        span.end = seq;
        unitSpans.set(unit, span);
      }
      blocks.push(b);
    });
  });
  const units: ViewUnit[] = [...unitSpans].map(([id, s]) => ({
    id,
    kind: "poem",
    label: id,
    startSeq: s.start,
    endSeq: s.end,
  }));
  return new TextView({ bookId, contentVersion: version, blocks, sections: secs, units });
}

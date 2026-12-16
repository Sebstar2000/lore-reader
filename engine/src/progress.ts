// SPDX-License-Identifier: MPL-2.0
// Derived numbers (reading-engine §6.4): progress through counting sections, words, the reader's pace and
// time left, source page labels and the progress model for a host scrubber (ENG-18 to ENG-21). All of it
// comes from canonical text, never from layout, so it is the same on every device and setting.
import type { Locator } from "@lore/api";
import { LOCATION_SIZE, type BookText } from "./text.ts";
import type { ManifestSection, ProgressModel } from "./types.ts";

type Segmenter = { segment(s: string): Iterable<{ isWordLike?: boolean }> };

function segmenter(lang: string | undefined): Segmenter | null {
  const I = Intl as unknown as { Segmenter?: new (l?: string, o?: object) => Segmenter };
  if (!I.Segmenter) return null;
  try {
    return new I.Segmenter(lang, { granularity: "word" });
  } catch {
    return new I.Segmenter(undefined, { granularity: "word" });
  }
}

/** Counts words with a language-aware segmenter, or by letter runs where there is none. */
export function countWords(s: string, seg: Segmenter | null): number {
  if (!s) return 0;
  if (!seg) return s.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu)?.length ?? 0;
  let n = 0;
  for (const part of seg.segment(s)) if (part.isWordLike) n++;
  return n;
}

interface SectionSpan {
  section: ManifestSection;
  first: number;
  last: number;
  /** Concatenated-text positions (as locations count) of the section's start and end. */
  start: number;
  end: number;
}

export class BookMetrics {
  private readonly text: BookText;
  private readonly seg: Segmenter | null;
  readonly spans: SectionSpan[];
  private readonly spanOf = new Map<string, SectionSpan>();
  /** Counting characters before each block, and in all. */
  private readonly countingBefore: number[] = [];
  readonly countingTotal: number;
  /** Words per block and counting words before each block, once prepared. */
  private words: number[] | null = null;
  private countingWordsBefore: number[] = [];
  private countingWordsTotal = 0;
  private readonly pageBreaks: { at: number; label: string }[] = [];

  constructor(text: BookText, sections: ManifestSection[], lang?: string) {
    this.text = text;
    this.seg = segmenter(lang);
    const bySection = new Map(sections.map((s) => [s.id, s]));
    this.spans = [];
    let counting = 0;
    text.blocks.forEach((b, i) => {
      this.countingBefore.push(counting);
      const section = bySection.get(b.sectionId)!;
      if (section.counts) counting += b.text.length;
      let span = this.spanOf.get(section.id);
      const start = text.plainPosition({ blockId: b.id, offset: 0 });
      if (!span) {
        span = { section, first: i, last: i, start, end: start + b.text.length };
        this.spanOf.set(section.id, span);
        this.spans.push(span);
      }
      span.last = i;
      span.end = start + b.text.length;
      for (const m of b.marks) {
        if (m.kind === "pagebreak" && m.value) this.pageBreaks.push({ at: start + m.start, label: m.value });
      }
    });
    this.countingTotal = counting;
  }

  span(sectionId: string): SectionSpan | undefined {
    return this.spanOf.get(sectionId);
  }

  /** Progress through counting sections only (ENG-19, B6): apparatus never moves it. */
  progress(loc: Locator, sectionId: string): { book: number; section: number } {
    const i = this.text.indexOf(loc.blockId);
    const span = this.spanOf.get(sectionId);
    const inBlock = span?.section.counts ? loc.offset : 0;
    const book = this.countingTotal ? (this.countingBefore[i]! + inBlock) / this.countingTotal : 0;
    const at = this.text.plainPosition(loc);
    const section = span && span.end > span.start ? (at - span.start) / (span.end - span.start) : 0;
    return { book: clamp(book), section: clamp(section) };
  }

  /** The source page label in force at a point, when the book has page break marks (ENG-19). */
  pageLabel(loc: Locator): string | undefined {
    const at = this.text.plainPosition(loc);
    let label: string | undefined;
    for (const p of this.pageBreaks) {
      if (p.at > at) break;
      label = p.label;
    }
    return label;
  }

  /** Words in a stretch of text (a page or viewport). */
  wordsIn(s: string): number {
    return countWords(s, this.seg);
  }

  /** Counts every block's words in slices, yielding between them so open stays fast. */
  async prepareWords(isCurrent: () => boolean): Promise<void> {
    const words: number[] = [];
    const blocks = this.text.blocks;
    for (let i = 0; i < blocks.length; i++) {
      if (i % 300 === 299) {
        await new Promise((r) => setTimeout(r, 0));
        if (!isCurrent()) return;
      }
      words.push(countWords(blocks[i]!.text, this.seg));
    }
    let total = 0;
    const before: number[] = [];
    blocks.forEach((b, i) => {
      before.push(total);
      if (this.spanOf.get(b.sectionId)?.section.counts) total += words[i]!;
    });
    this.words = words;
    this.countingWordsBefore = before;
    this.countingWordsTotal = total;
  }

  get wordsReady(): boolean {
    return this.words !== null;
  }

  /** Words left in the section and in the book's counting sections, from a point; null until prepared. */
  wordsLeft(loc: Locator, sectionId: string): { section: number; book: number } | null {
    if (!this.words) return null;
    const i = this.text.indexOf(loc.blockId);
    const block = this.text.blocks[i]!;
    const leftInBlock = countWords(block.text.slice(loc.offset), this.seg);
    const span = this.spanOf.get(sectionId)!;
    let section = leftInBlock;
    for (let j = i + 1; j <= span.last; j++) section += this.words[j]!;
    const counts = span.section.counts;
    const afterBlock = this.countingWordsTotal - this.countingWordsBefore[i]! - (counts ? this.words[i]! : 0);
    const book = Math.max(0, afterBlock + (counts ? leftInBlock : 0));
    return { section, book };
  }

  /** The progress model for a host scrubber (ENG-20). */
  model(frontier: Locator | undefined, sectionTitle: (s: ManifestSection) => string | null): ProgressModel {
    const loc = (p: number): number => Math.floor(p / LOCATION_SIZE) + 1;
    return {
      locations: this.text.locationCount,
      sections: this.spans.map((s) => ({
        id: s.section.id,
        title: sectionTitle(s.section),
        role: s.section.role,
        counts: s.section.counts,
        locations: { first: loc(s.start), last: Math.max(loc(s.start), loc(Math.max(s.start, s.end - 1))) },
      })),
      ...(frontier ? { frontier: { locator: frontier, location: this.text.location(frontier) } } : {}),
    };
  }
}

const clamp = (n: number): number => Math.min(1, Math.max(0, n));

/**
 * The reader's pace (§6.4): a rolling median of words per minute over reading movements, ignoring dwells
 * under one second or over five minutes. It starts at the host's persisted pace, or 250 and `learning`
 * until about ten pages have been read.
 */
export class Pace {
  private readonly samples: number[] = [];
  private readonly start: number;
  private readonly known: boolean;

  constructor(persisted: number | null) {
    this.known = persisted !== null;
    this.start = persisted ?? 250;
  }

  add(words: number, dwellMs: number): void {
    if (dwellMs < 1000 || dwellMs > 300_000 || words < 20) return;
    this.samples.push((words / dwellMs) * 60_000);
    if (this.samples.length > 60) this.samples.shift();
  }

  get learning(): boolean {
    return !this.known && this.samples.length < 10;
  }

  get wpm(): number {
    if (this.samples.length < 3) return this.start;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
    return Math.min(2000, Math.max(50, median));
  }
}

// SPDX-License-Identifier: MPL-2.0
// The book's text as the engine has loaded it: blocks in reading order, for text of ranges, text-quote
// selectors and location numbers. Blocks join with "\n" exactly as the server's remap index does
// (library-and-import §6.4), so a selector the engine makes is one the server can re-find.
import type { Block, Locator, TextRange } from "@lore/api";
import type { QuoteSelector } from "./types.ts";

/** Code units of context either side of a quote (§6.1 `rangeInfo`). */
export const QUOTE_CONTEXT = 32;
/** Code units per location number (§6.4). */
export const LOCATION_SIZE = 150;

export class BookText {
  readonly blocks: Block[];
  private readonly byId = new Map<string, { block: Block; index: number }>();
  /** Start of each block in the joined text (blocks separated by "\n"). */
  private readonly joinedStart: number[] = [];
  /** Start of each block in the concatenated text (no separators), for locations. */
  private readonly plainStart: number[] = [];
  private readonly joined: string;
  readonly plainLength: number;

  constructor(blocks: Block[]) {
    this.blocks = [...blocks].sort((a, b) => a.seq - b.seq);
    let joined = "";
    let plain = 0;
    this.blocks.forEach((b, i) => {
      if (i) joined += "\n";
      this.joinedStart.push(joined.length);
      this.plainStart.push(plain);
      joined += b.text;
      plain += b.text.length;
      this.byId.set(b.id, { block: b, index: i });
    });
    this.joined = joined;
    this.plainLength = plain;
  }

  block(id: string): Block | undefined {
    return this.byId.get(id)?.block;
  }

  indexOf(id: string): number {
    return this.byId.get(id)?.index ?? -1;
  }

  /** Checks a locator: `unknown-block` or `offset-out-of-range`, or null when it resolves. */
  check(loc: Locator): "unknown-block" | "offset-out-of-range" | null {
    const b = this.block(loc.blockId);
    if (!b) return "unknown-block";
    if (!Number.isInteger(loc.offset) || loc.offset < 0 || loc.offset > b.text.length) return "offset-out-of-range";
    return null;
  }

  private at(loc: Locator): number {
    const e = this.byId.get(loc.blockId)!;
    return this.joinedStart[e.index]! + loc.offset;
  }

  /** A resolving locator's position in the joined text, for ordering points (blocks joined by "\n"). */
  position(loc: Locator): number {
    return this.at(loc);
  }

  /** Compares two resolving locators in reading order. */
  compare(a: Locator, b: Locator): number {
    return this.at(a) - this.at(b);
  }

  /** A locator's position in the concatenated text (no separators), as locations count it. */
  plainPosition(loc: Locator): number {
    const e = this.byId.get(loc.blockId)!;
    return this.plainStart[e.index]! + loc.offset;
  }

  /** Puts a range's ends in reading order. */
  ordered(r: TextRange): TextRange {
    return this.at(r.start) <= this.at(r.end) ? r : { start: r.end, end: r.start };
  }

  textOf(r: TextRange): string {
    return this.joined.slice(this.at(r.start), this.at(r.end));
  }

  quote(r: TextRange): QuoteSelector {
    const from = this.at(r.start);
    const to = this.at(r.end);
    return {
      exact: this.joined.slice(from, to),
      prefix: this.joined.slice(Math.max(0, from - QUOTE_CONTEXT), from),
      suffix: this.joined.slice(to, to + QUOTE_CONTEXT),
    };
  }

  get locationCount(): number {
    return Math.max(1, Math.ceil(this.plainLength / LOCATION_SIZE));
  }

  /** Location n is the 150-code-unit span of the concatenated text that contains the locator (§6.4). */
  location(loc: Locator): number {
    const e = this.byId.get(loc.blockId)!;
    const at = this.plainStart[e.index]! + loc.offset;
    return Math.min(this.locationCount, Math.floor(at / LOCATION_SIZE) + 1);
  }

  /** The locator where a location starts. */
  locatorOfLocation(n: number): Locator {
    const at = (Math.min(Math.max(1, Math.floor(n)), this.locationCount) - 1) * LOCATION_SIZE;
    let lo = 0;
    let hi = this.blocks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.plainStart[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    // Skip empty blocks at the same start so the locator lands on text where there is any.
    while (lo + 1 < this.blocks.length && this.plainStart[lo + 1] === at && !this.blocks[lo]!.text) lo++;
    const b = this.blocks[lo]!;
    return { blockId: b.id, offset: Math.min(at - this.plainStart[lo]!, b.text.length) };
  }
}

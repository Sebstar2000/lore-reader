// SPDX-License-Identifier: MPL-2.0
// In-book search (ENG-37, ENG-38, D-ENG-5). The engine searches the text it has loaded, locally, so search
// works offline in the Apple apps. Matching is case- and diacritic-insensitive by default, with a
// whole-word option. Under a progressive or per-unit policy, text past the boundary point is not searched
// at all unless the reader explicitly asks for it, so nothing about later matches (not even whether there
// are any) can leak; with no boundary point every match counts as later (fail closed, B12).
import type { Block, Locator, TextRange } from "@lore/api";
import type { BookText } from "./text.ts";
import type { ReaderContext } from "./types.ts";

export interface SearchOptions {
  caseSensitive?: boolean;
  diacriticSensitive?: boolean;
  wholeWord?: boolean;
  /** "Show matches later in the book": an explicit reading choice that changes nothing else (ENG-38). */
  includeLater?: boolean;
}

export interface SearchSnippet {
  before: string;
  match: string;
  after: string;
}

export interface SearchHit {
  searchId: number;
  range: TextRange;
  sectionId: string;
  location: number;
  snippet: SearchSnippet;
  /** True for a match past the boundary point that the reader chose to see. */
  later: boolean;
}

export interface SearchDone {
  searchId: number;
  /** Matches shown (never counts hidden ones). */
  shown: number;
  /** True when the search was bounded: hosts show "Matches later in the book are hidden" (ENG-38). */
  laterHidden: boolean;
  /** True when the search stopped at MAX_HITS. */
  truncated: boolean;
  cancelled: boolean;
}

export const MAX_HITS = 500;
const CONTEXT_BEFORE = 40;
const CONTEXT_AFTER = 60;
const WORD = /[\p{L}\p{N}_]/u;
const MARK = /\p{M}/u;

/** Folded text with, for each folded code unit, where it came from in the original. */
interface Folded {
  text: string;
  from: number[];
  to: number[];
}

/** Folds case and, unless asked not to, strips combining marks after canonical decomposition. */
export function fold(s: string, caseSensitive: boolean, diacriticSensitive: boolean): Folded {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  for (const ch of s) {
    const end = i + ch.length;
    let f = diacriticSensitive ? ch : ch.normalize("NFD");
    if (!diacriticSensitive) f = [...f].filter((c) => !MARK.test(c)).join("");
    if (!caseSensitive) f = f.toLocaleLowerCase("und");
    for (let k = 0; k < f.length; k++) {
      from.push(i);
      to.push(end);
    }
    text += f;
    i = end;
  }
  return { text, from, to };
}

/** The search boundary: null when the whole book may be searched, or the joined-text position it stops at. */
export function searchLimit(text: BookText, ctx: ReaderContext, includeLater: boolean): number | null {
  if (includeLater || ctx.policy === "open") return null;
  // Progressive, per-unit, or no policy given: fail closed without a boundary point (B12).
  if (!ctx.boundary || text.check(ctx.boundary)) return 0;
  return text.position(ctx.boundary);
}

/** Finds matches in one block; ranges are in the block's own code units. */
export function matchBlock(block: Block, query: Folded, opts: SearchOptions): { start: number; end: number }[] {
  if (!query.text) return [];
  const t = fold(block.text, !!opts.caseSensitive, !!opts.diacriticSensitive);
  const out: { start: number; end: number }[] = [];
  let at = t.text.indexOf(query.text);
  while (at !== -1) {
    const start = t.from[at]!;
    let end = t.to[at + query.text.length - 1]!;
    // A match takes the combining marks that follow it, so a highlight never splits a character.
    while (end < block.text.length && MARK.test(block.text.charAt(end))) end++;
    const ok =
      !opts.wholeWord ||
      (!WORD.test(block.text.slice(Math.max(0, start - 1), start)) && !WORD.test(block.text.charAt(end)));
    // Skip matches that start inside a code point the previous match already took.
    if (ok && (!out.length || start >= out.at(-1)!.end)) out.push({ start, end });
    at = t.text.indexOf(query.text, at + Math.max(1, query.text.length));
  }
  return out;
}

/** A snippet around a match, cut at word edges where possible and never past `limitInBlock`. */
export function snippet(block: Block, start: number, end: number, limitInBlock: number | null): SearchSnippet {
  const text = limitInBlock === null ? block.text : block.text.slice(0, Math.max(end, limitInBlock));
  let a = Math.max(0, start - CONTEXT_BEFORE);
  let b = Math.min(text.length, end + CONTEXT_AFTER);
  if (a > 0) {
    const sp = text.indexOf(" ", a);
    if (sp !== -1 && sp < start) a = sp + 1;
  }
  if (b < text.length) {
    const sp = text.lastIndexOf(" ", b);
    if (sp > end) b = sp;
  }
  return {
    before: (a > 0 ? "…" : "") + text.slice(a, start),
    match: text.slice(start, end),
    after: text.slice(end, b) + (b < text.length ? "…" : ""),
  };
}

/**
 * Runs a search over the book in chunks, yielding between them so the page stays responsive; `cancelled`
 * is polled between chunks (ENG-37: streamed and cancellable).
 */
export async function* runSearch(
  text: BookText,
  query: string,
  opts: SearchOptions,
  ctx: ReaderContext,
  yieldEvery = 400,
): AsyncGenerator<{ block: Block; start: number; end: number; later: boolean; limitInBlock: number | null }> {
  const q = fold(query.normalize("NFC"), !!opts.caseSensitive, !!opts.diacriticSensitive);
  if (!q.text.trim()) return;
  const boundLimit = searchLimit(text, ctx, false);
  const reveal = !!opts.includeLater;
  // Per-unit (ENG-38, BND-3): a block inside a unit is in bounds when its unit is eligible (reached, or
  // holding the point), wherever it sits; a block outside units follows the point.
  // A valid point at offset zero (the very start) is a real boundary; only a missing or invalid one fails
  // closed and drops the reached units with everything else (B12).
  const failClosed = !ctx.boundary || !!text.check(ctx.boundary);
  const perUnit = ctx.policy === "per-unit" && boundLimit !== null && !failClosed;
  const eligible = perUnit ? (ctx.eligible ?? []) : [];
  const inEligible = (seq: number): boolean => eligible.some((r) => r.startSeq <= seq && seq <= r.endSeq);
  const lastEligible = eligible.reduce((n, r) => Math.max(n, r.endSeq), -1);
  let n = 0;
  for (const block of text.blocks) {
    if (++n % yieldEvery === 0) await new Promise((r) => setTimeout(r, 0));
    const blockStart = text.position({ blockId: block.id, offset: 0 });
    // A bounded search never reads past the last place it may show, so it cannot learn about later matches.
    if (!reveal && boundLimit !== null && blockStart >= boundLimit && block.seq > lastEligible) return;
    const unitBlock = perUnit && block.unitId !== undefined;
    for (const m of matchBlock(block, q, opts)) {
      const endAt = blockStart + m.end;
      const later = unitBlock ? !inEligible(block.seq) : boundLimit !== null && endAt > boundLimit;
      if (later && !reveal) {
        if (unitBlock) break;
        if (block.seq > lastEligible) return;
        break;
      }
      // A snippet never runs past the point, except inside an eligible unit, which is in bounds in full.
      const limitInBlock = boundLimit === null || later || unitBlock ? null : boundLimit - blockStart;
      yield { block, ...m, later, limitInBlock };
    }
  }
}

export function hitRange(blockId: string, start: number, end: number): TextRange {
  const a: Locator = { blockId, offset: start };
  return { start: a, end: { blockId, offset: end } };
}

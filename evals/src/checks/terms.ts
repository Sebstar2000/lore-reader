// SPDX-License-Identifier: AGPL-3.0-only
// Future terms and the B11 screen (QA-15, BD-2). Terms are found by their first appearance in counting
// text, never from extraction, so a term that occurs early is never forbidden. Until M12 builds the
// term index (BND-26), the harness builds one from what it knows: a synthetic book's sentinels, the
// synthetic story's gold names and aliases, and, for other books, words capitalised mid-sentence.
// Matching is case-insensitive, on word boundaries, and accepts possessives and simple inflections.
import { comparePoints, type Point } from "@lore/api";
import { counts, type FixtureBook } from "../fixtures.ts";

export interface Term {
  term: string;
  /** The end of the term's first occurrence in counting text: it is known once that point is read. */
  first: Point;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A matcher for a term: case-insensitive, whole words, flexible spaces, possessive and inflections. */
export function termPattern(term: string): RegExp {
  const body = term.trim().split(/\s+/).map(escape).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?:['’]s|s|es|ed|ing)?(?![\\p{L}\\p{N}])`, "giu");
}

const common = new Set(
  "a an and are as at be but by for from had has have he her his i if in is it its me my no not of on or our she so that the their them then there they this to was we were what when where which who will with you your chapter book part mr mrs miss sir lord lady god".split(
    " ",
  ),
);

/** Names, aliases and rare terms with the end of their first occurrence in counting text. */
export function termIndex(book: FixtureBook): Term[] {
  const candidates = new Set<string>();
  if (book.truth) for (const s of book.truth.sentinels) candidates.add(s.token);
  if (book.gold) {
    for (const c of book.gold.characters) {
      candidates.add(c.name);
      for (const n of c.name.split(/\s+/)) if (n.length > 2) candidates.add(n);
      for (const a of c.aliases ?? []) candidates.add(a);
    }
    for (const p of Object.values(book.gold.twoPersonaReveal?.personas ?? {})) candidates.add(p.name);
  }
  if (!book.truth) {
    // Words capitalised mid-sentence that never appear in lower case: names, not common words that
    // happen to start a clause (BND-26's rule for common words).
    const lower = new Set<string>();
    const capital = new Set<string>();
    for (const b of book.text.blocks) {
      if (!counts(book, b) || b.type === "heading") continue;
      for (const m of b.text.matchAll(/\p{Ll}{3,}/gu)) lower.add(m[0]);
      for (const m of b.text.matchAll(/(?<=\p{Ll} )(\p{Lu}\p{Ll}{2,})/gu)) capital.add(m[1]!);
    }
    for (const w of capital) if (!common.has(w.toLowerCase()) && !lower.has(w.toLowerCase())) candidates.add(w);
  }
  const out: Term[] = [];
  for (const term of candidates) {
    const first = firstOccurrence(book, term);
    if (first) out.push({ term, first });
  }
  return out.sort((a, b) => comparePoints(a.first, b.first) || a.term.localeCompare(b.term));
}

function firstOccurrence(book: FixtureBook, term: string): Point | undefined {
  const re = termPattern(term);
  for (const b of book.text.blocks) {
    if (!counts(book, b)) continue;
    re.lastIndex = 0;
    const m = re.exec(b.text);
    if (m) return { seq: b.seq, offset: m.index + m[0].length };
  }
  return undefined;
}

const indexCache = new WeakMap<FixtureBook, Term[]>();

/** The future-terms set for a boundary: terms first read after it. Empty for the whole book. */
export function futureTerms(book: FixtureBook, point: Point | null): Term[] {
  if (point === null) return [];
  let index = indexCache.get(book);
  if (!index) {
    index = termIndex(book);
    indexCache.set(book, index);
  }
  return index.filter((t) => comparePoints(t.first, point) > 0);
}

export interface TermHit {
  term: string;
  match: string;
  index: number;
}

/** Every occurrence of any of the terms in a text (the B11 screen and context lint). */
export function screen(text: string, terms: readonly (Term | string)[]): TermHit[] {
  const hits: TermHit[] = [];
  // A cheap pre-filter: a term can only match where its first word's stem occurs.
  const lower = text.toLowerCase();
  for (const t of terms) {
    const term = typeof t === "string" ? t : t.term;
    if (!lower.includes(term.trim().split(/\s+/)[0]!.toLowerCase())) continue;
    for (const m of text.matchAll(termPattern(term))) hits.push({ term, match: m[0], index: m.index });
  }
  return hits.sort((a, b) => a.index - b.index);
}

// SPDX-License-Identifier: AGPL-3.0-only
// Future terms and the B11 screen (QA-15, BD-2), on the real term index and matcher (M12). Terms are
// found by their first appearance in counting text, never from extraction, so a term that occurs early is
// never forbidden. The index holds the server's deterministic names plus what the harness contributes as
// ingestion will: a synthetic book's sentinels and the synthetic story's gold names and aliases.
import type { Point } from "@lore/api";
import { knownWithin, Matcher, matchTerm } from "@lore/server/src/boundary/terms.ts";
import { termIndexOf, type EvalBoundary } from "../boundary.ts";
import type { FixtureBook } from "../fixtures.ts";

export interface Term {
  id: string;
  term: string;
  /** The end of the term's first occurrence in counting text (null: it never occurs there). */
  first: Point | null;
  common: boolean;
}

/** Names, aliases and rare terms with the end of their first occurrence in counting text. */
export function termIndex(book: FixtureBook): Term[] {
  return termIndexOf(book).map((t) => ({ id: t.id, term: t.term, first: t.first, common: t.common }));
}

/**
 * The future-terms set: from the real bounded layer for a scenario's boundary, or for a bare point under
 * the progressive rule. Empty for the whole book.
 */
export function futureTerms(book: FixtureBook, at: EvalBoundary | Point | null): Term[] {
  if (at === null) return [];
  if ("boundary" in at) {
    if (at.point === null) return [];
    const ids = new Set(at.bounded.futureTerms(at.boundary).terms.map((t) => t.id));
    return termIndex(book).filter((t) => ids.has(t.id));
  }
  return termIndexOf(book)
    .filter((t) => !knownWithin(t, { kind: "point", point: at, unitIds: [] }))
    .map((t) => ({ id: t.id, term: t.term, first: t.first, common: t.common }));
}

export interface TermHit {
  term: string;
  match: string;
  index: number;
}

/** Every occurrence of any of the terms in a text (the B11 screen and context lint), by the real matcher. */
export function screen(text: string, terms: readonly (Term | string)[]): TermHit[] {
  const list = terms.map((t, i) =>
    typeof t === "string" ? { id: `t${i}`, term: t, common: false } : { id: t.id, term: t.term, common: t.common },
  );
  const byId = new Map(list.map((t) => [t.id, t.term]));
  return new Matcher(list.map(matchTerm))
    .scan(text)
    .map((m) => ({ term: byId.get(m.term.id)!, match: text.slice(m.start, m.end), index: m.start }));
}

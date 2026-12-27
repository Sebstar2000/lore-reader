// SPDX-License-Identifier: AGPL-3.0-only
// "Where was I?" (WEB-58): the book so far for a reader coming back, from what is already stored: the
// latest recap or statement of the argument in bounds, what the book has said since, and the reader's own
// latest highlights and notes. It ends at the reader point for every policy, so the route resolves it with
// `up-to-here`. No model is called, so it costs nothing and works with no AI set up.
import type { Locator, TextRange } from "@lore/api";
import type { Boundary } from "../boundary/service.ts";
import { Elements, type Element, type ElementDeps } from "../explorer/elements.ts";

export const recapLimits = { facts: 3, notes: 3, chars: 280 };

export interface RecapNote {
  id: string;
  kind: "highlight" | "note";
  quote: string;
  note: string | null;
  range: { start: Locator; end: Locator };
}

export interface Recap {
  /** Where the recap ends, in the reader's words for it (EXP-6). */
  label: string;
  summary: Element | null;
  /** What the book has said since the summary was written, or lately when there is none. */
  since: Element[];
  notes: RecapNote[];
}

/** An annotation as the notebook lists it for its owner. */
export interface OwnNote {
  id: string;
  createdAt: string;
  kind: string;
  quote: string;
  note: string | null;
  range: TextRange;
}

const cut = (t: string): string => {
  const s = t.trim().replace(/\s+/g, " ");
  if (s.length <= recapLimits.chars) return s;
  const head = s.slice(0, recapLimits.chars);
  return `${head.slice(0, Math.max(head.lastIndexOf(" "), recapLimits.chars / 2)).trimEnd()}…`;
};

export function recapOf(
  d: ElementDeps & {
    /** The reader's own highlights and notes whose place in the current text is known. */
    notes(userId: string, bookId: string): OwnNote[];
    /** Whether a range of the current text lies inside the boundary. */
    inBounds(b: Boundary, bookId: string, range: TextRange): boolean;
  },
  b: Boundary,
): Recap {
  const book = b.books[0]!;
  const els = new Elements(d, b);
  const summary = els.latest(d.snapshotKinds().book, "book");
  return {
    label: book.label,
    summary: summary?.element ?? null,
    since: els.facts({ after: summary?.asOf ?? null, count: recapLimits.facts }),
    notes: d
      .notes(b.userId, book.bookId)
      .filter((n) => (n.kind === "highlight" || n.kind === "note") && d.inBounds(b, book.bookId, n.range))
      .sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0))
      .slice(0, recapLimits.notes)
      .map((n) => ({
        id: n.id,
        kind: n.kind as RecapNote["kind"],
        quote: cut(n.quote),
        note: n.note ? cut(n.note) : null,
        range: { start: n.range.start, end: n.range.end },
      })),
  };
}

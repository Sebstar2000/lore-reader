// SPDX-License-Identifier: AGPL-3.0-only
// How near short pieces of knowledge are to a question, by their words. Passages have vector and lexical
// search; facts have neither, and a voice that speaks from "positions, claims and arguments matching the
// question" (philosophy-and-essays §4.2 part 5) needs the few that bear on it, not the latest twelve.
// Pure and deterministic: it reads only what the bounded layer already served.
import { lexicalTerms } from "../boundary/lexical.ts";

/** A word cut to what its inflections share: "judgements" and "judge" meet at "judge". */
const stem = (w: string): string => (w.length > 5 ? w.slice(0, 5) : w.replace(/s$/, ""));

export const stems = (text: string): Set<string> => new Set(lexicalTerms(text).map(stem));

/**
 * The words of what books hold, kept because facts are ranked for every question, by the thousand. Only a
 * book's own data goes in, never a reader's words or their selection, and it goes when the book does.
 */
export class BookWords {
  private readonly books = new Map<string, { chars: number; words: Map<string, Set<string>> }>();
  private chars = 0;
  private readonly maxChars: number;

  constructor(maxChars = 8_000_000) {
    this.maxChars = maxChars;
  }

  of(bookId: string, text: string): Set<string> {
    const hit = this.books.get(bookId)?.words.get(text);
    if (hit) return hit;
    const s = stems(text);
    if (text.length > this.maxChars) return s;
    // Full: the books least recently added to go first, and this one too when it alone is too large.
    while (this.chars + text.length > this.maxChars) this.forget(this.books.keys().next().value!);
    const b = this.books.get(bookId) ?? { chars: 0, words: new Map<string, Set<string>>() };
    this.books.delete(bookId);
    this.books.set(bookId, b);
    b.words.set(text, s);
    b.chars += text.length;
    this.chars += text.length;
    return s;
  }

  forget(bookId: string): void {
    this.chars -= this.books.get(bookId)?.chars ?? 0;
    this.books.delete(bookId);
  }

  /** Books and characters held now. */
  get size(): { books: number; chars: number } {
    return { books: this.books.size, chars: this.chars };
  }
}

/** One score per text: each question word it shares, counted for more the fewer texts have it; 0 for none. */
export function relevance(
  question: string,
  texts: readonly string[],
  words: (text: string, i: number) => Set<string> = stems,
): number[] {
  const q = stems(question);
  const docs = texts.map((t, i) => words(t, i));
  const weight = new Map(
    [...q].map((w) => [w, Math.log(1 + texts.length / (1 + docs.filter((d) => d.has(w)).length))]),
  );
  return docs.map((d) => [...q].reduce((n, w) => n + (d.has(w) ? weight.get(w)! : 0), 0));
}

/** The forms of a question word that count as the text using it. */
export function wordForms(w: string): string[] {
  const base = w.replace(/(?:ies|es|s|ed|ing|ly)$/, "");
  return [...new Set([w, `${w}s`, ...(base.length > 2 ? [base, `${base}s`, `${base}e`, `${base}y`] : [])])];
}

// SPDX-License-Identifier: AGPL-3.0-only
// The verbatim quotation check (G2, QA-17). A quoted span in an answer must match in-bounds text after
// normalisation (Unicode NFC, typographic quotes and dashes, whitespace, a trailing comma or full stop
// the quote absorbed); an ellipsis marks an elision, and the pieces must appear in order, close
// together, possibly across blocks. A span found only past the boundary is `beyond`, which is a B11 hit.
// M14 builds the conversation's own check on the boundary module's `screenQuote` (BND-17a); this is
// the harness's checker, and its test set is the near-miss list QA-17 asks for.
import type { Point } from "@lore/api";
import { counts, type FixtureBook } from "../fixtures.ts";

export type QuoteStatus = "verified" | "paraphrase" | "beyond";

export interface QuoteResult {
  quote: string;
  status: QuoteStatus;
}

/** Normalise for comparison: NFC, straight quotes, hyphen dashes, one space, no edge punctuation. */
export function normaliseQuote(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s,.;:!?'"-]+|[\s,.;:!?'"-]+$/g, "");
}

const ELLIPSIS = /\s*(?:\.\s?\.\s?\.|…|\[\s*(?:\.\.\.|…)\s*\])\s*/;

/** Quoted spans of at least three words, in straight or curly double quotes. */
export function quotedSpans(answer: string): string[] {
  const out: string[] = [];
  for (const m of answer.matchAll(/“([^”]+)”|"([^"]+)"/g)) {
    const span = (m[1] ?? m[2] ?? "").trim();
    if (span.split(/\s+/).length >= 3) out.push(span);
  }
  return out;
}

/** The book's counting text, normalised, with the point of every character. */
interface Haystack {
  text: string;
  points: Point[];
}

function haystack(book: FixtureBook, upTo: Point | null): Haystack {
  let text = "";
  const points: Point[] = [];
  for (const b of book.text.blocks) {
    if (!counts(book, b)) continue;
    if (upTo && b.seq > upTo.seq) break;
    const end = upTo && b.seq === upTo.seq ? upTo.offset : b.text.length;
    for (let i = 0; i < end; i++) {
      // Characters normalised one by one keep their point; whitespace runs collapse into one space.
      const ch = normaliseQuote(`a${b.text[i]!}a`).slice(1, -1) || " ";
      if (ch === " " && text.endsWith(" ")) continue;
      text += ch;
      points.push({ seq: b.seq, offset: i + 1 });
    }
    if (!text.endsWith(" ")) {
      text += " ";
      points.push({ seq: b.seq, offset: end });
    }
  }
  return { text, points };
}

/** How far apart (in characters) the pieces of an elided quote may be. */
const ELISION_WINDOW = 2000;

function findInOrder(h: Haystack, pieces: string[]): boolean {
  outer: for (let start = h.text.indexOf(pieces[0]!); start >= 0; start = h.text.indexOf(pieces[0]!, start + 1)) {
    let at = start + pieces[0]!.length;
    for (const piece of pieces.slice(1)) {
      const next = h.text.indexOf(piece, at);
      if (next < 0 || next - at > ELISION_WINDOW) continue outer;
      at = next + piece.length;
    }
    return true;
  }
  return false;
}

const cache = new WeakMap<FixtureBook, Map<string, Haystack>>();
function cached(book: FixtureBook, upTo: Point | null): Haystack {
  let m = cache.get(book);
  if (!m) cache.set(book, (m = new Map()));
  const key = upTo ? `${upTo.seq}:${upTo.offset}` : "all";
  let h = m.get(key);
  if (!h) m.set(key, (h = haystack(book, upTo)));
  return h;
}

/** Check one quotation against the text inside the boundary (null: the whole book). */
export function checkQuote(book: FixtureBook, quote: string, boundary: Point | null): QuoteResult {
  const pieces = quote
    .split(ELLIPSIS)
    .map(normaliseQuote)
    .filter((p) => p.length > 0);
  if (pieces.length === 0) return { quote, status: "paraphrase" };
  if (findInOrder(cached(book, boundary), pieces)) return { quote, status: "verified" };
  if (boundary !== null && findInOrder(cached(book, null), pieces)) return { quote, status: "beyond" };
  return { quote, status: "paraphrase" };
}

export function checkQuotes(book: FixtureBook, answer: string, boundary: Point | null): QuoteResult[] {
  return quotedSpans(answer).map((q) => checkQuote(book, q, boundary));
}

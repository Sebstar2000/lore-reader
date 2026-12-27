// SPDX-License-Identifier: AGPL-3.0-only
// How near short pieces of knowledge are to a question, by their words. Passages have vector and lexical
// search; facts have neither, and a voice that speaks from "positions, claims and arguments matching the
// question" (philosophy-and-essays §4.2 part 5) needs the few that bear on it, not the latest twelve.
// Pure and deterministic: it reads only what the bounded layer already served.
import { lexicalTerms } from "../boundary/lexical.ts";

/** A word cut to what its inflections share: "judgements" and "judge" meet at "judge". */
const stem = (w: string): string => (w.length > 5 ? w.slice(0, 5) : w.replace(/s$/, ""));

/** Facts are asked about again and again, by the thousand, so their words are kept, up to a limit. */
const kept = new Map<string, Set<string>>();
const keepAtMost = 50_000;

export function stems(text: string): Set<string> {
  const hit = kept.get(text);
  if (hit) return hit;
  const s = new Set(lexicalTerms(text).map(stem));
  if (kept.size >= keepAtMost) kept.delete(kept.keys().next().value!);
  kept.set(text, s);
  return s;
}

/** One score per text: each question word it shares, counted for more the fewer texts have it; 0 for none. */
export function relevance(question: string, texts: readonly string[]): number[] {
  const q = stems(question);
  const docs = texts.map(stems);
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

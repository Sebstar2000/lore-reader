// SPDX-License-Identifier: AGPL-3.0-only
// The term index and the future-terms set (BND-25, BND-26, ING-35 deterministic part, BD-2).
//
// A term is future for a boundary when it has no occurrence in counting text inside that boundary.
// Occurrences come from the canonical text itself, never from extraction stamps, so a term that occurs
// early is never future. Matching is case- and form-insensitive (accents folded, curly apostrophes), on
// word boundaries, with possessives and a plural or -ed/-ing ending on the last word. A term that is also a common word in
// the book (it appears in lower case) only matches where it is capitalised mid-sentence.
//
// At the `readable` tier the index holds proper names found deterministically: words capitalised
// mid-sentence at least twice. One that also appears in lower case (Rose, Will) is marked common, so it
// only matches capitalised mid-sentence (BND-26). Ingestion (M15) adds the
// registry's names and aliases and the terms facets declare through `TermContribution`; the "rare" kind
// (low frequency against a per-language reference list, ING-35) arrives with that reference list.
// Apparatus never counts (B6, BND-26); a structure facet may declare reference apparatus later.
import { createHash } from "node:crypto";
import { comparePoints, type Block, type Point } from "@lore/api";
import type { WordReference } from "./reference.ts";
import type { TextView } from "./view.ts";

export type TermKind = "name" | "alias" | "rare" | "facet";

export interface TermContribution {
  term: string;
  kind: TermKind;
  /** `text` for the deterministic builder, otherwise the entity or facet that contributed it. */
  source: string;
  entityId?: string | null;
}

export interface TermEntry {
  id: string;
  term: string;
  normalised: string;
  kind: TermKind;
  source: string;
  entityId: string | null;
  /** End of the first occurrence in counting text, or null when it never occurs there. */
  first: Point | null;
  /** End of the first occurrence outside every unit (per-unit policy), or null. */
  firstOutside: Point | null;
  /** Units with an occurrence. */
  units: string[];
  frequency: number;
  /** A common word in this book: matches only capitalised mid-sentence (BND-26). */
  common: boolean;
}

/** Bumped when the builder or matcher changes, so stored indexes are rebuilt. */
export const termIndexVersion = 5;

/** Accent- and case-folded form of one word, without a possessive. */
export function foldWord(w: string): string {
  return w
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/'s$|'$/u, "");
}

export interface Token {
  norm: string;
  start: number;
  end: number;
  /** The first letter is upper case. */
  upper: boolean;
  /** Starts a sentence (or a block or line, or follows an opening quote). */
  initial: boolean;
}

const wordRe = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*['’]?/gu;
const initialMarks = new Set([".", "!", "?", ":", ";", '"', "'", "“", "”", "‘", "(", "[", "]", "—", "–"]);
const asciiWord = /^[a-z]+$/;
/** Endings accepted on a term's last word (BND-26 "form-insensitive"). */
const endings = ["s", "es", "ed", "ing"] as const;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(wordRe)) {
    const start = m.index;
    // The nearest non-space character before the word decides whether it starts a sentence.
    // A line break counts too: verse capitalises every line, which says nothing about names.
    let k = start - 1;
    let lineStart = false;
    while (k >= 0 && start - k <= 4 && (text[k] === " " || text[k] === "\n" || text[k] === "\t")) {
      if (text[k] === "\n") lineStart = true;
      k--;
    }
    let prev = k >= 0 && start - k <= 4 ? text[k]! : "";
    // A note reference after a full stop ("death.63 The") still leaves the word starting a sentence.
    if (/\d/.test(prev)) {
      let j = k;
      while (j >= 0 && k - j < 4 && /\d/.test(text[j]!)) j--;
      if (j >= 0 && initialMarks.has(text[j]!)) prev = text[j]!;
    }
    const first = m[0][0]!;
    const lower = m[0].toLowerCase();
    out.push({
      // Plain lower-case ASCII words need no folding.
      norm: asciiWord.test(lower) ? lower : foldWord(m[0]),
      start,
      end: start + m[0].length,
      upper: first !== first.toLowerCase(),
      initial: prev === "" || lineStart || initialMarks.has(prev),
    });
  }
  return out;
}

export function normaliseTerm(term: string): string {
  return tokenize(term)
    .map((t) => t.norm)
    .join(" ");
}

export function termId(bookId: string, normalised: string): string {
  return `trm_${createHash("sha256").update(`${bookId}\u0000${normalised}`).digest("base64url").slice(0, 22)}`;
}

export interface MatchTerm {
  id: string;
  tokens: string[];
  /** Which tokens are capitalised in the term's own form (for common-word terms). */
  caps: boolean[];
  common: boolean;
  /** Length of the term in characters, for the screening hold-back. */
  chars: number;
  /**
   * An in-bounds phrase that contains a future term ("Aunt Merriwen" around a future "Aunt"): where it is
   * the longest match, the words it covers are that phrase, not a use of the future term, so nothing hits.
   */
  shield?: boolean;
}

export function matchTerm(e: Pick<TermEntry, "id" | "term" | "common">): MatchTerm {
  const t = tokenize(e.term);
  return {
    id: e.id,
    tokens: t.map((x) => x.norm),
    caps: t.map((x) => x.upper),
    common: e.common,
    chars: e.term.length,
  };
}

export interface TermMatch {
  term: MatchTerm;
  /** Token index range [from, to) and character range in the scanned text. */
  from: number;
  to: number;
  start: number;
  end: number;
}

/** A matcher over a fixed set of terms, keyed by their first word. */
export class Matcher {
  private readonly byFirst = new Map<string, MatchTerm[]>();
  readonly maxChars: number;
  readonly maxTokens: number;
  readonly size: number;

  constructor(terms: readonly MatchTerm[]) {
    let chars = 0;
    let toks = 0;
    for (const t of terms) {
      if (t.tokens.length === 0) continue;
      const k = t.tokens[0]!;
      const list = this.byFirst.get(k) ?? [];
      list.push(t);
      this.byFirst.set(k, list);
      chars = Math.max(chars, t.chars);
      toks = Math.max(toks, t.tokens.length);
    }
    this.maxChars = chars;
    this.maxTokens = toks;
    this.size = terms.length;
  }

  private tokenIs(tok: Token, want: string, last: boolean): boolean {
    if (tok.norm === want) return true;
    // A plural or simple inflection on the last word ("the Hydes", "Hyded"), never a stripped stem of
    // another word.
    return last && endings.some((x) => tok.norm === want + x);
  }

  private candidates(tok: Token): MatchTerm[] {
    const a = this.byFirst.get(tok.norm) ?? [];
    let more: MatchTerm[] | undefined;
    for (const x of endings)
      if (tok.norm.length > x.length && tok.norm.endsWith(x)) {
        const list = this.byFirst.get(tok.norm.slice(0, -x.length));
        if (list) (more ??= [...a]).push(...list);
      }
    return more ?? a;
  }

  /**
   * The term matched at token i, if any (longest first). A shield is never returned, and a match no longer
   * than a shield at the same token is that shield's part, not a hit; a longer one still is.
   */
  matchAt(tokens: readonly Token[], i: number, cover = -1): TermMatch | undefined {
    let best: TermMatch | undefined;
    let shieldTo = cover;
    for (const m of this.allAt(tokens, i)) {
      if (m.term.shield) shieldTo = Math.max(shieldTo, m.to);
      else if (!best || m.to - m.from > best.to - best.from) best = m;
    }
    return best && best.to > shieldTo ? best : undefined;
  }

  /** Where the shields starting at token i end (token index), or `cover` when none reaches further. */
  shieldEnd(tokens: readonly Token[], i: number, cover = -1): number {
    let to = cover;
    for (const m of this.allAt(tokens, i)) if (m.term.shield) to = Math.max(to, m.to);
    return to;
  }

  /** Every term matched at token i, including terms inside longer ones ("Ann" in "Ann Lee"). */
  allAt(tokens: readonly Token[], i: number): TermMatch[] {
    const out: TermMatch[] = [];
    for (const t of this.candidates(tokens[i]!)) {
      const n = t.tokens.length;
      if (i + n > tokens.length) continue;
      let ok = true;
      for (let k = 0; k < n && ok; k++) ok = this.tokenIs(tokens[i + k]!, t.tokens[k]!, k === n - 1);
      if (!ok) continue;
      if (t.common) {
        // A common word counts only capitalised mid-sentence (BND-26).
        if (tokens[i]!.initial) continue;
        let caps = true;
        for (let k = 0; k < n && caps; k++) if (t.caps[k] && !tokens[i + k]!.upper) caps = false;
        if (!caps || !t.caps.some(Boolean)) continue;
      }
      out.push({ term: t, from: i, to: i + n, start: tokens[i]!.start, end: tokens[i + n - 1]!.end });
    }
    return out;
  }

  /** Every match of every term in a text, overlapping ones included (for building the index). */
  scanAll(text: string): TermMatch[] {
    const tokens = tokenize(text);
    const out: TermMatch[] = [];
    for (let i = 0; i < tokens.length; i++) out.push(...this.allAt(tokens, i));
    return out;
  }

  /** Whether tokens from i form a strict prefix of some multi-word term (so a stream must wait). */
  prefixAt(tokens: readonly Token[], i: number): boolean {
    for (const t of this.candidates(tokens[i]!)) {
      const have = tokens.length - i;
      if (t.tokens.length <= have) continue;
      let ok = true;
      for (let k = 0; k < have && ok; k++) ok = tokens[i + k]!.norm === t.tokens[k];
      if (ok) return true;
    }
    return false;
  }

  /** Every match in a text, left to right, non-overlapping. */
  scan(text: string): TermMatch[] {
    const tokens = tokenize(text);
    const out: TermMatch[] = [];
    // Every token is checked: a shield covers only the matches that end inside it, never one that starts
    // inside it and runs past its end.
    let cover = -1;
    for (let i = 0; i < tokens.length; i++) {
      cover = this.shieldEnd(tokens, i, cover);
      const m = this.matchAt(tokens, i, cover);
      if (m) {
        out.push(m);
        i = m.to - 1;
      }
    }
    return out;
  }
}

// Words that are capitalised by convention, not names: days, months, titles and forms of address,
// section words, languages and peoples, and common English words a short book may only ever capitalise.
// The per-language reference list of ING-35 replaces the last group at M15. Admins exempt anything else
// per book (BND-26).
const conventional = new Set(
  (
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august " +
    "september october november december mr mrs ms miss sir madam dr st lord lady master chapter book part volume " +
    "act scene canto letter essay poem i ii iii iv v vi vii viii ix x xi xii god gods heaven christmas easter " +
    "english french german latin greek italian spanish roman romans christian christians " +
    "read write see look note let come go take give make know think say tell ask hear one two three first last " +
    "now then here there yes no oh ah alas well what who why how when where which this that these those all " +
    "every each some any many much more most such only also even still yet again ever never always good great " +
    "old new man men woman women world nature life death love time day night truth reason virtue fortune " +
    // Function words: verse flattened into prose capitalises them mid-sentence, and none is a name.
    "the a an and but or nor for so if as at by from in into of off on onto out over to up upon with within " +
    "without about after before between through under not nay yea lo o is are was were be been am do does did " +
    "has have had shall should would can could might must he she it we they you ye thou thee thy thine him her " +
    "his its our their them me my mine us your"
  ).split(" "),
);

/**
 * A block's text with its note markers blanked, offsets kept. The marker is glued to the word before it
 * ("Apollonius7"), which would otherwise hide the word from the index: a name whose first mention carries
 * a note would count as not yet introduced.
 */
function indexText(b: Block): string {
  let text = b.text;
  for (const m of b.marks)
    if (m.kind === "noteref") text = text.slice(0, m.start) + " ".repeat(m.end - m.start) + text.slice(m.end);
  return text;
}

const shortened = /^(.+)'(?:m|ll|ve|re|d|t)$/;
const negated = new Set(
  (
    "don won can didn doesn isn wasn aren weren hasn haven hadn couldn wouldn shouldn mustn needn mightn mayn " +
    "oughtn daren shan ain"
  ).split(" "),
);

/**
 * A shortened form a book capitalises only because "I" is a capital or because of its place ("I'm", "Don't"):
 * never a name. Names with an apostrophe stay ("O'Brien", "Sa'd").
 */
function contraction(norm: string): boolean {
  const stem = shortened.exec(norm)?.[1];
  return norm === "ma'am" || (stem !== undefined && (conventional.has(stem) || negated.has(stem)));
}

/** Proper names found deterministically in counting text (ING-35, readable tier). */
export function deterministicNames(view: TextView): TermContribution[] {
  const capital = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const b of view.blocks) {
    if (!view.counts(b.seq) || b.type === "heading") continue;
    const tokens = tokenize(indexText(b));
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (!t.upper) continue;
      if (t.initial || t.norm.length < 3 || !/\p{L}/u.test(t.norm) || conventional.has(t.norm)) continue;
      if (contraction(t.norm)) continue;
      if (!capital.has(t.norm)) capital.set(t.norm, b.text.slice(t.start, t.end).replace(/['’]s?$/u, ""));
      seen.set(t.norm, (seen.get(t.norm) ?? 0) + 1);
    }
  }
  // A name recurs: one capitalised word mid-sentence is as often a quoted title or an emphasis. A name
  // that is also an ordinary word stays in; buildTermIndex marks it common (BND-26).
  const out: TermContribution[] = [];
  for (const [norm, form] of capital)
    if ((seen.get(norm) ?? 0) >= 2) out.push({ term: form, kind: "name", source: "text" });
  return out;
}

/** Shortest rare term, and the most times it may occur in the book's counting text (ING-35). */
export const rareRules = { minLength: 6, maxInBook: 2 } as const;
const rareEndings = ["s", "es", "ed", "d", "ing", "ly", "er", "ers", "est", "ness"];

/**
 * Rare terms (ING-35): words written in lower case that occur at most twice in the book's counting text
 * and are not ordinary in its language, nor an inflection of an ordinary word. A word of such rarity
 * first met late in a book ("the saltwrack") is as telling as a name.
 */
export function rareWords(view: TextView, reference: WordReference): TermContribution[] {
  const count = new Map<string, number>();
  const lowerSeen = new Map<string, string>();
  for (const b of view.blocks) {
    if (!view.counts(b.seq) || b.type === "heading") continue;
    for (const t of tokenize(indexText(b))) {
      count.set(t.norm, (count.get(t.norm) ?? 0) + 1);
      if (!t.upper && !lowerSeen.has(t.norm)) lowerSeen.set(t.norm, b.text.slice(t.start, t.end));
    }
  }
  const ordinary = (w: string): boolean => {
    if (reference.common(w)) return true;
    for (const x of rareEndings)
      if (w.length - x.length >= 3 && w.endsWith(x)) {
        const stem = w.slice(0, -x.length);
        if (reference.common(stem) || reference.common(`${stem}e`)) return true;
      }
    return false;
  };
  const out: TermContribution[] = [];
  for (const [norm, form] of lowerSeen) {
    if (norm.length < rareRules.minLength || !/^\p{L}+$/u.test(norm)) continue;
    if ((count.get(norm) ?? 0) > rareRules.maxInBook || ordinary(norm)) continue;
    out.push({ term: form, kind: "rare", source: "text" });
  }
  return out;
}

/**
 * Builds the index entries for a version: deterministic names plus contributions, with occurrences.
 * With a language reference list, rare words too (ING-35).
 */
export function buildTermIndex(
  view: TextView,
  contributions: readonly TermContribution[],
  reference?: WordReference | null,
): TermEntry[] {
  // Words that appear in lower case anywhere in counting text are common in this book.
  const lower = new Set<string>();
  for (const b of view.blocks) {
    if (!view.counts(b.seq)) continue;
    for (const t of tokenize(indexText(b))) if (!t.upper) lower.add(t.norm);
  }
  const entries = new Map<string, TermEntry>();
  const rare = reference ? rareWords(view, reference) : [];
  const rareNorms = new Set(rare.map((r) => normaliseTerm(r.term)));
  for (const c of [...deterministicNames(view), ...contributions, ...rare]) {
    const normalised = normaliseTerm(c.term);
    if (!normalised || entries.has(normalised)) continue;
    const words = normalised.split(" ");
    entries.set(normalised, {
      id: termId(view.bookId, normalised),
      term: c.term.trim(),
      normalised,
      kind: c.kind,
      source: c.source,
      entityId: c.entityId ?? null,
      first: null,
      firstOutside: null,
      units: [],
      frequency: 0,
      // A rare term is a lower-case word by definition: it matches in any case. That holds when a facet
      // also contributes the word (a concept's name): the contribution keeps its entity, and the word
      // keeps matching in any case, so extraction never turns screening off for it.
      common: c.kind !== "rare" && !rareNorms.has(normalised) && words.every((w) => lower.has(w)),
    });
  }
  const list = [...entries.values()];
  const byId = new Map(list.map((e) => [e.id, e]));
  const units = new Map(list.map((e) => [e.id, new Set<string>()]));
  const matcher = new Matcher(list.map(matchTerm));
  for (const b of view.blocks) {
    if (!view.counts(b.seq)) continue;
    for (const m of matcher.scanAll(indexText(b))) {
      const e = byId.get(m.term.id)!;
      const at = { seq: b.seq, offset: m.end };
      e.frequency++;
      if (!e.first) e.first = at;
      if (b.unitId) units.get(e.id)!.add(b.unitId);
      else if (!e.firstOutside) e.firstOutside = at;
    }
  }
  for (const e of list) e.units = [...units.get(e.id)!].sort();
  return list.sort((a, b) => a.normalised.localeCompare(b.normalised));
}

/** Whether a term occurs inside one book's boundary (BND-25). */
export function knownWithin(
  e: Pick<TermEntry, "first" | "firstOutside" | "units">,
  b: { kind: "point" | "units" | "whole" | "none"; point: Point | null; unitIds: readonly string[] },
): boolean {
  switch (b.kind) {
    case "whole":
      return true;
    case "none":
      return false;
    case "point":
      return !!e.first && !!b.point && comparePoints(e.first, b.point) <= 0;
    case "units":
      return (
        (!!e.firstOutside && !!b.point && comparePoints(e.firstOutside, b.point) <= 0) ||
        e.units.some((u) => b.unitIds.includes(u))
      );
  }
}

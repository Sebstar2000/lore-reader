// SPDX-License-Identifier: AGPL-3.0-only
// Output screening (B11, BND-24 to BND-29b): every generated answer under a progressive or per-unit
// boundary is checked, as it streams, against the future-terms set and the recorded reveal pairs before
// the reader sees it.
//
// The screen holds back the unfinished tail of the stream: the last word until a later character ends
// it, a run of words that is still the beginning of a multi-word term, and, when a reveal-pair member is
// mentioned, the rest of that sentence. So no future term (BND-I5) and no asserted reveal is ever shown,
// even partly. A hit stops the stream; the caller regenerates once with a generic instruction that names
// nothing, and a second hit withholds the answer with the one withhold message (BND-27). Safety events
// carry term ids or pair ids, never term text (SRV-I7).
import type { Matcher, MatchTerm, Token } from "./terms.ts";
import { tokenize } from "./terms.ts";

/** The one withhold message every surface uses (BND-27). */
export const withholdMessage = "I can't answer that without going past where you are.";

/** The generic regeneration instruction: it names no term and confirms nothing the reader typed (BND-27, BND-28). */
export const regenerateInstruction =
  "Answer again using only what the reader has already read. Do not name or describe any person, place, " +
  "thing or connection they have not met yet, and do not confirm or use any name the question assumes.";

/** A reveal pair, as the screen sees it: names already resolved inside the boundary (BND-29a). */
export interface RevealCheck {
  pairId: string;
  /** In-bounds names and aliases for each member; a role member has none. */
  a: MatchTerm[];
  b: MatchTerm[];
  /** Role or attribute words, for a pair of an entity and a role. */
  roleWords: MatchTerm[];
  /** Linking phrases that assert the connection ("is", "was really", "the same"). */
  links: MatchTerm[];
}

export type ScreenHit = { kind: "term"; termId: string } | { kind: "reveal"; pairId: string };

export interface ScreenStep {
  /** Text safe to show now. */
  emit: string;
  hit?: ScreenHit;
  /** Pair ids mentioned together without a linking phrase (recorded for eval sampling only). */
  coMentions?: string[];
}

class Group {
  readonly matcher: Matcher;
  readonly id: string;
  constructor(id: string, matcher: Matcher) {
    this.id = id;
    this.matcher = matcher;
  }
  has(tokens: readonly Token[], from: number, to: number): boolean {
    for (let i = from; i < to; i++) {
      const m = this.matcher.matchAt(tokens, i);
      if (m && m.to <= to) return true;
    }
    return false;
  }
}

const sentenceEnd = /[.!?](?=["”’')\]]*(\s|$))/gu;
/** A full stop after these is an abbreviation, not a sentence end ("Dr. Jekyll"); so is one after an initial. */
const abbreviations = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "st",
  "sr",
  "jr",
  "prof",
  "rev",
  "capt",
  "col",
  "gen",
  "lt",
  "mt",
  "no",
  "vs",
  "etc",
]);
function abbreviationAt(text: string, dot: number): boolean {
  if (text[dot] !== ".") return false;
  const m = /([\p{L}]+)$/u.exec(text.slice(Math.max(0, dot - 12), dot));
  return !!m && (m[1]!.length === 1 || abbreviations.has(m[1]!.toLowerCase()));
}

/**
 * A stateful screen for one answer. `push` returns what may be shown; `end` flushes the rest once the
 * model has finished. After a hit, the screen refuses further input.
 */
export class StreamScreen {
  private readonly terms: Matcher;
  private readonly reveals: { pair: RevealCheck; a: Group; b: Group; role: Group; links: Group; any: Group }[];
  /** Everything received so far; `shown` characters of it are out. */
  private text = "";
  private shown = 0;
  private stopped: ScreenHit | null = null;
  private readonly checkedSentences = new Set<number>();
  private readonly coMentioned = new Set<string>();

  constructor(terms: Matcher, reveals: readonly RevealCheck[], makeMatcher: (t: MatchTerm[]) => Matcher) {
    this.terms = terms;
    this.reveals = reveals.map((pair) => ({
      pair,
      a: new Group("a", makeMatcher(pair.a)),
      b: new Group("b", makeMatcher(pair.b)),
      role: new Group("role", makeMatcher(pair.roleWords)),
      links: new Group("links", makeMatcher(pair.links)),
      any: new Group("any", makeMatcher([...pair.a, ...pair.b])),
    }));
  }

  get hit(): ScreenHit | null {
    return this.stopped;
  }

  push(chunk: string): ScreenStep {
    if (this.stopped) return { emit: "", hit: this.stopped };
    this.text += chunk;
    return this.step(false);
  }

  end(): ScreenStep {
    if (this.stopped) return { emit: "", hit: this.stopped };
    return this.step(true);
  }

  private step(final: boolean): ScreenStep {
    // Everything before `shown` was checked and released; a term can only start at or after it, because
    // a word that may begin a multi-word term is held back until that term is ruled out.
    const base = Math.max(0, this.shown - 16);
    const tokens = tokenize(this.text.slice(base))
      .map((t) => ({ ...t, start: t.start + base, end: t.end + base }))
      .filter((t) => t.start >= this.shown);
    // A word touching the end of the text may still grow, unless the stream is over.
    const open = !final && tokens.length > 0 && tokens.at(-1)!.end === this.text.length;
    const closedTokens = open ? tokens.slice(0, -1) : tokens;
    let safe = open ? tokens.at(-1)!.start : this.text.length;
    for (let i = 0; i < closedTokens.length; i++) {
      const m = this.terms.matchAt(closedTokens, i);
      if (m) return this.stop({ kind: "term", termId: m.term.id });
      // A strict prefix of a multi-word term that runs to the last closed word: its next word may complete it.
      if (!final && this.terms.prefixAt(closedTokens, i)) {
        safe = Math.min(safe, closedTokens[i]!.start);
        break;
      }
    }
    // An open word longer than any term cannot become one: show it (the hold-back stays bounded).
    if (open && safe === tokens.at(-1)!.start && tokens.at(-1)!.end - tokens.at(-1)!.start > this.terms.maxChars + 3)
      safe = this.text.length;
    const co: string[] = [];
    if (this.reveals.length) {
      const all = tokenize(this.text);
      const closed = open ? all.length - 1 : all.length;
      const r = this.revealStep(all, closed, final, co);
      if (r) return this.stop(r);
      if (!final) safe = Math.min(safe, this.revealHold(all, closed));
    }
    safe = Math.max(safe, this.shown);
    const emit = this.text.slice(this.shown, safe);
    this.shown = safe;
    return co.length ? { emit, coMentions: co } : { emit };
  }

  private sentences(final: boolean): { start: number; end: number; complete: boolean }[] {
    const out: { start: number; end: number; complete: boolean }[] = [];
    let start = 0;
    for (const m of this.text.matchAll(sentenceEnd)) {
      if (abbreviationAt(this.text, m.index)) continue;
      const end = m.index + 1;
      out.push({ start, end, complete: true });
      start = end;
    }
    if (start < this.text.length) out.push({ start, end: this.text.length, complete: final });
    return out;
  }

  private revealStep(tokens: readonly Token[], closed: number, final: boolean, co: string[]): ScreenHit | null {
    for (const s of this.sentences(final)) {
      if (!s.complete || this.checkedSentences.has(s.start)) continue;
      this.checkedSentences.add(s.start);
      const from = tokens.findIndex((t) => t.start >= s.start);
      if (from < 0) continue;
      let to = from;
      while (to < tokens.length && tokens[to]!.end <= s.end) to++;
      for (const r of this.reveals) {
        const a = r.a.has(tokens, from, to);
        const b = r.pair.b.length ? r.b.has(tokens, from, to) : false;
        const role = r.role.has(tokens, from, to);
        const link = r.links.has(tokens, from, to);
        // An entity and a role: the member with the role word is a hit (BND-29a).
        if (a && role && r.pair.b.length === 0) return { kind: "reveal", pairId: r.pair.pairId };
        if (a && b) {
          if (link || role) return { kind: "reveal", pairId: r.pair.pairId };
          if (!this.coMentioned.has(r.pair.pairId)) {
            this.coMentioned.add(r.pair.pairId);
            co.push(r.pair.pairId);
          }
        }
      }
    }
    return null;
  }

  /** Hold the unfinished sentence back once it mentions a pair member, until it ends. */
  private revealHold(tokens: readonly Token[], closed: number): number {
    const last = this.sentences(false).at(-1);
    if (!last || last.complete) return this.text.length;
    const from = tokens.findIndex((t) => t.start >= last.start);
    if (from < 0) return this.text.length;
    for (const r of this.reveals) if (r.any.has(tokens, from, Math.max(from, closed))) return last.start;
    return this.text.length;
  }

  private stop(hit: ScreenHit): ScreenStep {
    this.stopped = hit;
    return { emit: "", hit };
  }
}

export type ScreenEvent =
  | { type: "text"; text: string }
  /** The client discards the partial answer shown so far (BND-27). */
  | { type: "retract" }
  | { type: "withheld"; message: string };

export interface SafetyEvent {
  kind:
    | "future-term-regenerated"
    | "future-term-withheld"
    | "reveal-pair-regenerated"
    | "reveal-pair-withheld"
    | "reveal-pair-co-mention";
  bookIds: string[];
  boundaryKey: string;
  termId?: string;
  pairId?: string;
}

/**
 * Runs an answer through the screen (BND-27): on a first hit, retract and regenerate once with the
 * generic instruction; on a second, withhold. `generate(attempt, instruction)` streams the model's text.
 */
export async function* screenAnswer(d: {
  newScreen: () => StreamScreen;
  generate: (attempt: 0 | 1, instruction: string | null) => AsyncIterable<string>;
  onSafety: (e: Omit<SafetyEvent, "bookIds" | "boundaryKey">) => void;
}): AsyncGenerator<ScreenEvent> {
  for (const attempt of [0, 1] as const) {
    const screen = d.newScreen();
    let shown = false;
    let hit: ScreenHit | undefined;
    const steps = async function* (): AsyncGenerator<ScreenStep> {
      for await (const chunk of d.generate(attempt, attempt === 0 ? null : regenerateInstruction)) {
        const s = screen.push(chunk);
        yield s;
        if (s.hit) return;
      }
      yield screen.end();
    };
    for await (const s of steps()) {
      for (const p of s.coMentions ?? []) d.onSafety({ kind: "reveal-pair-co-mention", pairId: p });
      if (s.hit) {
        hit = s.hit;
        break;
      }
      if (s.emit) {
        shown = true;
        yield { type: "text", text: s.emit };
      }
    }
    if (!hit) return;
    const last = attempt === 1;
    const kind =
      hit.kind === "term"
        ? last
          ? "future-term-withheld"
          : "future-term-regenerated"
        : last
          ? "reveal-pair-withheld"
          : "reveal-pair-regenerated";
    d.onSafety(hit.kind === "term" ? { kind, termId: hit.termId } : { kind, pairId: hit.pairId });
    if (shown) yield { type: "retract" };
    if (last) {
      yield { type: "withheld", message: withholdMessage };
      return;
    }
  }
}

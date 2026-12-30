// SPDX-License-Identifier: AGPL-3.0-only
// The one context assembly engine (boundary-and-context §4.5, BND-30 to BND-39). Every surface is a recipe
// over it; there is no raw-text fallback, and on failure the request fails visibly with a ContextError.
//
// It reads book knowledge only through the bounded data layer (B3): a Boundary is required, and every
// candidate comes from a layer operation that already filtered it. It then:
//   1. validates the voice (available in bounds) and the selection (BND-34);
//   2. gathers candidates from every layer first (persona snapshots and facts, history filtered by its
//      boundary stamps, vector and lexical passages, the text just before the reader point, facts about
//      entities the question names), applies the voice's horizon (which only narrows, B10), and
//      deduplicates at block level, so overlapping passages become one excerpt;
//   3. runs context lint against the future-terms set (BND-29), dropping and reporting hits;
//   4. sizes the budget for this turn (BND-37) and allocates: fixed parts, then floors, then surplus by
//      score across every layer (BND-35);
//   5. renders layers in stability order (BND-32) with numbered citation handles, and returns the model
//      input, the citation map and the trace (BND-42).
import { createHash } from "node:crypto";
import { comparePoints, type Point } from "@lore/api";
import type { Boundary } from "../boundary/service.ts";
import type { Citation } from "../boundary/knowledge.ts";
import type { BoundaryStamp, BoundedData, Flags } from "../boundary/layer.ts";
import { lexicalTerms } from "../boundary/lexical.ts";
import type { Horizon, HorizonItem } from "../boundary/horizon.ts";
import { turnScope, type Part, type TurnScope } from "../ai/types.ts";
import { KindClassifier, type KindResult } from "./kinds.ts";
import type { Recipe } from "./recipes.ts";
import { BookWords, relevance, wordForms } from "./relevance.ts";
import { estimateCount, TokenCache, type CountFn, type CountMethod } from "./tokens.ts";

export const traceVersion = 1;

// ---- Inputs ------------------------------------------------------------------------------------------

/**
 * A voice as conversation hands it over (BND-31, CONV-1): identity, stance, source scope, an optional
 * horizon, and the persona data priorities its facet declares (BND-38). The engine never branches on an
 * identity, profile or genre name; it only follows these priorities.
 */
export interface VoiceInput {
  /** The voice descriptor id from `BoundedData.voices` (`book:<id>`, `entity:<book>:<entity>`). */
  id: string;
  identity: string;
  stance: string;
  persona: PersonaPlan;
  /** What the voice may know of what the layer serves (B10), from `BoundedData.horizon`. */
  horizon?: Horizon;
}

export interface PersonaPlan {
  /** Snapshots the voice speaks from (dossier, recap, argument state), most important first. */
  snapshots: { kind: string; subjectId: string; required?: boolean }[];
  /**
   * Snapshot kinds about entities the question names (a dossier, FIC-3), served as persona data after
   * `snapshots`. A voice that must not see them (a character voice and the reader's dossier) leaves them out.
   */
  namedSnapshots?: string[];
  /**
   * Facts to include as persona data; `samples` marks verbatim dialogue samples (their own floor). With
   * `match: "question"` only the facts that share the question's words are taken, the nearest first (an
   * author's positions on what is asked); otherwise the latest.
   */
  facts: { facet?: string; types?: string[]; entityIds?: string[]; samples?: boolean; match?: "question" }[];
  /**
   * Tell the model which of the question's words occur nowhere in what it may use, so silence is said and
   * not filled (G5, CONV-39). Retrieval always finds something, near or not.
   */
  absentWords?: boolean;
}

/**
 * The unit the reader asks about ("ask about this essay", philosophy-and-essays §4.1): a ranking hint that
 * prefers its passages without leaving others out, or, with `only`, everything the answer may draw on.
 */
export interface UnitFocus {
  bookId: string;
  unitId: string;
  only?: boolean;
}

/** Persona instructions composed by conversation (CONV-3): the rules-and-identity layer. */
export interface Rules {
  text: string;
  /** Template names and source hashes, recorded on the turn and in the trace. */
  templates: { name: string; sha: string }[];
}

/**
 * What a reply by a voice with a horizon rested on, by id and place, never its text. What a character may know
 * can shrink without the reader moving (a better extraction, a fact learned to be someone else's), so a reply
 * goes back to the model only while the voice may still have all of this (B10).
 */
export interface Evidence {
  /** Runs of blocks per book, as first and last. */
  blocks: { bookId: string; contentVersion: string; runs: [number, number][] }[];
  facts: string[];
  /** Id and a hash of the text: a new extraction keeps a snapshot's id and rewrites it. */
  snapshots: string[];
}

export interface HistoryTurn {
  id: string;
  speaker: "user" | "assistant";
  text: string;
  /** The boundary the turn was made under (Turn.`boundaryAt`). */
  stamp: readonly BoundaryStamp[];
  /** The unit the exchange was kept to, when the reader limited it to one (§4.1). */
  only?: { bookId: string; unitId: string };
  /** Where in `text` a reply went outside the book, with the year of that knowledge (G3). */
  outside?: readonly { from: number; to: number; date?: string }[];
  /** What a reply cited: where the search for a question that follows it starts. */
  cited?: readonly { bookId: string; contentVersion: string; start: Point; end: Point }[];
  /** What a reply by a voice with a horizon was given; null when it was made before this was kept. */
  evidence?: Evidence | null;
  /** A summary of older turns carries the widest stamp of its inputs (BND-33). */
  summary?: boolean;
}

/** Loads a conversation's turns, oldest first, from the server's store (BND-33: never from the client). */
export type HistorySource = (conversationId: string, limit: number) => readonly HistoryTurn[];

export interface AssembleInput {
  voice: VoiceInput;
  rules: Rules;
  boundary: Boundary;
  question: string;
  selection?: { bookId: string; start: Point; end: Point };
  unitFocus?: UnitFocus;
  /** How that unit is named to the model. */
  unitName?: string;
  /** This answer may use outside material: earlier outside arguments stay in history, marked. Default no. */
  outside?: boolean;
  conversationId?: string;
  /** The question's own turn, when it is already stored (answering again): history ends just before it. */
  askedIn?: string;
  /** The cut-off answer to go on with, as it will be sent: counted here, and refused if it may not be sent now. */
  draft?: { text: string; evidence?: Evidence | null };
  recipe: Recipe;
  /** The most input the user's budget allows for this turn (RL3), if the caller computed one. */
  userMaxInputTokens?: number;
  /**
   * The turn this context is for (AI-19, AI-20): classification and retrieval calls carry its payer, caps
   * and cancel signal, and the question is embedded once per space. Absent: a scope for this assembly only.
   */
  turn?: TurnScope;
}

export interface AssemblerDeps {
  bounded: BoundedData;
  history?: HistorySource;
  classifier?: KindClassifier;
  /** Counts for the bound chat model; absent means the estimate. */
  count?: { model: () => string; fn: CountFn; method: CountMethod };
  /** The bound chat model's window and output limit, when one is bound. */
  window?: () => { contextWindow: number; maxOutput: number } | null;
  /** The most the instance sends as all of the text, in tokens, in place of the recipe's; 0 for never (BND-37). */
  wholeText?: () => number;
  /** Whether a book has vectors (the searchable tier); below it, grounding is lexical only (BND-39). */
  searchable?: (bookId: string) => boolean;
  clock?: () => number;
}

// ---- Outputs -----------------------------------------------------------------------------------------

export interface Candidate {
  /** Stable id: `snapshot:<id>`, `fact:<id>`, `block:<book>:<seq>`, `turn:<id>`, `selection`. */
  id: string;
  kind: "snapshot" | "fact" | "sample" | "block" | "turn" | "selection";
  layer: 2 | 3 | 4 | 5;
  bookId: string | null;
  contentVersion: string | null;
  stamp: Point | null;
  citations: Citation[];
  entityIds: string[];
  score: number;
  /** Which retrieval found it: vector, lexical, recent, neighbour, entity, persona, history. */
  sources: string[];
  text: string;
  flags: Flags;
  tokens: number;
  /** The snapshot kind, for a snapshot. */
  type?: string;
  /** Block candidates: the block's seq and shown end. */
  seq?: number;
  end?: Point;
}

export interface TraceItem {
  kind: Candidate["kind"] | "rules" | "question" | "excerpt";
  id: string;
  bookId: string | null;
  stamp: Point | null;
  citations: Citation[];
  score: number;
  tokens: number;
  flags: Flags | null;
  handle?: number;
  sources?: string[];
}

export interface ContextTrace {
  version: number;
  recipe: string;
  boundary: {
    key: string;
    mode: string;
    books: {
      bookId: string;
      contentVersion: string;
      policy: string;
      kind: string;
      point: Point | null;
      unitIds: string[];
      readerPoint: Point;
    }[];
  };
  voice: { id: string; identity: string; stance: string };
  templates: string[];
  horizon: { id: string; removed: number } | null;
  budget: {
    kind: KindResult["kind"];
    kindMethod: KindResult["method"];
    window: number;
    windowSource: "model" | "recipe";
    reservedOutput: number;
    recipeCap: number;
    inBoundsTokens: number;
    /** Everything in bounds was sent, so nothing was left to a search. */
    whole: boolean;
    userLimit: number | null;
    budget: number;
    fixed: number;
    used: number;
    tokenizer: CountMethod;
  };
  layers: { layer: number; name: string; items: TraceItem[] }[];
  droppedForBudget: TraceItem[];
  lint: { id: string; termId: string }[];
  /** Filled by the turn pipeline (BND-27, BND-28); empty for an offline run. */
  screening: { kind: string; termId?: string; pairId?: string }[];
  degraded: string[];
  inputHash: string;
  /** Milliseconds spent assembling, excluding provider calls the engine does not make. */
  ms: number;
}

export interface CitationEntry {
  handle: number;
  bookId: string;
  contentVersion: string;
  start: Point;
  end: Point;
  kind: Candidate["kind"] | "excerpt";
  ids: string[];
  /** The text the model was shown under this handle (for quotation and citation checks, G1, G2). */
  text: string;
}

export interface Assembly {
  parts: Part[];
  citationMap: CitationEntry[];
  trace: ContextTrace;
  /** For a voice with a horizon: what its reply will rest on, kept with the reply (B10). */
  evidence: Evidence | null;
  /** Shown grounding excerpts in handle order (for checks and the eval harness). */
  excerpts: { handle: number; bookId: string; blockIds: string[]; start: Point; end: Point; text: string }[];
}

export type ContextErrorCode =
  | "selection-outside-boundary"
  | "selection-outside-horizon"
  | "selection-outside-scope"
  | "voice-unavailable"
  | "capability-missing"
  | "budget-refused"
  | "draft-outdated";

export class ContextError extends Error {
  readonly code: ContextErrorCode;
  constructor(code: ContextErrorCode, message: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
  }
}

// ---- The engine --------------------------------------------------------------------------------------

/** Reciprocal-rank fusion constant: scores from every source and layer share one scale. */
const rrf = 60;
const rankScore = (rank: number): number => 1 / (rrf + rank);

export const headers = {
  persona: "What you know as of the reader's place (cite by number):",
  grounding: "Passages and facts from the book, each with its own number (cite them by number; […] marks a gap):",
  whole:
    "All of the text you may draw on, in order, each paragraph with its own number (cite them by number; […] marks a gap):",
  empty: "No passages from the book were found for this question.",
  selection: "The reader selected this passage",
  words: "The reader selected the words between ⟦ and ⟧ here",
  apparatus: "a note or introduction, not the author's own text",
  focus: "The reader is asking about",
  absent:
    "Words of the question that are not the text's own (it may still speak of the matter in other words; look at the passages first)",
} as const;

function labelOf(f: Flags): string {
  const l: string[] = [];
  if (f.forward) l.push("later in the book");
  if (f.unstarted) l.push("from a book the reader has not started");
  if (f.outside) l.push("outside knowledge");
  return l.length ? ` (${l.join("; ")})` : "";
}

/** Said beside a line that shows how the voice speaks, so the model does not take it for a passage about them. */
const sampleLabel = " (your own words in the book, showing how you speak)";

/** Room for what may follow the context: the framing of its parts, and a request to answer again (BND-27). */
const closingTokens = 160;
/** What stands around one passage once written out: its number, its label and the mark for a gap. */
const framed = (c: { text: string; flags: Flags }): string => `\n\n[…]\n\n[999]${labelOf(c.flags)} ${c.text}`;

/** How much of its paragraph is shown on each side of a selection that is to be explained. */
const placeChars = 400;

/** Cut a long block at a word before `max` characters. */
function cutBlock(text: string, max: number): string {
  if (text.length <= max) return text;
  let i = max;
  while (i > 0 && /[\p{L}\p{N}'’]/u.test(text[i]!)) i--;
  return text.slice(0, i > max / 2 ? i : max).trimEnd();
}

/** Finds words as they stand in a text, whole and in any case; null when there is nothing to look for. */
function wholeWords(words: string): RegExp | null {
  const parts = words.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  if (!parts.length) return null;
  const inner = parts.map((w) => w.replace(/['’]/g, "['’]")).join("[^\\p{L}\\p{N}]+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${inner}(?![\\p{L}\\p{N}])`, "iu");
}

/** The part of a block that ends at `end`, from a word start at most `max` characters before it. */
function cutBefore(text: string, end: number, max: number): { from: number; text: string } {
  let from = Math.max(0, end - max);
  if (from > 0) {
    const word = /[\p{L}\p{N}'’]/u;
    let i = from;
    while (i < end && word.test(text[i - 1]!) && word.test(text[i]!)) i++;
    while (i < end && /\s/.test(text[i]!)) i++;
    if (i < end) from = i;
  }
  return { from, text: text.slice(from, end) };
}

/** This much of the last answer helps say whom and what a follow-up is about; more would drown the question. */
const answerChars = 400;

/** An earlier question this long, at most, goes into a follow-up's search. */
const priorChars = 400;

/**
 * And this much of the question itself with it. An embedding model reads only the start of a long text (the
 * bundled one 510 tokens), so what came before must leave room for what is asked now.
 */
const askedChars = 900;

/** With this many words that carry meaning, a question says what it is about... */
const statedWords = 3;
/** ...and its searches with what came before count for this much of a full one. */
const statedWeight = 0.1;

/** The exchange just before this question, of the turns that may be used now; null when there is none. */
function lastExchange(
  history: readonly HistoryTurn[],
): { question: string; answer: string; cited: NonNullable<HistoryTurn["cited"]> } | null {
  const i = history.findLastIndex((t) => t.speaker === "user");
  if (i < 0) return null;
  const reply = history.slice(i + 1).find((t) => t.speaker === "assistant");
  return { question: history[i]!.text, answer: reply?.text ?? "", cited: reply?.cited ?? [] };
}

/** Every item once, those that divide the list most evenly first: the last, the first, the middle, and so on. */
function spread<T>(xs: readonly T[]): T[] {
  const out = new Set<T>();
  for (let step = Math.max(1, xs.length - 1); ; step = Math.floor(step / 2)) {
    for (let i = xs.length - 1; i >= 0; i -= step) out.add(xs[i]!);
    if (step <= 1) return [...out];
  }
}

/** Where a block candidate's shown text starts. */
const startOf = (c: Candidate): Point => c.citations[0]!.start;

/** A model's window up to this size is used whole: there is too little of it to hold any back. */
const smallWindow = 8_000;

/** What the floors for everything but the text keep, in tokens. */
const reserved = (r: Recipe): number => r.floors.persona + r.floors.samples + r.floors.history;

/** Under this many characters, what is left of the reader's paragraph says too little to be worth showing. */
const minPageChars = 80;

/**
 * An earlier turn as the model may have it now. What a reply added from outside the book is taken out when
 * this answer keeps to the text, and is marked as it was written when it does not (G3, CONV-41).
 */
function historyText(t: HistoryTurn, outside: boolean): string {
  let text = t.text;
  for (const s of [...(t.outside ?? [])].sort((x, y) => y.from - x.from)) {
    const said = outside && s.date ? `<outside date="${s.date}">${text.slice(s.from, s.to)}</outside>` : "";
    text = text.slice(0, s.from) + said + text.slice(s.to);
  }
  return text.trim();
}

const snapshotKey = (id: string, text: string): string =>
  `${id}#${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;

/** What this context gives a reply to rest on, and what the earlier replies in it rested on. */
function evidenceOf(chosen: Iterable<Candidate>, earlier: readonly (Evidence | null | undefined)[]): Evidence {
  const facts = new Set<string>();
  const snapshots = new Set<string>();
  const books = new Map<string, { bookId: string; contentVersion: string; seqs: Set<number> }>();
  const block = (bookId: string, contentVersion: string, from: number, to: number): void => {
    let x = books.get(bookId);
    if (!x) books.set(bookId, (x = { bookId, contentVersion, seqs: new Set() }));
    for (let s = from; s <= to; s++) x.seqs.add(s);
  };
  for (const c of chosen) {
    if (c.kind === "fact" || c.kind === "sample") facts.add(c.id.slice("fact:".length));
    // Each kind of snapshot is given with its kind's name before its text.
    else if (c.kind === "snapshot") snapshots.add(snapshotKey(c.id, c.text.slice(c.text.indexOf(": ") + 2)));
    // A note or introduction is the reader's to show: no voice's knowledge covers it.
    else if (c.kind !== "turn" && !c.sources.includes("apparatus"))
      for (const r of c.citations) block(c.bookId!, c.contentVersion!, r.start.seq, r.end.seq);
  }
  for (const e of earlier) {
    e?.facts.forEach((x) => facts.add(x));
    e?.snapshots.forEach((x) => snapshots.add(x));
    e?.blocks.forEach((x) => x.runs.forEach(([from, to]) => block(x.bookId, x.contentVersion, from, to)));
  }
  return {
    blocks: [...books.values()].map(({ seqs, ...x }) => {
      const runs: [number, number][] = [];
      for (const s of [...seqs].sort((p, q) => p - q)) {
        const last = runs.at(-1);
        if (last && last[1] + 1 === s) last[1] = s;
        else runs.push([s, s]);
      }
      return { ...x, runs };
    }),
    facts: [...facts].sort(),
    snapshots: [...snapshots].sort(),
  };
}

export class Assembler {
  private readonly d: AssemblerDeps;
  private readonly tokens = new TokenCache();
  private readonly words = new BookWords();
  private readonly classifier: KindClassifier;

  constructor(d: AssemblerDeps) {
    this.d = d;
    this.classifier = d.classifier ?? new KindClassifier();
  }

  /** Drops what is kept of a book that was deleted or changed. */
  forget(bookId: string): void {
    this.words.forget(bookId);
  }

  /** How near each of a book's items is to a question; the question's own words are not kept. */
  private near(question: string, items: readonly { bookId: string; text: string }[]): number[] {
    return relevance(
      question,
      items.map((x) => x.text),
      (t, i) => this.words.of(items[i]!.bookId, t),
    );
  }

  /** Cuts a page block, in place, to the longest part ending at `readTo` that fits `room` tokens, if any does. */
  private shortenPage(c: Candidate, readTo: number, room: number, tok: (s: string) => number): void {
    const from = startOf(c).offset;
    const text = c.text.slice(0, readTo - from);
    let max = Math.floor((text.length * room) / Math.max(1, tok(text)));
    for (; max >= minPageChars; max = Math.floor(max * 0.9)) {
      const cut = cutBefore(text, text.length, max);
      const tokens = tok(cut.text);
      if (tokens > room) continue;
      const start = { seq: c.seq!, offset: from + cut.from };
      const end = { seq: c.seq!, offset: readTo };
      Object.assign(c, { text: cut.text, tokens, stamp: end, end, citations: [{ start, end }] });
      return;
    }
  }

  /**
   * Whether a voice may still have everything an assembly gave it. New knowledge can arrive while an assembly
   * waits for a search, or while a first try at an answer runs: ask with the voice as it is now before sending.
   */
  stillHolds(b: Boundary, voice: VoiceInput, a: Assembly): boolean {
    return !a.evidence || this.stillKnown(b, voice)(a.evidence);
  }

  /** A check of what a voice's earlier replies rested on against what it may know now (B10). */
  private stillKnown(b: Boundary, voice: VoiceInput): (e: Evidence | null | undefined) => boolean {
    const h = voice.horizon;
    if (!h) return () => true;
    let states: Set<string> | null = null;
    return (e) => {
      if (!e) return false;
      const item = (id: string, kind: "fact" | "snapshot", bookId: string): boolean =>
        h.keep({ id, kind, bookId, entityIds: [] });
      const books = b.books.map((x) => x.bookId);
      states ??= new Set(
        voice.persona.snapshots
          .flatMap((p) => this.d.bounded.snapshot(b, p.kind, p.subjectId, true))
          .filter((s) => item(`snapshot:${s.item.id}`, "snapshot", s.bookId))
          .map((s) => snapshotKey(`snapshot:${s.item.id}`, s.item.text)),
      );
      return (
        e.facts.every((id) => books.some((x) => item(id, "fact", x))) &&
        e.snapshots.every((k) => states!.has(k)) &&
        e.blocks.every(
          (x) =>
            b.books.find((y) => y.bookId === x.bookId)?.contentVersion === x.contentVersion &&
            x.runs.every(([from, to]) => {
              for (let seq = from; seq <= to; seq++)
                if (
                  !h.keep({
                    id: `block:${x.bookId}:${seq}`,
                    kind: "block",
                    bookId: x.bookId,
                    entityIds: [],
                    seqs: [seq],
                  })
                )
                  return false;
              return true;
            }),
        )
      );
    };
  }

  private count(text: string): { tokens: number; exact: boolean } {
    const c = this.d.count;
    if (!c) return this.tokens.count("estimate", text, estimateCount);
    let model: string;
    try {
      model = c.model();
    } catch {
      return this.tokens.count("estimate", text, estimateCount);
    }
    return this.tokens.count(model, text, (t) => {
      try {
        return c.fn(t);
      } catch {
        return estimateCount(t);
      }
    });
  }

  async assemble(input: AssembleInput): Promise<Assembly> {
    const t0 = (this.d.clock ?? performance.now.bind(performance))();
    const { boundary: b, recipe, voice } = input;
    const L = this.d.bounded;
    const turn = input.turn ?? turnScope();

    // 1. Voice and selection.
    const voices = L.voices(b);
    if (!voices.some((v) => v.id === voice.id))
      throw new ContextError("voice-unavailable", "the voice is not available at this boundary");
    if (recipe.needsSelection && !input.selection)
      throw new ContextError("selection-outside-boundary", "this recipe needs a selection");
    let selection: Candidate | null = null;
    if (input.selection) {
      const s = L.selection(b, input.selection.bookId, { start: input.selection.start, end: input.selection.end });
      if (!s) throw new ContextError("selection-outside-boundary", "the selection ends past the boundary");
      // The selection is the one thing the reader puts in front of the voice, so a passage the voice was
      // not there for is refused by name rather than quietly dropped (BND-22, FIC-I1).
      const seqs: number[] = [];
      for (let q = input.selection.start.seq; q <= input.selection.end.seq; q++) seqs.push(q);
      if (
        voice.horizon &&
        !voice.horizon.keep({
          id: "selection",
          kind: "selection",
          bookId: input.selection.bookId,
          entityIds: [],
          seqs: s.apparatus ? [] : seqs,
        })
      )
        throw new ContextError("selection-outside-horizon", "the voice does not know that passage");
      selection = {
        id: "selection",
        kind: "selection",
        layer: 5,
        bookId: input.selection.bookId,
        contentVersion: s.contentVersion,
        stamp: s.apparatus ? null : input.selection.end,
        citations: [{ start: input.selection.start, end: input.selection.end }],
        entityIds: [],
        score: Infinity,
        sources: [s.apparatus ? "apparatus" : "selection"],
        text: s.text,
        flags: s.flags,
        tokens: 0,
      };
    }

    // The focused unit's in-bounds text. A unit with none is ahead of the reader: there is nothing to
    // prefer, and nothing at all to answer from when it is the whole scope.
    const focus = input.unitFocus;
    const unitText = focus ? L.text(b, focus.bookId).filter((t) => t.unitId === focus.unitId && t.text.trim()) : [];
    const inUnit = new Set(unitText.map((t) => t.seq));
    if (focus?.only && !unitText.length)
      throw new ContextError("selection-outside-boundary", "the piece asked about is past the boundary");
    // One scope for every layer: a passage from another piece contradicts "from this part only", so it is
    // refused rather than answered from more than the reader allowed.
    const scoped = (bookId: string, r: Citation): boolean =>
      bookId === focus!.bookId && r.start.seq >= unitText[0]!.seq && r.end.seq <= unitText.at(-1)!.seq;
    if (focus?.only && input.selection && !scoped(input.selection.bookId, input.selection))
      throw new ContextError("selection-outside-scope", "the selection is not in the piece the answer is kept to");
    /** A summary tells of all it was made from, whatever it cites, so only the unit's own can be kept to it. */
    const ofUnit = (s: { bookId: string; item: { scopeKind: string; unitId?: string | null } }): boolean =>
      s.item.scopeKind === "unit" && s.bookId === focus!.bookId && s.item.unitId === focus!.unitId;

    // Context lint (BND-29) comes before any search is made: a search is sent to an embedding model, which may
    // be another company's. The reader's own question is theirs and is not linted.
    const early: { id: string; termId: string }[] = [];
    const clean = <T extends { id: string; text: string }>(items: readonly T[]): T[] => {
      const r = L.lintContext(b, items);
      early.push(...r.dropped);
      return r.kept;
    };
    if (selection && !clean([selection]).length) {
      // Its words are also the question here, so there is nothing left to ask: a note can name what is to come.
      if (recipe.term) throw new ContextError("selection-outside-boundary", "the selection names something from later");
      selection = null;
    }

    // Which of the places that use the words was meant: a "bank" by a river and one with money in it are the same
    // selection without the sentence around it, and nothing else sent says which it was. It is part of the
    // question, so no budget or ranking can drop it.
    let place: string | null = null;
    if (recipe.term && selection && input.selection) {
      const { bookId, start, end } = input.selection;
      // The marks are Lore's: a book that has them too could otherwise move where the words seem to be.
      const text = L.paragraph(b, bookId, start.seq)?.replace(/[⟦⟧]/g, " ") ?? null;
      if (text !== null && start.seq === end.seq && end.offset <= text.length) {
        const from = Math.max(0, start.offset - placeChars);
        const lead =
          from > 0 ? cutBefore(text, start.offset, placeChars) : { from: 0, text: text.slice(0, start.offset) };
        const tail = cutBlock(text.slice(end.offset), placeChars);
        const more = end.offset + tail.length < text.trimEnd().length;
        const around = `${lead.text}${text.slice(start.offset, end.offset)}${tail}`;
        // A note can name what is still to come beside the words, as well as in them.
        if (clean([{ id: "place", text: around }]).length)
          place = `${lead.from > 0 ? "… " : ""}${lead.text}⟦${text.slice(start.offset, end.offset)}⟧${tail}${more ? " …" : ""}`;
      }
    }

    /** How far back from the reader each block of the page on screen is, 0 the nearest. */
    const pageRank = new Map<string, number>();
    /** Where the reader is in a block of the page: the end of what is on screen, or the end of the block. */
    const readTo = (bookId: string, seq: number, length: number): number => {
      const at = b.books.find((e) => e.bookId === bookId)!.readerPoint;
      return at.seq === seq && at.offset > 0 ? Math.min(at.offset, length) : length;
    };

    // The most this turn may send (BND-37): the model's window less its answer, the user's budget, and the
    // recipe's own size. A small window is not filled, so a local model stays quick and keeps to the point.
    let exact = true;
    const tok = (s: string): number => {
      const r = this.count(s);
      if (!r.exact) exact = false;
      return r.tokens;
    };
    const rulesTokens = tok(input.rules.text);
    const questionTokens = tok(input.question);
    const draftTokens = input.draft ? tok(input.draft.text) : 0;
    const fixed =
      rulesTokens +
      questionTokens +
      draftTokens +
      (selection ? tok(place ?? selection.text) : 0) +
      (recipe.term
        ? tok(`${headers.persona}\n\n${headers.whole}\n\n${headers.words} [999] (${headers.apparatus}):\n""\n\n`) +
          closingTokens
        : 0);
    const model = this.d.window?.() ?? null;
    const reservedOutput = Math.min(recipe.budget.maxOutputTokens, model?.maxOutput ?? Infinity);
    const window = (model?.contextWindow ?? recipe.budget.fallbackWindow) - reservedOutput;
    const chars = [...L.inBoundsChars(b).values()].reduce((n, x) => n + x, 0);
    const inBoundsTokens = Math.ceil(chars / 4);
    const userLimit = input.userMaxInputTokens ?? null;
    const f = recipe.floors;
    const share = Math.max(Math.floor(window * recipe.budget.windowShare), Math.min(window, smallWindow));
    const limit = Math.min(share, userLimit ?? Infinity);
    const set = this.d.wholeText?.() ?? recipe.budget.whole;
    const wholeSize = recipe.term ? Math.min(set, recipe.budget.whole) : set;
    const wholeLimit = Math.min(limit, wholeSize);
    // Refused before any search, which would send the text to an embedding model for nothing.
    if (fixed > Math.max(wholeLimit, Math.min(limit, recipe.budget.usual)))
      throw new ContextError("budget-refused", "the question and selection do not fit this turn's budget");
    /** Everything the voice may use fits, so all of it is sent. */
    let whole = false;

    // 2. Gather.
    const candidates: Candidate[] = [];
    const degraded: string[] = [];
    const mk = (c: Omit<Candidate, "tokens">): Candidate => ({ ...c, tokens: 0 });
    // The horizon (B10, BND-I4) is a filter over what the layer served, so it can only remove. It runs as
    // each list is gathered, before the list is cut to size, so what a voice may not know never crowds out
    // what it does.
    const horizon = voice.horizon;
    const beyond = new Set<string>();
    const known = (c: HorizonItem, id: string): boolean => {
      if (!horizon || horizon.keep(c)) return true;
      beyond.add(id);
      return false;
    };
    const knownFact = (f: { bookId: string; item: { id: string; entities: string[] } }): boolean =>
      known({ id: f.item.id, kind: "fact", bookId: f.bookId, entityIds: f.item.entities }, `fact:${f.item.id}`);
    const knownBlock = (bookId: string, seq: number): boolean =>
      known(
        { id: `block:${bookId}:${seq}`, kind: "block", bookId, entityIds: [], seqs: [seq] },
        `block:${bookId}:${seq}`,
      );
    /** Look further when a horizon will take some of what is found. */
    const wide = horizon ? 4 : 1;

    /** Whether the voice may still have everything a reply rested on; one that does not say cannot be checked. */
    const rests = this.stillKnown(b, voice);

    let history: HistoryTurn[] = [];
    let historyLeftOut = 0;
    if (recipe.layers.history && input.conversationId && this.d.history) {
      let all = this.d.history(input.conversationId, recipe.historyTurns);
      // Asked again: the question is sent as the question, and the answer being replaced or gone on with is not
      // history either.
      const own = all.findIndex((t) => t.id === input.askedIn);
      if (own >= 0) all = all.slice(0, own);
      // B5, BND-33: only turns whose boundary stamp the current Boundary contains.
      // Kept to one unit, only exchanges kept to the same one: what others drew on cannot be told apart.
      history = all
        .filter((t) => L.containsStamp(b, t.stamp))
        .filter((t) => !focus?.only || (t.only?.bookId === focus.bookId && t.only.unitId === focus.unitId))
        .filter((t) => t.speaker === "user" || rests(t.evidence))
        .map((t) => ({ ...t, text: historyText(t, input.outside === true) }))
        .filter((t) => t.text);
      historyLeftOut = all.length - history.length;
      const sound = new Set(clean(history.map((t) => ({ id: `turn:${t.id}`, text: t.text }))).map((t) => t.id));
      history = history.filter((t) => sound.has(`turn:${t.id}`));
      history.forEach((t, i) =>
        candidates.push(
          mk({
            id: `turn:${t.id}`,
            kind: "turn",
            layer: 3,
            bookId: null,
            contentVersion: null,
            // The turn's boundary stamp (its first book's point) for the trace; never its words.
            stamp: t.stamp[0]?.point ?? null,
            citations: [],
            entityIds: [],
            score: rankScore(history.length - 1 - i),
            sources: ["history"],
            text: t.text,
            flags: { forward: false, unstarted: false, outside: false, hindsight: false },
          }),
        ),
      );
    }

    if (input.draft && (!rests(input.draft.evidence) || !clean([{ id: "draft", text: input.draft.text }]).length))
      throw new ContextError("draft-outdated", "the answer rests on something this voice may not use now");

    // When all the voice may use of the books is short enough to send, nothing is left for a search to miss, so no
    // passages are searched for. What it may not use is taken out first: a small part in a long book is short.
    let all: { bookId: string; seq: number; text: string }[] = [];
    if (recipe.layers.grounding && wholeLimit > fixed + reserved(recipe)) {
      const may = (bookId: string, seq: number): boolean =>
        !horizon || horizon.keep({ id: `block:${bookId}:${seq}`, kind: "block", bookId, entityIds: [], seqs: [seq] });
      const room = wholeLimit - fixed - reserved(recipe);
      all = b.books
        .flatMap((e) => L.text(b, e.bookId).map((t) => ({ bookId: e.bookId, seq: t.seq, text: t.text })))
        .filter((t) => t.text.trim() && (!focus?.only || (t.bookId === focus.bookId && inUnit.has(t.seq))))
        .filter((t) => may(t.bookId, t.seq));
      // Characters only rule a long text out cheaply, before its tokens are counted.
      if (all.reduce((n, t) => n + t.text.length, 0) > room * 5) all = [];
      whole = all.length > 0 && all.reduce((n, t) => n + tok(t.text), 0) <= room;
    }

    // What to search for (BND-35). A follow-up ("why did he do that?") names nothing to look for, so the search is
    // made again with the exchange before it. That exchange has passed the boundary filter just above (B5), and
    // what is found passes the boundary and the voice's horizon like anything else.
    const term = recipe.term && selection ? selection.text : null;
    const asked = term ?? (selection ? `${input.question}\n${selection.text}` : input.question);
    const before = lastExchange(history);
    const named = this.namedEntities(b, before ? `${before.question}\n${asked}` : asked);
    // Asked about someone, a voice that is itself in the story answers first from what concerns the two of them:
    // "are you them?" names only the other, and is lost among everything else known about them.
    const own = new Set(horizon ? voice.persona.facts.flatMap((q) => q.entityIds ?? []) : []);
    const others = named.filter((id) => !own.has(id));
    const nameOf = (ids: Iterable<string>): string => {
      const want = new Set(ids);
      return L.entities(b)
        .filter((e) => want.has(e.item.id))
        .map((e) => e.item.name)
        .join(", ");
    };
    // The plain question is always one of the searches, so a change of subject finds its own passages.
    const now = cutBlock(asked, askedChars);
    const prior = before ? cutBlock(before.question, priorChars) : "";
    const searches = whole
      ? []
      : [
          asked,
          ...(before ? [`${prior}\n${now}`, `${prior}\n${before.answer.slice(0, answerChars)}\n${now}`] : []),
          ...(own.size && others.length ? [`${nameOf(own)} and ${nameOf(others)}: ${now}`] : []),
        ];

    // One call embeds them all: a turn may make only a few, and the answer needs the rest (AI-20).
    turn.queries = searches;

    // A question about the moment ranks the page on screen with the best search hits. For any other, the page has
    // its floor and what the search found shares the rest, unless the recipe gives the page no floor.
    const kind: KindResult =
      term === null
        ? await this.classifier.classify(input.question, turn)
        : { kind: "moment", method: "default", score: 0, margin: 0 };
    const pageWeight = kind.kind === "moment" || recipe.floors.page === 0 ? 1 : 0.5;
    const recent = kind.kind === "moment" ? recipe.retrieve.moment : recipe.retrieve.recent;

    if (recipe.layers.persona) {
      voice.persona.snapshots.forEach((p, i) => {
        // Every unit has its own summary. The book's covers them all, so where it is served the units' are
        // left out but for the one asked about; otherwise a book of a hundred essays would bring a hundred.
        const all = L.snapshot(b, p.kind, p.subjectId);
        const asked = (s: (typeof all)[number]): boolean => !!focus && ofUnit(s);
        const whole = new Set(all.filter((s) => s.item.scopeKind === "book").map((s) => s.bookId));
        const got = all
          .filter((s) =>
            s.item.scopeKind === "book" ? !focus?.only : asked(s) || (!focus?.only && !whole.has(s.bookId)),
          )
          .sort((x, y) => Number(asked(y)) - Number(asked(x)));
        if (got.length === 0 && p.required)
          throw new ContextError(
            "capability-missing",
            `the voice needs a ${p.kind} snapshot that is not available yet`,
          );
        for (const s of got)
          candidates.push(
            mk({
              id: `snapshot:${s.item.id}`,
              kind: "snapshot",
              type: s.item.kind,
              layer: 2,
              bookId: s.bookId,
              contentVersion: s.contentVersion,
              stamp: s.stamp,
              citations: s.citations,
              entityIds: [s.item.subjectId],
              score: rankScore(i),
              sources: ["persona"],
              text: `${s.item.kind}: ${s.item.text}`,
              flags: s.flags,
            }),
          );
      });
      const namedKinds = voice.persona.namedSnapshots ?? [];
      if (namedKinds.length) {
        let i = voice.persona.snapshots.length;
        for (const id of this.namedEntities(b, asked))
          for (const kind of namedKinds)
            for (const s of L.snapshot(b, kind, id).filter((x) => !focus?.only || ofUnit(x)))
              candidates.push(
                mk({
                  id: `snapshot:${s.item.id}`,
                  kind: "snapshot",
                  type: s.item.kind,
                  layer: 2,
                  bookId: s.bookId,
                  contentVersion: s.contentVersion,
                  stamp: s.stamp,
                  citations: s.citations,
                  entityIds: [s.item.subjectId],
                  score: rankScore(i++),
                  sources: ["persona", "entity"],
                  text: `${s.item.kind}: ${s.item.text}`,
                  flags: s.flags,
                }),
              );
      }
      for (const q of voice.persona.facts) {
        // A horizon names the lines that show how the voice speaks, spread over the book so far (CONV-4).
        const order = q.samples ? horizon?.samples : undefined;
        const got = L.facts(b, {
          ...(q.facet ? { facet: q.facet } : {}),
          ...(q.types ? { types: q.types } : {}),
          ...(q.entityIds && !order ? { entityIds: q.entityIds } : {}),
        }).filter((f) => (order ? order.includes(f.item.id) : knownFact(f)));
        // Latest first: the voice as of now matters more than the voice as it began.
        got.sort((x, y) => comparePoints(y.stamp, x.stamp));
        const near = q.match
          ? this.near(
              asked,
              got.map((f) => ({ bookId: f.bookId, text: f.item.text })),
            )
          : null;
        const picked = near
          ? got
              .map((f, i) => ({ f, n: near[i]! }))
              .filter((x) => x.n > 0)
              .sort((x, y) => y.n - x.n)
              .map((x) => x.f)
          : got;
        picked.slice(0, recipe.retrieve.facts).forEach((f, i) =>
          candidates.push(
            mk({
              id: `fact:${f.item.id}`,
              kind: q.samples ? "sample" : "fact",
              layer: 2,
              bookId: f.bookId,
              contentVersion: f.contentVersion,
              stamp: f.stamp,
              citations: f.citations,
              entityIds: f.item.entities,
              score: rankScore(i),
              sources: ["persona"],
              text: f.item.text,
              flags: f.flags,
            }),
          ),
        );
      }
    }

    if (recipe.layers.grounding) {
      // Block-level grounding: every source scores blocks, fused by reciprocal rank.
      const blocks = new Map<string, { bookId: string; seq: number; score: number; sources: Set<string> }>();
      const add = (bookId: string, seq: number, rank: number, source: string, weight = 1): void => {
        const k = `${bookId}:${seq}`;
        let x = blocks.get(k);
        if (!x) blocks.set(k, (x = { bookId, seq, score: 0, sources: new Set() }));
        x.score += weight * rankScore(rank);
        x.sources.add(source);
      };
      for (const e of b.books) {
        if (this.d.searchable && !this.d.searchable(e.bookId)) degraded.push(`lexical-only:${e.bookId}`);
      }
      for (const [n, q] of searches.entries()) {
        // A question that says what it is about needs little of the exchange before it, which may have been
        // about something else.
        const weight = n > 0 && lexicalTerms(input.question).length >= statedWords ? statedWeight : 1;
        const vec = await L.searchPassages(b, q, recipe.retrieve.vector * wide, turn);
        vec
          .map((h) => {
            const seqs: number[] = [];
            for (let s = h.startSeq; s <= h.endSeq; s++) if (knownBlock(h.bookId, s)) seqs.push(s);
            return { bookId: h.bookId, seqs };
          })
          .filter((h) => h.seqs.length)
          .slice(0, recipe.retrieve.vector * b.books.length)
          .forEach((h, i) => h.seqs.forEach((s) => add(h.bookId, s, i, "vector", weight)));
        L.searchLexical(b, q, recipe.retrieve.lexical * wide)
          .filter((h) => knownBlock(h.bookId, h.seq))
          .slice(0, recipe.retrieve.lexical * b.books.length)
          .forEach((h, i) => add(h.bookId, h.seq, i, "lexical", weight));
      }
      // What the last answer rested on, and the text either side: "what happened next?" is usually about that.
      (before?.cited ?? []).forEach((c, i) => {
        if (b.books.find((e) => e.bookId === c.bookId)?.contentVersion !== c.contentVersion) return;
        for (let s = Math.max(0, c.start.seq - 1); s <= c.end.seq + 1; s++)
          if (knownBlock(c.bookId, s)) add(c.bookId, s, i, "cited");
      });
      // The text just before the reader point: the page on screen (CONV, "about the page").
      const onPage = (bookId: string, seq: number, rank: number): void => {
        pageRank.set(`${bookId}:${seq}`, rank);
        add(bookId, seq, rank, "recent", pageWeight);
      };
      for (const e of b.books) {
        if (e.kind === "none" || recent === 0) continue;
        // A voice with a horizon has its own "just now": the last of the text it was there for.
        if (horizon?.recent) {
          horizon.recent(e.bookId, recent).forEach((seq, i) => onPage(e.bookId, seq, i));
          continue;
        }
        // A reader at the very start of a block has read none of it: the page ends with the block before.
        const at = e.readerPoint.offset > 0 ? e.readerPoint.seq : e.readerPoint.seq - 1;
        const near = L.text(b, e.bookId, { fromSeq: Math.max(0, at - recent * 3), toSeq: at })
          .filter((t) => t.text.trim())
          .slice(-recent);
        near.reverse().forEach((t, i) => onPage(e.bookId, t.seq, i));
      }
      if (selection && recipe.retrieve.neighbours > 0) {
        const s = input.selection!;
        const near = L.text(b, s.bookId, {
          fromSeq: Math.max(0, s.start.seq - recipe.retrieve.neighbours),
          toSeq: s.end.seq + recipe.retrieve.neighbours,
        });
        for (const t of near)
          if (knownBlock(s.bookId, t.seq)) add(s.bookId, t.seq, Math.abs(t.seq - s.start.seq), "neighbour", 2);
      }
      // Where the words were first used, since a person, place or thing is usually introduced there, and where the
      // text says most about them. A search by closeness puts one short line of talk that has the name above the
      // paragraph that tells what its owner did.
      const words = term === null ? null : wholeWords(term);
      const wordsAt = new Map<string, number>();
      for (const e of words ? b.books : []) {
        const uses = L.text(b, e.bookId)
          .filter((t) => knownBlock(e.bookId, t.seq))
          .map((t) => ({ t, at: t.text.search(words!), n: t.text.split(words!).length - 1 }))
          .filter((u) => u.at >= 0);
        const use = (u: (typeof uses)[number], rank: number, source: string): void => {
          add(e.bookId, u.t.seq, rank, source);
          wordsAt.set(`${e.bookId}:${u.t.seq}`, u.at);
        };
        if (uses[0]) use(uses[0], 0, "first");
        uses
          .sort((x, y) => y.n - x.n || y.t.text.length - x.t.text.length)
          .slice(0, recipe.retrieve.uses)
          .forEach((u, i) => use(u, i, "uses"));
      }
      // The unit asked about: its own passages nearest the question, or its opening when none share a word
      // with it, and twice the weight for any of its passages another search found.
      if (focus && unitText.length) {
        const near = this.near(
          asked,
          unitText.map((t) => ({ bookId: focus.bookId, text: t.text })),
        );
        unitText
          .map((t, i) => ({ t, n: near[i]! }))
          .sort((x, y) => y.n - x.n || x.t.seq - y.t.seq)
          .slice(0, recipe.retrieve.lexical)
          .forEach(({ t }, i) => add(focus.bookId, t.seq, i, "unit"));
        for (const x of blocks.values()) if (x.bookId === focus.bookId && inUnit.has(x.seq)) x.score *= 2;
      }
      // The recaps and summaries made earlier on the way here, which the persona layer's latest one has since
      // condensed. A broad question can have the whole trail, evenly thinned if there is no room; any other has
      // those that bear on it, and the text they rest on.
      const trail = voice.persona.snapshots
        .flatMap((p) => L.snapshot(b, p.kind, p.subjectId, true))
        .filter((s) => !candidates.some((c) => c.id === `snapshot:${s.item.id}`))
        .filter((s) => !focus?.only || ofUnit(s))
        .filter((s) =>
          known(
            {
              id: `snapshot:${s.item.id}`,
              kind: "snapshot",
              type: s.item.kind,
              bookId: s.bookId,
              entityIds: [s.item.subjectId],
            },
            `snapshot:${s.item.id}`,
          ),
        )
        .sort((x, y) => comparePoints(x.stamp, y.stamp));
      const nearTrail = this.near(
        before ? `${before.question}\n${asked}` : asked,
        trail.map((s) => ({ bookId: s.bookId, text: s.item.text })),
      );
      const bearing = trail
        .map((s, i) => ({ s, n: nearTrail[i]! }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.n - x.n)
        .slice(0, recipe.retrieve.recaps)
        .map((x) => x.s);
      (kind.kind === "broad" ? spread(trail) : bearing).forEach((s, i) =>
        candidates.push(
          mk({
            id: `snapshot:${s.item.id}`,
            kind: "snapshot",
            type: s.item.kind,
            layer: 4,
            bookId: s.bookId,
            contentVersion: s.contentVersion,
            stamp: s.stamp,
            citations: s.citations,
            entityIds: [s.item.subjectId],
            score: rankScore(i),
            sources: ["recap"],
            text: `${s.item.kind} (an earlier one): ${s.item.text}`,
            flags: s.flags,
          }),
        ),
      );
      bearing.forEach((s, i) => {
        for (const c of s.citations)
          for (let q = c.start.seq; q <= c.end.seq; q++) if (knownBlock(s.bookId, q)) add(s.bookId, q, i, "recap", 0.5);
      });
      if (whole) for (const t of all) add(t.bookId, t.seq, 0, "whole", 0);
      // Fetch each scored block's in-bounds text through the layer (clipped at the boundary).
      const byBook = new Map<string, number[]>();
      for (const x of blocks.values()) byBook.set(x.bookId, [...(byBook.get(x.bookId) ?? []), x.seq]);
      for (const [bookId, seqs] of byBook) {
        const lo = Math.min(...seqs);
        const hi = Math.max(...seqs);
        const want = new Set(seqs);
        for (const t of L.text(b, bookId, { fromSeq: lo, toSeq: hi })) {
          if (!want.has(t.seq) || !t.text.trim()) continue;
          const x = blocks.get(`${bookId}:${t.seq}`)!;
          // A long block is cut to its start, but one on the page to what the reader has just read.
          const onPage = pageRank.has(`${bookId}:${t.seq}`) && !x.sources.has("neighbour");
          // The paragraph a selection starts in, or one found for its words, is cut around them, or they
          // could be left out.
          const at = selection?.citations[0]?.start;
          const about =
            at && selection!.bookId === bookId && at.seq === t.seq ? at.offset : wordsAt.get(`${bookId}:${t.seq}`);
          const upTo = about === undefined ? 0 : Math.min(t.text.length, about + Math.floor(recipe.maxBlockChars / 2));
          const cut = whole
            ? { from: 0, text: t.text }
            : upTo > recipe.maxBlockChars
              ? cutBefore(t.text, upTo, recipe.maxBlockChars)
              : onPage && t.text.length > recipe.maxBlockChars
                ? cutBefore(t.text, readTo(bookId, t.seq, t.text.length), recipe.maxBlockChars)
                : { from: 0, text: cutBlock(t.text, recipe.maxBlockChars) };
          const shown = cut.text;
          const start = { seq: t.seq, offset: cut.from };
          const end = { seq: t.seq, offset: cut.from + shown.length };
          // A block selected from end to end is already in the question layer. One selected in part is shown for
          // the rest of it, and all of the text stays all of it.
          const s = selection?.citations[0];
          if (
            s &&
            !whole &&
            selection!.bookId === bookId &&
            (t.seq > s.start.seq || (t.seq === s.start.seq && s.start.offset <= 0)) &&
            (t.seq < s.end.seq || (t.seq === s.end.seq && s.end.offset >= t.text.length))
          )
            continue;
          candidates.push(
            mk({
              id: `block:${bookId}:${t.seq}`,
              kind: "block",
              layer: 4,
              bookId,
              contentVersion: b.books.find((e) => e.bookId === bookId)!.contentVersion,
              stamp: end,
              citations: [{ start, end }],
              entityIds: [],
              score: x.score,
              sources: [...x.sources].sort(),
              text: shown,
              flags: t.flags,
              seq: t.seq,
              end,
            }),
          );
        }
      }
      // Facts compete by how near they are to the question, with those about anyone it names (BND-35). The latest
      // comes first only between equals: the answer to "how did they meet?" is seldom the newest thing known.
      const facts = L.facts(b, {}).filter((f) => f.item.text.trim());
      const texts = facts.map((f) => ({ bookId: f.bookId, text: f.item.text }));
      const near = this.near(asked, texts);
      const nearBefore = before ? this.near(before.question, texts) : null;
      const ranked = facts
        .map((f, i) => ({
          f,
          both: Number(f.item.entities.some((x) => own.has(x)) && f.item.entities.some((x) => others.includes(x))),
          named: f.item.entities.some((x) => named.includes(x)),
          near: near[i]! + (nearBefore ? nearBefore[i]! / 2 : 0),
        }))
        .filter((x) => x.near > 0 || x.named)
        .sort((x, y) => y.both - x.both || y.near - x.near || comparePoints(y.f.stamp, x.f.stamp));
      const found: typeof facts = [];
      for (const x of ranked) {
        if (found.length >= recipe.retrieve.facts) break;
        if (knownFact(x.f)) found.push(x.f);
      }
      found.forEach((f, i) =>
        candidates.push(
          mk({
            id: `fact:${f.item.id}`,
            kind: "fact",
            layer: 4,
            bookId: f.bookId,
            contentVersion: f.contentVersion,
            stamp: f.stamp,
            citations: f.citations,
            entityIds: f.item.entities,
            score: rankScore(i),
            sources: ["entity"],
            text: f.item.text,
            flags: f.flags,
          }),
        ),
      );
    }

    // Deduplicate by id (a fact can be persona data and named by the question): keep the higher layer
    // position (persona) and the best score.
    const unique = new Map<string, Candidate>();
    for (const c of candidates) {
      const cur = unique.get(c.id);
      if (!cur) unique.set(c.id, c);
      else {
        cur.score = Math.max(cur.score, c.score);
        cur.sources = [...new Set([...cur.sources, ...c.sources])].sort();
      }
    }
    let pool = [...unique.values()];

    // The horizon over the whole pool, whichever way an item came in: nothing reaches the model without it.
    if (horizon)
      pool = pool.filter((c) =>
        known(
          {
            id: c.kind === "fact" || c.kind === "sample" ? c.id.slice("fact:".length) : c.id,
            kind: c.kind,
            bookId: c.bookId,
            entityIds: c.entityIds,
            ...(c.type ? { type: c.type } : {}),
            ...(c.seq !== undefined ? { seqs: [c.seq] } : {}),
          },
          c.id,
        ),
      );

    // "This essay" as the scope: nothing from outside the unit, whichever search found it.
    if (focus?.only)
      pool = pool.filter(
        (c) =>
          c.kind === "turn" ||
          (c.bookId === focus.bookId &&
            c.citations.length > 0 &&
            c.citations.every((r) => inUnit.has(r.start.seq) && inUnit.has(r.end.seq))),
      );

    // 3. Context lint (BND-29) for what was found; the selection and history passed it before the search.
    pool = clean(pool);

    // 4. Budget (BND-37).
    // An explanation's cap is small and is for the whole request, so each counts as it is written out.
    for (const c of pool) c.tokens = tok(recipe.term && c.kind !== "turn" ? framed(c) : c.text);
    if (selection) selection.tokens = tok(selection.text);
    const budget = whole ? wholeLimit : Math.min(limit, recipe.budget.usual);
    if (fixed > budget)
      throw new ContextError("budget-refused", "the question and selection do not fit this turn's budget");

    // Allocation: floors, then surplus by score across all layers (BND-35).
    const chosen = new Set<Candidate>();
    let used = fixed;
    const fits = (c: Candidate): boolean => used + c.tokens <= budget;
    const take = (c: Candidate): void => {
      chosen.add(c);
      used += c.tokens;
    };
    const fill = (items: Candidate[], floor: number): void => {
      let spent = 0;
      for (const c of items) {
        if (chosen.has(c) || spent + c.tokens > floor || !fits(c)) continue;
        take(c);
        spent += c.tokens;
      }
    };
    const byScore = (xs: Candidate[]): Candidate[] =>
      [...xs].sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1));
    // All of the text when it fits, before anything else: it was counted with the floors below beside it.
    if (whole) for (const c of pool) if (c.kind === "block" && fits(c)) take(c);
    fill(byScore(pool.filter((c) => c.kind === "snapshot")), f.persona);
    fill(byScore(pool.filter((c) => c.kind === "sample")), f.samples);
    // The words' own paragraph and those beside it come before other places that use them, however well those score.
    if (recipe.term && selection) {
      const at = input.selection!.start.seq;
      const away = (c: Candidate): number => Math.abs(c.seq! - at);
      fill(
        pool.filter((c) => c.sources.includes("neighbour")).sort((x, y) => away(x) - away(y)),
        f.passages,
      );
    }
    const turns = pool.filter((c) => c.kind === "turn");
    fill(turns.slice(-recipe.historyFloorTurns).reverse(), f.history);
    // The page on screen keeps a place whatever the kind, since a question about it is not always classified as
    // one: each book's block nearest the reader however long it is, then the blocks before it up to the floor.
    if (f.page > 0) {
      const back = (c: Candidate): number => pageRank.get(`${c.bookId}:${c.seq}`) ?? Infinity;
      const page = pool.filter((c) => c.sources.includes("recent")).sort((x, y) => back(x) - back(y));
      let spent = 0;
      for (const c of page) {
        if (chosen.has(c)) continue;
        // With little room, the reader's own paragraph gives up its start and keeps the end they are at.
        if (back(c) === 0 && !fits(c))
          this.shortenPage(c, readTo(c.bookId!, c.seq!, c.end!.offset), budget - used, tok);
        if (!fits(c) || (back(c) > 0 && spent + c.tokens > f.page)) continue;
        take(c);
        spent += c.tokens;
      }
    }
    // Asked about something else for certain, the voice needs no more of the page than that: the rest of it is only
    // sent where a search found it too.
    const elsewhere = f.page > 0 && !whole && (kind.kind === "detail" || kind.kind === "broad");
    const wanted = elsewhere ? pool.filter((c) => c.sources.some((x) => x !== "recent")) : pool;
    fill(byScore(wanted.filter((c) => c.layer === 4)), f.passages);
    if (b.books.length > 1)
      for (const e of b.books) fill(byScore(wanted.filter((c) => c.layer === 4 && c.bookId === e.bookId)), f.perBook);
    for (const c of byScore(wanted)) if (!chosen.has(c) && fits(c)) take(c);
    const dropped = pool.filter((c) => !chosen.has(c));

    // 5. Render.
    const parts: Part[] = [{ kind: "system", text: input.rules.text, cacheable: true }];
    const citationMap: CitationEntry[] = [];
    const excerpts: Assembly["excerpts"] = [];
    let handle = 0;
    const traceItem = (c: Candidate, h?: number): TraceItem => ({
      kind: c.kind,
      id: c.id,
      bookId: c.bookId,
      stamp: c.stamp,
      citations: c.citations,
      score: Number.isFinite(c.score) ? Number(c.score.toFixed(6)) : 1,
      tokens: c.tokens,
      flags: c.bookId ? c.flags : null,
      ...(h !== undefined ? { handle: h } : {}),
      sources: c.sources,
    });
    const cite = (c: Candidate): number => {
      handle++;
      const first = c.citations[0];
      if (first && c.bookId)
        citationMap.push({
          handle,
          bookId: c.bookId,
          contentVersion: c.contentVersion!,
          start: first.start,
          end: c.citations.at(-1)!.end,
          kind: c.kind,
          ids: [c.id],
          text: c.text,
        });
      return handle;
    };

    // The text: chosen blocks grouped into contiguous excerpts per book, in book order.
    const t4: TraceItem[] = [];
    const chosenBlocks = [...chosen]
      .filter((c) => c.kind === "block")
      .sort((x, y) => (x.bookId! < y.bookId! ? -1 : x.bookId! > y.bookId! ? 1 : x.seq! - y.seq!));
    const runs: Candidate[][] = [];
    for (const c of chosenBlocks) {
      const last = runs.at(-1)?.at(-1);
      if (
        last &&
        last.bookId === c.bookId &&
        last.seq! + 1 === c.seq &&
        last.end!.offset > 0 &&
        !startOf(c).offset &&
        sameFlags(last, c)
      )
        runs.at(-1)!.push(c);
      else runs.push([c]);
    }
    // One handle per block, so a citation names the paragraph that says it (G1): a contiguous run is
    // shown together, its blocks numbered one by one; runs are set apart so the model sees the gaps.
    const lines: string[] = [];
    for (const run of runs) {
      const group: string[] = [];
      for (const c of run) {
        handle++;
        const start = startOf(c);
        citationMap.push({
          handle,
          bookId: c.bookId!,
          contentVersion: c.contentVersion!,
          start,
          end: c.end!,
          kind: "excerpt",
          ids: [c.id],
          text: c.text,
        });
        const view = this.blockIds(b, c.bookId!, [c]);
        excerpts.push({ handle, bookId: c.bookId!, blockIds: view, start, end: c.end!, text: c.text });
        group.push(`[${handle}]${labelOf(c.flags)} ${c.text}`);
        t4.push({
          kind: "excerpt",
          id: `excerpt:${handle}`,
          bookId: c.bookId,
          stamp: c.end!,
          citations: [{ start, end: c.end! }],
          score: Number(c.score.toFixed(6)),
          tokens: c.tokens,
          flags: c.flags,
          handle,
          sources: [...new Set(c.sources)].sort(),
        });
      }
      lines.push(group.join("\n\n"));
    }
    // All of it is the same from one question to the next and only grows as the reader goes on, so it comes before
    // what changes, where a provider that caches the start of a request need not read it again (BND-32).
    if (whole && lines.length)
      parts.push({
        kind: "context",
        text: `${headers.whole}\n\n${lines.splice(0).join("\n\n[…]\n\n")}`,
        cacheable: true,
      });

    const layer2 = byScore([...chosen].filter((c) => c.layer === 2));
    const t2: TraceItem[] = [];
    if (layer2.length) {
      const lines = layer2.map((c) => {
        const h = cite(c);
        t2.push(traceItem(c, h));
        return `[${h}]${c.kind === "sample" ? sampleLabel : ""}${labelOf(c.flags)} ${c.text}`;
      });
      parts.push({ kind: "context", text: `${headers.persona}\n\n${lines.join("\n\n")}`, cacheable: true });
    }

    const t3: TraceItem[] = [];
    const chosenTurns = new Set(turns.filter((c) => chosen.has(c)).map((c) => c.id.slice("turn:".length)));
    for (const c of turns) {
      if (!chosen.has(c)) continue;
      const t = history.find((x) => `turn:${x.id}` === c.id)!;
      parts.push({ kind: "history", speaker: t.speaker, text: t.text });
      t3.push(traceItem(c));
    }

    // Earlier recaps in the order of the story, then facts, the nearest to the question first.
    const more = byScore([...chosen].filter((c) => c.layer === 4 && c.kind !== "block"));
    const recapsFirst = [
      ...more.filter((c) => c.kind === "snapshot").sort((x, y) => comparePoints(x.stamp!, y.stamp!)),
      ...more.filter((c) => c.kind !== "snapshot"),
    ];
    for (const c of recapsFirst) {
      const h = cite(c);
      t4.push(traceItem(c, h));
      lines.push(`[${h}]${labelOf(c.flags)} ${c.text}`);
    }
    if (recipe.layers.grounding && (lines.length || !whole))
      parts.push({
        kind: "context",
        // A gap between two excerpts is marked, so neighbouring numbers are not read as running text.
        text: `${lines.length ? `${headers.grounding}\n\n${lines.join("\n\n[…]\n\n")}` : headers.empty}`,
      });

    const t5: TraceItem[] = [];
    let userText = input.question;
    if (selection) {
      const h = cite(selection);
      t5.push(traceItem(selection, h));
      const note = selection.sources.includes("apparatus") ? ` (${headers.apparatus})` : "";
      userText = `${place === null ? headers.selection : headers.words} [${h}]${note}:\n"${place ?? selection.text}"\n\n${input.question}`;
    }
    // "This essay" means nothing to the model without its name; an unreached one is never named (B3). A title
    // can tell what happens in the piece, so a voice with a horizon is given it only when it was there for
    // all of it (BND-22).
    const nameUnit =
      unitText.length > 0 &&
      (!horizon ||
        unitText.every((t) =>
          horizon.keep({
            id: `block:${focus!.bookId}:${t.seq}`,
            kind: "block",
            bookId: focus!.bookId,
            entityIds: [],
            seqs: [t.seq],
          }),
        ));
    const unitNamed = !!focus && !!input.unitName && nameUnit;
    if (unitNamed) userText = `${headers.focus} ${input.unitName}.\n\n${userText}`;
    // These are the reader's own words, so they stay in the reader's part: the book's part holds book text only.
    const missing =
      voice.persona.absentWords && term === null
        ? this.absentWords(b, input.question, focus?.only ? unitText.map((t) => t.text) : null)
        : [];
    if (missing.length) userText += `\n\n${headers.absent}: ${missing.join(", ")}.`;
    parts.push({ kind: "user", text: userText });
    t5.push({
      kind: "question",
      id: "question",
      bookId: null,
      stamp: null,
      citations: [],
      score: 1,
      tokens: questionTokens,
      flags: null,
    });

    const inputHash = createHash("sha256")
      .update(JSON.stringify(parts.map((p) => [p.kind, p.speaker ?? "", p.text])))
      .digest("hex");
    const trace: ContextTrace = {
      version: traceVersion,
      recipe: recipe.id,
      boundary: {
        key: b.key,
        mode: b.mode,
        books: b.books.map((e) => ({
          bookId: e.bookId,
          contentVersion: e.contentVersion,
          policy: e.policyApplied,
          kind: e.kind,
          point: e.point ? { seq: e.point.seq, offset: e.point.offset } : null,
          unitIds: [...e.unitIds],
          readerPoint: { seq: e.readerPoint.seq, offset: e.readerPoint.offset },
        })),
      },
      voice: { id: voice.id, identity: voice.identity, stance: voice.stance },
      templates: input.rules.templates.map((t) => `${t.name}@${t.sha}`),
      horizon: horizon ? { id: horizon.id, removed: beyond.size } : null,
      budget: {
        kind: kind.kind,
        kindMethod: kind.method,
        window,
        windowSource: model ? "model" : "recipe",
        reservedOutput,
        recipeCap: whole ? wholeSize : recipe.budget.usual,
        inBoundsTokens,
        whole,
        userLimit,
        budget,
        fixed,
        used,
        tokenizer: exact && this.d.count?.method === "provider" ? "provider" : "estimate",
      },
      layers: [
        {
          layer: 1,
          name: "rules",
          items: [
            {
              kind: "rules",
              id: "rules",
              bookId: null,
              stamp: null,
              citations: [],
              score: 1,
              tokens: rulesTokens,
              flags: null,
            },
          ],
        },
        { layer: 2, name: "persona", items: t2 },
        { layer: 3, name: "history", items: t3 },
        { layer: 4, name: "grounding", items: t4 },
        { layer: 5, name: "question", items: t5 },
      ],
      droppedForBudget: dropped.map((c) => traceItem(c)),
      lint: early,
      screening: [],
      degraded: historyLeftOut ? [...degraded, `history-left-out:${historyLeftOut}`] : degraded,
      inputHash,
      ms: 0,
    };
    trace.ms = Math.round(((this.d.clock ?? performance.now.bind(performance))() - t0) * 10) / 10;
    return {
      parts,
      evidence: horizon
        ? evidenceOf(
            [...chosen, ...(selection ? [selection] : [])],
            [
              ...history.filter((t) => chosenTurns.has(t.id)).map((t) => t.evidence),
              input.draft?.evidence,
              // The title told it something of the whole piece.
              unitNamed
                ? {
                    blocks: [
                      {
                        bookId: focus.bookId,
                        contentVersion: b.books.find((x) => x.bookId === focus.bookId)!.contentVersion,
                        runs: unitText.map((t): [number, number] => [t.seq, t.seq]),
                      },
                    ],
                    facts: [],
                    snapshots: [],
                  }
                : null,
            ],
          )
        : null,
      citationMap,
      trace,
      excerpts,
    };
  }

  /**
   * The question's content words that the text the answer may use never has, in any form (CONV-39): all
   * in-bounds text of the books, or only `within` when the reader kept the answer to one unit.
   */
  private absentWords(b: Boundary, question: string, within: readonly string[] | null): string[] {
    const here = within && new Set(within.flatMap((t) => lexicalTerms(t)));
    const used = (w: string): boolean => (here ? here.has(w) : this.d.bounded.searchLexical(b, w, 1).length > 0);
    return [...new Set(lexicalTerms(question))].filter((w) => !wordForms(w).some(used)).slice(0, 8);
  }

  /** Entities whose in-bounds names or aliases the question contains, by whole word. */
  private namedEntities(b: Boundary, query: string): string[] {
    const q = ` ${query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
    const ents = this.d.bounded.entities(b);
    if (ents.length === 0) return [];
    const aliases = this.d.bounded.aliases(
      b,
      ents.map((e) => e.item.id),
    );
    const names = new Map<string, string[]>();
    for (const e of ents) names.set(e.item.id, [e.item.name]);
    for (const a of aliases) names.get(a.item.entityId)?.push(a.item.text);
    const out: string[] = [];
    for (const [id, ns] of names)
      if (
        ns.some((n) => {
          const w = n
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .trim();
          return w.length > 1 && q.includes(` ${w} `);
        })
      )
        out.push(id);
    return out;
  }

  private blockIds(b: Boundary, bookId: string, run: Candidate[]): string[] {
    const blocks = this.d.bounded.text(b, bookId, { fromSeq: run[0]!.seq!, toSeq: run.at(-1)!.seq! });
    const want = new Set(run.map((c) => c.seq));
    return blocks.filter((t) => want.has(t.seq)).map((t) => t.blockId);
  }
}

function sameFlags(a: Candidate, b: Candidate): boolean {
  return a.flags.forward === b.flags.forward && a.flags.unstarted === b.flags.unstarted;
}

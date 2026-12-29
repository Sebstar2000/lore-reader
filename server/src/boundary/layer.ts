// SPDX-License-Identifier: AGPL-3.0-only
// The bounded data layer (boundary-and-context §4.2, B3, B4, BND-11 to BND-21): the only reader-facing
// read path to book knowledge. Every operation takes a Boundary from the Boundary service as its first,
// required argument and refuses anything else (BND-10); there is no unbounded default.
//
// In-bounds rules per book (BND-12): under `point`, an item is in bounds when its stamp is at or before
// the point; under `units`, a place inside a unit is in bounds when the unit is reached and a place
// outside units follows the point; `whole` serves everything (and hindsight, B4); `none` serves nothing.
// Citations are filtered to in-bounds ranges, and an item left without one is dropped (BND-13). Open
// books not lowered serve items past the reader point flagged `forward` (BND-5, D02).
import { comparePoints, type Point } from "@lore/api";
import { assertBoundary, type BookBoundary, type Boundary } from "./core.ts";
import {
  factServedText,
  type AliasItem,
  type Citation,
  type EntityItem,
  type FactItem,
  type KnowledgeSource,
  type SnapshotItem,
} from "./knowledge.ts";
import type { PersonClass } from "../policy/classification.ts";
import { Matcher, matchTerm, type MatchTerm, type TermEntry, knownWithin, normaliseTerm } from "./terms.ts";
import { StreamScreen, type RevealCheck } from "./screen.ts";
import type { TextView } from "./view.ts";
import { closedHorizon, type Horizon, type HorizonFact, type HorizonOutput, type HorizonRule } from "./horizon.ts";
import type { TurnScope } from "../ai/types.ts";
import { LexicalIndex } from "./lexical.ts";

export interface Flags {
  /** Open book: the stamp is past the reader point; the voice signposts it (D02). */
  forward: boolean;
  /** From an open-policy collection member the reader has not started (BND-6). */
  unstarted: boolean;
  /** Outside knowledge (G3 provenance). */
  outside: boolean;
  /** Written with knowledge of the whole book; served only under a whole boundary (B4). */
  hindsight: boolean;
}

/**
 * What the layer serves of each kind of knowledge (BND-14): fields picked one by one from the stored item,
 * never the stored item itself. A view has no citations of its own (only the filtered list beside it), no
 * first-presence or per-unit maps, no later stamps and no policy data, so nothing past the boundary can
 * travel in it to a prompt, a trace or a client.
 */
export interface EntityView {
  id: string;
  kind: string;
  name: string;
}
export interface AliasView {
  entityId: string;
  text: string;
}
export interface FactView {
  id: string;
  facet: string;
  type: string;
  entities: string[];
  scope: FactItem["scope"];
  provenance: FactItem["provenance"];
  /** The served words (`factServedText`); never the payload object. */
  text: string;
}
export interface SnapshotView {
  id: string;
  kind: string;
  subjectId: string;
  scopeKind: SnapshotItem["scopeKind"];
  unitId: string | null;
  text: string;
}

const entityView = (x: EntityItem, name = x.name): EntityView => ({ id: x.id, kind: x.kind, name });

/**
 * A description used as a name: one with no capitalised word ("the stranger") or one that starts with an
 * article ("The Stranger", "the Grey Factor"). English only, like the rest of the name rules.
 */
const descriptive = (name: string): boolean => /^(?:the|a|an)\s/iu.test(name.trim()) || !/(?:^|\s)\p{Lu}/u.test(name);
const aliasView = (x: AliasItem): AliasView => ({ entityId: x.entityId, text: x.text });
const factView = (x: FactItem): FactView => ({
  id: x.id,
  facet: x.facet,
  type: x.type,
  entities: [...x.entities],
  scope: x.scope,
  provenance: x.provenance,
  text: x.text ?? factServedText(x.payload),
});
const snapshotView = (x: SnapshotItem): SnapshotView => ({
  id: x.id,
  kind: x.kind,
  subjectId: x.subjectId,
  scopeKind: x.scopeKind,
  unitId: x.unitId ?? null,
  text: x.text,
});

export interface FactQuery {
  bookIds?: string[];
  facet?: string;
  types?: string[];
  entityIds?: string[];
  range?: Citation;
}

/** Every returned item carries its book, version, stamp, in-bounds citations and flags (BND-14). */
export interface Bounded<T> {
  bookId: string;
  contentVersion: string;
  stamp: Point;
  citations: Citation[];
  flags: Flags;
  item: T;
}

export interface RevealPair {
  id: string;
  facet: string;
  /** An entity (its in-bounds names), a role, or literal names (a late alias, matched as written). */
  a: { entityId: string } | { role: string } | { names: string[] };
  b: { entityId: string } | { role: string } | { names: string[] };
  links: string[];
  roleWords: string[];
  established: Point;
}

export interface PassageHit {
  passageId: string;
  sectionId: string;
  startSeq: number;
  endSeq: number;
  score: number;
}

export type PassageSearch = (
  bookId: string,
  query: string,
  k: number,
  within: (h: { startSeq: number; endSeq: number }) => boolean,
  /** The conversation turn the search is for: its payer, caps, cancel signal and query vectors. */
  turn?: TurnScope,
) => Promise<
  | { status: "ok"; contentVersion: string; hits: PassageHit[] }
  | { status: "reindexing" | "not-searchable"; reason: string }
>;

export interface LayerDeps {
  view(bookId: string, contentVersion: string): TextView;
  knowledge: KnowledgeSource;
  terms(bookId: string, contentVersion: string): readonly TermEntry[];
  exemptions(bookId: string): ReadonlySet<string>;
  reveals(bookId: string, contentVersion: string): readonly RevealPair[];
  passages?: PassageSearch;
  /** Entity kinds that can be voices, with their availability rule (BND-18); facets add theirs. */
  voiceKinds?: ReadonlySet<string>;
  /** The one named author of a book, who may have a voice of their own (CONV-1, PHIL-7). */
  authors?: (bookId: string) => {
    contributorId: string;
    name: string;
    realPerson: EntityItem["realPerson"] | null;
    policyRole: EntityItem["policyRole"] | null;
    also?: PersonClass[];
  } | null;
  /** Facet horizon rules by id (BND-22). */
  horizons?: (id: string) => HorizonRule | undefined;
}

export interface TextBlock {
  bookId: string;
  seq: number;
  blockId: string;
  /** Clipped at the boundary offset for the boundary block. */
  text: string;
  clipped: boolean;
  unitId: string | null;
  flags: Flags;
}

export interface Voice {
  id: string;
  kind: "book" | "author" | "entity";
  bookId: string;
  entityId: string | null;
  name: string;
  entityKind: string | null;
  /** Policy data for S2 to S6; server-only, never sent to reader clients. */
  realPerson: EntityItem["realPerson"] | null;
  policyRole: EntityItem["policyRole"] | null;
  also?: PersonClass[];
  flags: Flags;
}

export interface FutureTerms {
  terms: { id: string; kind: TermEntry["kind"]; term: string }[];
  matcher: Matcher;
}

export type QuoteResult =
  { status: "in-bounds"; bookId: string; start: Point; end: Point } | { status: "beyond" } | { status: "not-found" };

/**
 * The per-book record of the Boundary a turn was made under (Turn.`boundaryAt`, BND-33): what a later
 * Boundary must contain for the turn to enter history again.
 */
export interface BoundaryStamp {
  bookId: string;
  contentVersion: string;
  /**
   * The reading pass (SYNC-25a). History from another pass never enters context, even on the same page; a
   * stamp made before the book was first read has none and its point is the start.
   */
  passId: string | null;
  policyApplied: BookBoundary["policyApplied"];
  kind: BookBoundary["kind"];
  point: Point | null;
  unitIds: string[];
}

/** The stamp of a Boundary, for storing on a turn (BND-33). */
export function stampOf(b: Boundary): BoundaryStamp[] {
  assertBoundary(b);
  return b.books.map((e) => ({
    bookId: e.bookId,
    contentVersion: e.contentVersion,
    passId: e.passId,
    policyApplied: e.policyApplied,
    kind: e.kind,
    point: e.point ? { seq: e.point.seq, offset: e.point.offset } : null,
    unitIds: [...e.unitIds],
  }));
}

export interface LexicalHit {
  bookId: string;
  contentVersion: string;
  seq: number;
  blockId: string;
  score: number;
  flags: Flags;
}

const defaultVoiceKinds = new Set(["narrative.character", "lives.person", "case.person"]);
/** Voice kinds that are available only once present, not merely mentioned (B9, BND-18). */
const presenceKinds = new Set(["narrative.character"]);
/** A stamp no boundary contains: an entity known to be present only in units. */
const farFuture: Point = { seq: Number.MAX_SAFE_INTEGER, offset: 0 };

/** Quote normalisation: whitespace collapsed, curly quotes straightened; case kept. */
function normChar(c: string): string {
  if (/\s/u.test(c)) return " ";
  if (c === "’" || c === "‘") return "'";
  if (c === "“" || c === "”") return '"';
  return c;
}

interface QuoteIndex {
  text: string;
  seq: Int32Array;
  offset: Int32Array;
}

export class BoundedData {
  private readonly d: LayerDeps;
  private readonly futureCache = new Map<string, FutureTerms>();
  private readonly quoteCache = new WeakMap<TextView, QuoteIndex>();
  private readonly lexicalCache = new WeakMap<TextView, LexicalIndex>();

  constructor(d: LayerDeps) {
    this.d = d;
  }

  /** Drop cached future-term sets (the term index or exemptions changed). */
  invalidate(): void {
    this.futureCache.clear();
  }

  // ---- in-bounds predicates ----------------------------------------------------------------------

  private viewOf(e: BookBoundary): TextView {
    return this.d.view(e.bookId, e.contentVersion);
  }

  /** Whether a place is in bounds for one book (whole and open-not-lowered count as in bounds). */
  private placeIn(e: BookBoundary, v: TextView, p: Point): boolean {
    switch (e.kind) {
      case "whole":
        return true;
      case "none":
        return false;
      case "point":
        return comparePoints(p, e.point!) <= 0;
      case "units": {
        const u = v.unitAt(p);
        return u ? e.unitIds.includes(u.id) : comparePoints(p, e.point!) <= 0;
      }
    }
  }

  /**
   * Whether a range is wholly in bounds: every block it touches, and its end. Both ends must name real
   * places in this version (not the not-started sentinel) and be in order, under every policy, so a
   * citation handle that does not resolve is never "in bounds" (G1).
   */
  private rangeIn(e: BookBoundary, v: TextView, r: Citation): boolean {
    if (e.kind === "none") return false;
    if (r.start.seq < 0 || r.end.seq < 0 || !v.valid(r.start) || !v.valid(r.end)) return false;
    if (comparePoints(r.end, r.start) < 0) return false;
    if (e.kind === "whole") return true;
    if (e.kind === "point") return comparePoints(r.end, e.point!) <= 0;
    for (let s = r.start.seq; s <= r.end.seq; s++) {
      const at = s === r.end.seq ? r.end : v.blockEnd(s);
      if (!this.placeIn(e, v, at)) return false;
    }
    return true;
  }

  private flags(e: BookBoundary, stamp: Point, extra: Partial<Flags> = {}): Flags {
    return {
      forward: e.signpostForward && comparePoints(stamp, e.readerPoint) > 0,
      unstarted: e.unstarted,
      outside: false,
      hindsight: false,
      ...extra,
    };
  }

  private citations(e: BookBoundary, v: TextView, cs: readonly Citation[], allRequired: boolean): Citation[] | null {
    const kept = cs.filter((c) => this.rangeIn(e, v, c));
    if (kept.length === 0) return null;
    if (allRequired && kept.length !== cs.length) return null;
    return kept;
  }

  /**
   * Under per-unit, a book-scoped summary as of a point may draw on every unit before it, so it is served
   * only when all of those units are reached (serve less, never more; BND-I3).
   */
  private noUnreachedUnitBefore(e: BookBoundary, v: TextView, p: Point): boolean {
    if (e.kind !== "units") return true;
    if (!v.units.every((u) => u.startSeq > p.seq || e.unitIds.includes(u.id))) return false;
    // Counting text outside units follows the point: a summary as of a place past the point (in a reached
    // later unit) is refused when unread text outside units lies between them.
    if (comparePoints(p, e.point!) <= 0) return true;
    for (let s = Math.max(0, e.point!.seq); s <= p.seq && s < v.blocks.length; s++) {
      const b = v.blocks[s]!;
      if (b.unitId || !v.counts(s)) continue;
      const end = s === p.seq ? p : v.blockEnd(s);
      if (comparePoints(end, e.point!) > 0 && b.text.length > 0) return false;
    }
    return true;
  }

  /** Per-unit: any first point in a reached unit, else the book-level stamp. */
  private unitStamp(e: BookBoundary, v: TextView, stamp: Point, perUnit?: Record<string, Point>): Point | null {
    if (this.placeIn(e, v, stamp)) return stamp;
    if (e.kind !== "units" || !perUnit) return null;
    for (const u of e.unitIds) if (perUnit[u]) return perUnit[u];
    return null;
  }

  private *books(b: Boundary, bookIds?: readonly string[]): Generator<BookBoundary> {
    assertBoundary(b);
    for (const e of b.books) if (!bookIds || bookIds.includes(e.bookId)) yield e;
  }

  /**
   * Whether a place in a book is inside the boundary: for history stamps (BND-33), citation checks (G1)
   * and anything else that compares a stored point with the boundary.
   */
  contains(b: Boundary, bookId: string, p: Point): boolean {
    for (const e of this.books(b, [bookId])) return this.placeIn(e, this.viewOf(e), p);
    return false;
  }

  /** Whether a range lies wholly inside the boundary. */
  containsRange(b: Boundary, bookId: string, r: Citation): boolean {
    for (const e of this.books(b, [bookId])) return this.rangeIn(e, this.viewOf(e), r);
    return false;
  }

  /**
   * Whether a turn's stamp is contained in this Boundary for every book (BND-33, B5): the places the
   * stamp had in bounds must all be in bounds now. A point at or before, units a subset, whole only if
   * now whole. A stamp in another content version, or for a book not in this Boundary, is not contained
   * (serve less); the conversation store carries stamps forward on a re-import.
   */
  containsStamp(b: Boundary, stamp: readonly BoundaryStamp[]): boolean {
    assertBoundary(b);
    if (stamp.length === 0) return false;
    for (const s of stamp) {
      const e = b.books.find((x) => x.bookId === s.bookId);
      if (!e) return false;
      // Turns from an earlier pass stay readable but never come back into context (SYNC-25a).
      if (s.passId !== null && s.passId !== e.passId) return false;
      if (s.kind === "none") continue;
      if (e.contentVersion !== s.contentVersion) return false;
      if (e.kind === "whole") continue;
      if (e.kind === "none" || s.kind === "whole") return false;
      const v = this.viewOf(e);
      const p = s.point!;
      if (comparePoints(p, e.point!) > 0) return false;
      if (s.kind === "point") {
        // Every unit the stamp's range touched must be reached now.
        if (e.kind === "units" && !v.units.every((u) => u.startSeq > p.seq || e.unitIds.includes(u.id))) return false;
        continue;
      }
      // Stamp under per-unit: under a per-unit boundary its units must still be reached (a unit before the
      // point but not reached, as after "start again", is not available, B2); under a point boundary a unit
      // must lie wholly before the point.
      for (const id of s.unitIds) {
        if (e.kind === "units") {
          if (e.unitIds.includes(id)) continue;
          return false;
        }
        const u = v.unit(id);
        if (!u || comparePoints(v.blockEnd(u.endSeq), e.point!) > 0) return false;
      }
    }
    return true;
  }

  /**
   * The text of a reader's selection, re-read from canonical text (CONV-17, BND-34): null when any of it
   * lies past the boundary. A selection wholly inside apparatus is allowed (B6, CONV-18): the reader may
   * open apparatus at any time, though it never grounds anything else.
   */
  selection(
    b: Boundary,
    bookId: string,
    r: Citation,
  ): { text: string; apparatus: boolean; contentVersion: string; flags: Flags } | null {
    for (const e of this.books(b, [bookId])) {
      const v = this.viewOf(e);
      if (!v.valid(r.start) || !v.valid(r.end) || comparePoints(r.end, r.start) < 0) return null;
      let apparatus = true;
      for (let s = r.start.seq; s <= r.end.seq; s++) if (v.counts(s)) apparatus = false;
      if (!apparatus && !this.rangeIn(e, v, r)) return null;
      const parts: string[] = [];
      for (let s = r.start.seq; s <= r.end.seq; s++) {
        if (!apparatus && !v.counts(s)) continue;
        const t = v.blocks[s]!.text;
        parts.push(t.slice(s === r.start.seq ? r.start.offset : 0, s === r.end.seq ? r.end.offset : t.length));
      }
      return {
        text: parts.join("\n").trim(),
        apparatus,
        contentVersion: e.contentVersion,
        flags: this.flags(e, apparatus ? e.readerPoint : r.end),
      };
    }
    return null;
  }

  /**
   * The paragraph a selection stands in: a counting one clipped at the boundary, or a note or introduction as it
   * is, which the reader may open at any time (B6, CONV-18). It tells which place was selected.
   */
  paragraph(b: Boundary, bookId: string, seq: number): string | null {
    for (const e of this.books(b, [bookId])) {
      const v = this.viewOf(e);
      if (!v.blocks[seq]) return null;
      return v.counts(seq) ? (this.text(b, bookId, { fromSeq: seq, toSeq: seq })[0]?.text ?? null) : v.blocks[seq].text;
    }
    return null;
  }

  /** In-bounds counting characters per book: how much a context could draw on (BND-37). */
  inBoundsChars(b: Boundary): Map<string, number> {
    const out = new Map<string, number>();
    for (const e of this.books(b)) {
      const v = this.viewOf(e);
      if (e.kind === "whole") out.set(e.bookId, v.countingLength);
      else if (e.kind === "none") out.set(e.bookId, 0);
      else {
        let n = v.countingAt(e.point!);
        if (e.kind === "units")
          for (const u of v.units) {
            if (!e.unitIds.includes(u.id) || comparePoints(v.blockEnd(u.endSeq), e.point!) <= 0) continue;
            // The point's own block is counted up to the point already; add only its remainder.
            const p = e.point!;
            if (u.startSeq <= p.seq && v.counts(p.seq)) n += Math.max(0, v.blocks[p.seq]!.text.length - p.offset);
            for (let s = Math.max(u.startSeq, p.seq + 1); s <= u.endSeq; s++)
              if (v.counts(s)) n += v.blocks[s]!.text.length;
          }
        out.set(e.bookId, n);
      }
    }
    return out;
  }

  // ---- knowledge (BND-11 to BND-16) ---------------------------------------------------------------

  entities(
    b: Boundary,
    q: { bookIds?: string[]; kinds?: string[]; ids?: string[]; text?: string } = {},
  ): Bounded<EntityView>[] {
    const out: Bounded<EntityView>[] = [];
    for (const e of this.books(b, q.bookIds)) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      for (const x of this.d.knowledge.entities(e.bookId, e.contentVersion)) {
        if (q.kinds && !q.kinds.includes(x.kind)) continue;
        if (q.ids && !q.ids.includes(x.id)) continue;
        const stamp = this.unitStamp(e, v, x.firstSeen, x.unitFirstSeen);
        if (!stamp) continue;
        const names = q.text ? [x.name, ...this.aliasesOf(e, v, [x.id]).map((a) => a.item.text)] : [];
        if (q.text && !names.some((n) => normaliseTerm(n).includes(normaliseTerm(q.text!)))) continue;
        const citations = x.citations.length ? this.citations(e, v, x.citations, false) : [];
        if (citations === null) continue;
        out.push({
          bookId: e.bookId,
          contentVersion: e.contentVersion,
          stamp,
          citations,
          flags: this.flags(e, stamp),
          item: entityView(x, this.displayName(e, v, x)),
        });
      }
    }
    return out;
  }

  /**
   * A fact's statement with each `{{entityId}}` replaced by that entity's name at this boundary (FIC-D3):
   * names are resolved here, never stored, so a fact never carries a name the reader has not reached.
   * An entity not in bounds reads "someone".
   */
  private fill(e: BookBoundary, v: TextView, template: string): string {
    const all = this.d.knowledge.entities(e.bookId, e.contentVersion);
    return template.replace(/\{\{([^{}]+)\}\}/gu, (_, id: string) => {
      const x = all.find((y) => y.id === id);
      return x && this.unitStamp(e, v, x.firstSeen, x.unitFirstSeen) ? this.displayName(e, v, x) : "someone";
    });
  }

  /**
   * The name an entity is shown by at a boundary (BND-I3, FIC-D3): its first name, unless it is a voice
   * kind whose first name was a description used as a name ("the stranger", "The Stranger") and the reader
   * has since learned a proper name for it in bounds, the latest such. A name learned after the boundary is
   * never used.
   */
  private displayName(e: BookBoundary, v: TextView, x: EntityItem): string {
    // Only for kinds that can be voices (characters): a place or object keeps the name it was given.
    if (!(this.d.voiceKinds ?? defaultVoiceKinds).has(x.kind) || !descriptive(x.name)) return x.name;
    let best: { text: string; at: Point } | null = null;
    for (const a of this.aliasesOf(e, v, [x.id]))
      if (!descriptive(a.item.text) && (!best || comparePoints(a.stamp, best.at) > 0))
        best = { text: a.item.text, at: a.stamp };
    return best?.text ?? x.name;
  }

  private aliasesOf(e: BookBoundary, v: TextView, entityIds: readonly string[]): Bounded<AliasView>[] {
    const out: Bounded<AliasView>[] = [];
    for (const a of this.d.knowledge.aliases(e.bookId, e.contentVersion)) {
      if (!entityIds.includes(a.entityId)) continue;
      const stamp = this.unitStamp(e, v, a.learnedAt, a.unitLearnedAt);
      if (!stamp) continue;
      const citations = a.citations.length ? this.citations(e, v, a.citations, false) : [];
      if (citations === null) continue;
      out.push({
        bookId: e.bookId,
        contentVersion: e.contentVersion,
        stamp,
        citations,
        flags: this.flags(e, stamp),
        item: aliasView(a),
      });
    }
    return out;
  }

  aliases(b: Boundary, entityIds: readonly string[]): Bounded<AliasView>[] {
    const out: Bounded<AliasView>[] = [];
    for (const e of this.books(b)) if (e.kind !== "none") out.push(...this.aliasesOf(e, this.viewOf(e), entityIds));
    return out;
  }

  facts(b: Boundary, q: FactQuery = {}): Bounded<FactView>[] {
    return this.factsIn(b, q).map((f) => ({ ...f, item: factView(f.item) }));
  }

  /**
   * In-bounds facts with their structured payload, for ingestion's dependent facets only (a progressive
   * pass reading the facts of the facets it depends on, ING-21). Reader-facing context uses `facts`, which
   * never carries a payload.
   */
  factPayloads(b: Boundary, q: FactQuery = {}): Bounded<FactView & { payload: unknown }>[] {
    return this.factsIn(b, q).map((f) => ({ ...f, item: { ...factView(f.item), payload: f.item.payload } }));
  }

  private factsIn(b: Boundary, q: FactQuery): Bounded<FactItem>[] {
    const out: Bounded<FactItem>[] = [];
    for (const e of this.books(b, q.bookIds)) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      for (const f of this.d.knowledge.facts(e.bookId, e.contentVersion)) {
        if (q.facet && f.facet !== q.facet) continue;
        if (q.types && !q.types.includes(f.type)) continue;
        if (q.entityIds && !f.entities.some((x) => q.entityIds!.includes(x))) continue;
        // Hindsight only under a whole boundary (B4, BND-4).
        if (f.scope === "hindsight" && !e.hindsight) continue;
        if (!this.placeIn(e, v, f.learnedAt)) continue;
        const citations = this.citations(e, v, f.citations, f.allCitationsRequired === true);
        if (!citations) continue;
        if (
          q.range &&
          !citations.some((c) => comparePoints(c.end, q.range!.start) >= 0 && comparePoints(c.start, q.range!.end) <= 0)
        )
          continue;
        out.push({
          bookId: e.bookId,
          contentVersion: e.contentVersion,
          stamp: f.learnedAt,
          citations,
          flags: this.flags(e, f.learnedAt, {
            outside: f.provenance === "outside",
            hindsight: f.scope === "hindsight",
          }),
          item: f.template ? { ...f, text: this.fill(e, v, f.template) } : f,
        });
      }
    }
    return out;
  }

  /**
   * The latest in-bounds snapshot per book (BND-12): the latest book-scoped one at or before the point,
   * and under per-unit the latest unit-scoped one for each reached unit. With `trail`, the earlier ones too,
   * in reading order: a recap made at each chapter tells more of the way here than the last one does.
   */
  snapshot(b: Boundary, kind: string, subjectId: string, trail = false): Bounded<SnapshotView>[] {
    const out: Bounded<SnapshotView>[] = [];
    for (const e of this.books(b)) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      const best = new Map<string, { item: SnapshotItem; citations: Citation[] }>();
      for (const s of this.d.knowledge.snapshots(e.bookId, e.contentVersion)) {
        if (s.kind !== kind || s.subjectId !== subjectId) continue;
        const ok =
          s.scopeKind === "unit"
            ? e.kind === "whole" || (e.kind === "units" && !!s.unitId && e.unitIds.includes(s.unitId))
            : e.kind === "whole" || (this.placeIn(e, v, s.asOf) && this.noUnreachedUnitBefore(e, v, s.asOf));
        if (!ok) continue;
        // A snapshot whose citations all fall outside the boundary is dropped, text included (BND-13).
        const citations = s.citations.length ? this.citations(e, v, s.citations, false) : [];
        if (!citations) continue;
        const slot = trail ? s.id : s.scopeKind === "unit" ? `unit:${s.unitId ?? ""}` : "book";
        const cur = best.get(slot);
        if (!cur || comparePoints(s.asOf, cur.item.asOf) > 0) best.set(slot, { item: s, citations });
      }
      for (const { item: s, citations } of [...best.values()].sort((x, y) => comparePoints(x.item.asOf, y.item.asOf))) {
        out.push({
          bookId: e.bookId,
          contentVersion: e.contentVersion,
          stamp: s.asOf,
          citations,
          flags: this.flags(e, s.asOf),
          item: snapshotView(s),
        });
      }
    }
    return out;
  }

  /**
   * Voices available within the boundary (B9, BND-18): the book voice, its author's, and entities present in
   * bounds. The author's name is on the cover, so it is known wherever the reader is; what the voice draws
   * on is bounded like every other voice's.
   */
  voices(b: Boundary): Voice[] {
    const out: Voice[] = [];
    const kinds = this.d.voiceKinds ?? defaultVoiceKinds;
    for (const e of this.books(b)) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      const noFlags = this.flags(e, e.readerPoint);
      out.push({
        id: `book:${e.bookId}`,
        kind: "book",
        bookId: e.bookId,
        entityId: null,
        name: "The book",
        entityKind: null,
        realPerson: null,
        policyRole: null,
        flags: noFlags,
      });
      const author = this.d.authors?.(e.bookId);
      if (author)
        out.push({
          // The person is part of the id: another name on the cover is another voice, never the same one
          // continued, so nobody's words are carried on as someone else's.
          id: `author:${e.bookId}:${author.contributorId}`,
          kind: "author",
          bookId: e.bookId,
          entityId: null,
          name: author.name,
          entityKind: null,
          realPerson: author.realPerson ?? null,
          policyRole: author.policyRole ?? null,
          ...(author.also ? { also: author.also } : {}),
          flags: noFlags,
        });
      for (const x of this.d.knowledge.entities(e.bookId, e.contentVersion)) {
        if (!kinds.has(x.kind)) continue;
        // Available once present in bounds; for open policy (whole), once it exists (B9). A narrative
        // character needs positive presence evidence: being mentioned, or present in some unit not reached,
        // is not enough (BND-18). Kinds without a presence notion (people in nonfiction) count a mention.
        const needsPresence = presenceKinds.has(x.kind) && e.kind !== "whole";
        const present = needsPresence
          ? x.firstPresent || x.unitFirstPresent
            ? this.unitStamp(e, v, x.firstPresent ?? farFuture, x.unitFirstPresent)
            : null
          : this.unitStamp(e, v, x.firstPresent ?? x.firstSeen, x.unitFirstPresent ?? x.unitFirstSeen);
        // Never a voice for an entity `entities` would not serve (per-unit data may be partial).
        if (!present || !this.unitStamp(e, v, x.firstSeen, x.unitFirstSeen)) continue;
        out.push({
          id: `entity:${e.bookId}:${x.id}`,
          kind: "entity",
          bookId: e.bookId,
          entityId: x.id,
          name: this.displayName(e, v, x),
          entityKind: x.kind,
          realPerson: x.realPerson ?? null,
          policyRole: x.policyRole ?? null,
          ...(x.also ? { also: x.also } : {}),
          flags: this.flags(e, present),
        });
      }
    }
    return out;
  }

  /**
   * A voice's horizon at this Boundary (BND-22): the facet's rule, run over this layer's in-bounds facts
   * about the voice's own book. Whatever the rule answers is cut to what it was given, and a voice or rule
   * that cannot be found keeps nothing.
   */
  horizon(b: Boundary, voiceId: string, ruleId: string): Horizon {
    const voice = this.voices(b).find((v) => v.id === voiceId);
    const rule = this.d.horizons?.(ruleId);
    const e = voice ? b.books.find((x) => x.bookId === voice.bookId) : undefined;
    if (!voice?.entityId || !rule || !e) return closedHorizon(ruleId);
    const v = this.viewOf(e);
    const facts: HorizonFact[] = this.factsIn(b, { bookIds: [e.bookId] }).map((f) => ({
      id: f.item.id,
      type: f.item.type,
      entities: f.item.entities,
      stamp: f.stamp,
      citations: f.citations,
      payload: (f.item.payload ?? {}) as Record<string, unknown>,
      knownBy: (f.item.knownBy ?? [])
        .filter((k) => this.placeIn(e, v, k.learnedAt))
        .map((k) => ({ entityId: k.entityId, ...(k.mode ? { mode: k.mode } : {}) })),
      recorded: !!f.item.knownBy?.length || !!f.item.commonAt,
      common: f.item.common === true || (!!f.item.commonAt && this.placeIn(e, v, f.item.commonAt)),
      hindsight: f.flags.hindsight,
      outside: f.flags.outside,
    }));
    const out = rule({ entityId: voice.entityId, facts, reading: this.readingSection(e, v) });
    const given = new Set(facts.map((f) => f.id));
    const known = new Set([...out.facts].filter((id) => given.has(id)));
    const blocks = (ranges: readonly Citation[]): Set<number> => {
      const seqs = new Set<number>();
      for (const r of ranges)
        for (let s = Math.max(0, r.start.seq); s <= r.end.seq && s < v.blocks.length; s++) if (v.counts(s)) seqs.add(s);
      return seqs;
    };
    const withheld = blocks(out.withheld ?? []);
    const present = blocks(out.present);
    for (const s of withheld) present.delete(s);
    const may = blocks([...out.present, ...facts.filter((f) => known.has(f.id)).flatMap((f) => f.citations)]);
    for (const s of withheld) may.delete(s);
    const own = this.ownSnapshots(e, out, may);
    return {
      id: ruleId,
      keep: (c) => {
        if (c.kind === "turn") return true;
        if (c.bookId !== e.bookId) return false;
        if (c.kind === "fact" || c.kind === "sample") return known.has(c.id);
        if (c.kind === "snapshot") return own.has(c.id);
        return !!c.seqs?.length && c.seqs.every((s) => present.has(s));
      },
      recent: (bookId, count) => {
        if (bookId !== e.bookId) return [];
        const seqs = [...present].sort((x, y) => y - x);
        const got: number[] = [];
        for (const s of seqs) {
          if (got.length >= count) break;
          if (this.text(b, bookId, { fromSeq: s, toSeq: s })[0]?.text.trim()) got.push(s);
        }
        return got;
      },
      ...(out.samples ? { samples: out.samples.filter((id) => known.has(id)) } : {}),
    };
  }

  /**
   * The voice's own snapshots that rest only on text it may know (`may`), by id. Each is written from the one
   * before it, so one that rests on anything else ends the chain: the later ones can carry it on. One that
   * cites nothing cannot be checked, so it is not kept.
   */
  private ownSnapshots(e: BookBoundary, out: HorizonOutput, may: ReadonlySet<number>): Set<string> {
    const v = this.viewOf(e);
    const kept = new Set<string>();
    const mine = this.d.knowledge
      .snapshots(e.bookId, e.contentVersion)
      .filter((s) => out.snapshots.has(s.kind) && out.self.has(s.subjectId))
      .filter((s) => e.kind === "whole" || this.placeIn(e, v, s.asOf))
      .sort((x, y) => comparePoints(x.asOf, y.asOf));
    const ended = new Set<string>();
    for (const s of mine) {
      const chain = `${s.kind} ${s.subjectId} ${s.unitId ?? ""}`;
      if (ended.has(chain)) continue;
      const rests =
        s.citations.length > 0 &&
        s.citations.every((c) => {
          for (let q = c.start.seq; q <= c.end.seq; q++) if (v.counts(q) && !may.has(q)) return false;
          return true;
        });
      if (rests) kept.add(`snapshot:${s.id}`);
      else ended.add(chain);
    }
    return kept;
  }

  /** The section holding the boundary's point, from its first block to the point; null when whole. */
  private readingSection(e: BookBoundary, v: TextView): Citation | null {
    if (e.kind === "whole" || !e.point || e.point.seq < 0) return null;
    const id = v.section(e.point.seq)?.id;
    let from = e.point.seq;
    while (from > 0 && v.section(from - 1)?.id === id) from--;
    return { start: { seq: from, offset: 0 }, end: e.point };
  }

  // ---- text (BND-12, BND-17, BND-17a) -------------------------------------------------------------

  /** Counting blocks in bounds, the boundary block clipped at its offset (BND-12). Apparatus never grounds (B6). */
  text(b: Boundary, bookId: string, range?: { fromSeq: number; toSeq: number }): TextBlock[] {
    const out: TextBlock[] = [];
    for (const e of this.books(b, [bookId])) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      const from = Math.max(0, range?.fromSeq ?? 0);
      const to = Math.min(v.blocks.length - 1, range?.toSeq ?? v.blocks.length - 1);
      for (let s = from; s <= to; s++) {
        if (!v.counts(s)) continue;
        const blk = v.blocks[s]!;
        let text = blk.text;
        let clipped = false;
        const inUnit = e.kind === "units" && !!blk.unitId;
        if (inUnit) {
          if (!e.unitIds.includes(blk.unitId!)) continue;
        } else if (e.kind === "point" || e.kind === "units") {
          const p = e.point!;
          if (s > p.seq) continue;
          if (s === p.seq) {
            // A point inside a word clips before that word: a word cut short could read as another
            // word, even a future term ("Turk" from a longer word).
            let cut = p.offset;
            if (cut < text.length && cut > 0 && /[\p{L}\p{N}'’]/u.test(text[cut]!))
              while (cut > 0 && /[\p{L}\p{N}'’]/u.test(text[cut - 1]!)) cut--;
            if (cut === 0) continue;
            if (cut < text.length) {
              text = text.slice(0, cut);
              clipped = true;
            }
          }
        }
        out.push({
          bookId,
          seq: s,
          blockId: blk.id,
          text,
          clipped,
          unitId: blk.unitId ?? null,
          flags: this.flags(e, v.blockEnd(s)),
        });
      }
    }
    return out;
  }

  /** Server-side text search: hits within the boundary only, and never a count of the rest (BND-17). */
  searchText(
    b: Boundary,
    query: string,
    limit = 20,
  ): { bookId: string; blockId: string; seq: number; start: number; end: number; snippet: string; flags: Flags }[] {
    const q = matchTerm({ id: "query", term: query, common: false });
    if (q.tokens.length === 0) return [];
    const m = new Matcher([q]);
    const out: ReturnType<BoundedData["searchText"]> = [];
    assertBoundary(b);
    for (const e of b.books) {
      for (const blk of this.text(b, e.bookId)) {
        for (const hit of m.scan(blk.text)) {
          out.push({
            bookId: blk.bookId,
            blockId: blk.blockId,
            seq: blk.seq,
            start: hit.start,
            end: hit.end,
            snippet: blk.text.slice(Math.max(0, hit.start - 60), Math.min(blk.text.length, hit.end + 60)),
            flags: blk.flags,
          });
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  }

  /**
   * Lexical retrieval (BND-35, BND-39): in-bounds counting blocks ranked by BM25 against the query, per
   * book. Works below the searchable tier. The block the boundary cuts is scored on its clipped text.
   */
  searchLexical(b: Boundary, query: string, k = 8): LexicalHit[] {
    const out: LexicalHit[] = [];
    for (const e of this.books(b)) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      let idx = this.lexicalCache.get(v);
      if (!idx) this.lexicalCache.set(v, (idx = new LexicalIndex(v)));
      let clipped: { seq: number; text: string } | undefined;
      if (e.kind !== "whole") {
        const cut = this.text(b, e.bookId, { fromSeq: e.point!.seq, toSeq: e.point!.seq })[0];
        clipped = { seq: e.point!.seq, text: cut?.text ?? "" };
      }
      const allowed = (seq: number): boolean => {
        if (e.kind === "whole") return true;
        if (seq === e.point!.seq && !(e.kind === "units" && v.blocks[seq]!.unitId)) return (clipped?.text ?? "") !== "";
        return this.rangeIn(e, v, { start: { seq, offset: 0 }, end: v.blockEnd(seq) });
      };
      for (const h of idx.score(query, allowed, clipped).slice(0, k))
        out.push({
          bookId: e.bookId,
          contentVersion: e.contentVersion,
          seq: h.seq,
          blockId: v.blocks[h.seq]!.id,
          score: h.score,
          flags: this.flags(e, v.blockEnd(h.seq)),
        });
    }
    return out.sort((x, y) => y.score - x.score);
  }

  /** Ranked passages in bounds (BND-12: a passage straddling the point is never served; its text comes from `text`). */
  async searchPassages(
    b: Boundary,
    query: string,
    k = 8,
    turn?: TurnScope,
  ): Promise<(PassageHit & { bookId: string; contentVersion: string; flags: Flags })[]> {
    assertBoundary(b);
    if (!this.d.passages) return [];
    const out: (PassageHit & { bookId: string; contentVersion: string; flags: Flags })[] = [];
    for (const e of b.books) {
      if (e.kind === "none") continue;
      const v = this.viewOf(e);
      const within = (h: { startSeq: number; endSeq: number }): boolean =>
        this.rangeIn(e, v, { start: { seq: h.startSeq, offset: 0 }, end: v.blockEnd(h.endSeq) });
      const r = await this.d.passages(e.bookId, query, k, within, turn);
      // A different version than the boundary's is never served (BND-15).
      if (r.status !== "ok" || r.contentVersion !== e.contentVersion) continue;
      for (const h of r.hits)
        if (within(h))
          out.push({
            ...h,
            bookId: e.bookId,
            contentVersion: e.contentVersion,
            flags: this.flags(e, v.blockEnd(h.endSeq)),
          });
    }
    return out.sort((a, b2) => b2.score - a.score).slice(0, k * Math.max(1, b.books.length));
  }

  private quoteIndex(v: TextView): QuoteIndex {
    let q = this.quoteCache.get(v);
    if (q) return q;
    const chars: string[] = [];
    const seqs: number[] = [];
    const offs: number[] = [];
    let lastSpace = true;
    for (const blk of v.blocks) {
      if (!v.counts(blk.seq)) continue;
      for (let i = 0; i <= blk.text.length; i++) {
        // The end of each block acts as a space, so a quote may run across blocks (verse lines).
        const c = i === blk.text.length ? " " : normChar(blk.text[i]!);
        if (c === " " && lastSpace) continue;
        lastSpace = c === " ";
        chars.push(c);
        seqs.push(blk.seq);
        offs.push(i);
      }
    }
    q = { text: chars.join(""), seq: Int32Array.from(seqs), offset: Int32Array.from(offs) };
    this.quoteCache.set(v, q);
    return q;
  }

  /**
   * Whether a quotation is in the book within the boundary (BND-17a): the only whole-text match reader
   * code has. `beyond` carries no location.
   */
  screenQuote(b: Boundary, text: string): QuoteResult {
    assertBoundary(b);
    const needle = [...text.trim()].map(normChar).join("").replace(/ +/g, " ");
    if (!needle) return { status: "not-found" };
    let beyond = false;
    for (const e of b.books) {
      const v = this.viewOf(e);
      const idx = this.quoteIndex(v);
      for (let i = idx.text.indexOf(needle); i >= 0; i = idx.text.indexOf(needle, i + 1)) {
        const j = i + needle.length - 1;
        const start = { seq: idx.seq[i]!, offset: idx.offset[i]! };
        const end = { seq: idx.seq[j]!, offset: idx.offset[j]! + 1 };
        if (this.rangeIn(e, v, { start, end })) return { status: "in-bounds", bookId: e.bookId, start, end };
        beyond = true;
      }
    }
    return beyond ? { status: "beyond" } : { status: "not-found" };
  }

  // ---- future terms and screening (BND-24 to BND-29a) ---------------------------------------------

  /**
   * The future-terms set (BND-25): terms with no occurrence inside the boundary. For a collection, a term
   * is future when it is future in some member and occurs in bounds in none. Server-side only.
   */
  futureTerms(b: Boundary): FutureTerms {
    assertBoundary(b);
    const hit = this.futureCache.get(b.key);
    if (hit) return hit;
    const future = new Map<string, TermEntry>();
    const known = new Set<string>();
    for (const e of b.books) {
      const exempt = this.d.exemptions(e.bookId);
      for (const t of this.d.terms(e.bookId, e.contentVersion)) {
        if (exempt.has(t.normalised)) continue;
        if (knownWithin(t, e)) known.add(t.normalised);
        else if (!future.has(t.normalised)) future.set(t.normalised, t);
      }
    }
    for (const k of known) future.delete(k);
    const list = [...future.values()];
    // Shields: in-bounds phrases that contain a future term. A common word ("Aunt") counts only where it is
    // capitalised mid-sentence, so it can be future while the name around it ("Aunt Merriwen") is known.
    const futureByFirst = new Map<string, MatchTerm[]>();
    for (const t of list.map(matchTerm)) {
      const k = t.tokens[0];
      if (k) futureByFirst.set(k, [...(futureByFirst.get(k) ?? []), t]);
    }
    const shields: MatchTerm[] = [];
    const seen = new Set<string>();
    for (const e of b.books)
      for (const t of this.d.terms(e.bookId, e.contentVersion)) {
        if (!known.has(t.normalised) || seen.has(t.normalised)) continue;
        const m = matchTerm(t);
        if (m.tokens.length < 2) continue;
        const covers = m.tokens.some((tok, j) =>
          (futureByFirst.get(tok) ?? []).some(
            (f) => f.tokens.length < m.tokens.length && f.tokens.every((x, k) => m.tokens[j + k] === x),
          ),
        );
        if (!covers) continue;
        seen.add(t.normalised);
        shields.push({ ...m, common: false, shield: true });
      }
    const out: FutureTerms = {
      terms: list.map((t) => ({ id: t.id, kind: t.kind, term: t.term })),
      matcher: new Matcher([...list.map(matchTerm), ...shields]),
    };
    if (this.futureCache.size >= 256) this.futureCache.delete(this.futureCache.keys().next().value!);
    this.futureCache.set(b.key, out);
    return out;
  }

  /** Whether answers under this boundary are screened (BND-24): not for a boundary that is whole for every book. */
  screened(b: Boundary): boolean {
    assertBoundary(b);
    return b.books.some((e) => e.kind !== "whole");
  }

  /** Reveal pairs whose connection is established after the boundary, with in-bounds names (BND-29a). */
  private revealChecks(b: Boundary): RevealCheck[] {
    const out: RevealCheck[] = [];
    for (const e of b.books) {
      if (e.kind === "whole") continue;
      const pairs = this.d.reveals(e.bookId, e.contentVersion);
      if (pairs.length === 0) continue;
      const v = this.viewOf(e);
      const terms = (xs: string[], id: string): MatchTerm[] =>
        xs.filter((x) => normaliseTerm(x)).map((x, i) => matchTerm({ id: `${id}:${i}`, term: x, common: false }));
      const names = (m: RevealPair["a"]): string[] => {
        // A late alias: its forms are matched whether or not the reader has met them (BND-29a).
        if ("names" in m) return m.names;
        if (!("entityId" in m)) return [];
        const ent = this.d.knowledge.entities(e.bookId, e.contentVersion).find((x) => x.id === m.entityId);
        if (!ent || !this.unitStamp(e, v, ent.firstSeen, ent.unitFirstSeen)) return [];
        return [ent.name, ...this.aliasesOf(e, v, [ent.id]).map((a) => a.item.text)];
      };
      for (const p of pairs) {
        if (e.kind !== "none" && this.placeIn(e, v, p.established)) continue;
        const roles = [...p.roleWords, ...("role" in p.a ? [p.a.role] : []), ...("role" in p.b ? [p.b.role] : [])];
        let a = terms(names(p.a), `${p.id}:a`);
        let bb = terms(names(p.b), `${p.id}:b`);
        if (a.length === 0) [a, bb] = [bb, []];
        if (a.length === 0) continue;
        out.push({ pairId: p.id, a, b: bb, roleWords: terms(roles, `${p.id}:r`), links: terms(p.links, `${p.id}:l`) });
      }
    }
    return out;
  }

  /** A new stream screen for one answer under this boundary, or null when the boundary is whole (BND-24). */
  screen(b: Boundary): (() => StreamScreen) | null {
    if (!this.screened(b)) return null;
    const terms = this.futureTerms(b).matcher;
    const reveals = this.revealChecks(b);
    return () => new StreamScreen(terms, reveals, (t) => new Matcher(t));
  }

  /**
   * Context lint (BND-29): items of an assembled context that contain a future term are data defects;
   * they are dropped and reported by id with the term id (never the term text).
   */
  lintContext<T extends { id: string; text: string }>(
    b: Boundary,
    items: readonly T[],
  ): { kept: T[]; dropped: { id: string; termId: string }[] } {
    if (!this.screened(b)) return { kept: [...items], dropped: [] };
    const m = this.futureTerms(b).matcher;
    const kept: T[] = [];
    const dropped: { id: string; termId: string }[] = [];
    for (const it of items) {
      const hit = m.scan(it.text)[0];
      if (hit) dropped.push({ id: it.id, termId: hit.term.id });
      else kept.push(it);
    }
    return { kept, dropped };
  }
}

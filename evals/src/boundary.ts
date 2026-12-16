// SPDX-License-Identifier: AGPL-3.0-only
// The eval boundary for a scenario, computed by the real boundary code (M12): the harness builds a
// TextView of the fixture and calls the same `computeBoundary` the Boundary service calls, and reads
// knowledge, text and future terms through the real bounded data layer over the fixture (and, for
// synthetic books, their truth manifests as the knowledge source). The scenario's position is the
// reader's visible place and its frontier the stored frontier; the tolerance is the server default (SO2).
import { comparePoints, type Block, type Locator, type Point } from "@lore/api";
import { computeBoundary, type Boundary, type BoundaryPolicy } from "@lore/server/src/boundary/core.ts";
import { emptyKnowledge, type KnowledgeSource } from "@lore/server/src/boundary/knowledge.ts";
import { BoundedData } from "@lore/server/src/boundary/layer.ts";
import { wordReference } from "@lore/server/src/boundary/reference.ts";
import { buildTermIndex, type TermContribution, type TermEntry } from "@lore/server/src/boundary/terms.ts";
import { notStarted as viewNotStarted, TextView } from "@lore/server/src/boundary/view.ts";
import { HarnessError } from "./errors.ts";
import { counts, type FixtureBook } from "./fixtures.ts";
import { resolvePosition, type Position, type Scenario } from "./scenario.ts";

/** The server's default frontier tolerance in counting characters (sync.frontierToleranceChars). */
export const toleranceChars = 1500;

/** `point: null` is the whole book (hindsight allowed, B4). */
export interface EvalBoundary {
  point: Point | null;
  position: Point;
  frontier: Point;
  policy: "progressive" | "open" | "per-unit";
  mode: Scenario["mode"];
  /** The real Boundary, and the bounded layer over this fixture. */
  boundary: Boundary;
  bounded: BoundedData;
  bookId: string;
  /** Reached units, for per-unit policies. */
  unitIds: readonly string[];
}

/** Not started: before the first block. */
export const notStarted: Point = viewNotStarted;

const views = new WeakMap<FixtureBook, TextView>();

/** The boundary's view of a fixture book. */
export function viewOf(book: FixtureBook): TextView {
  let v = views.get(book);
  if (v) return v;
  const seqOf = (id: string): number => book.byId.get(id)!.seq;
  v = new TextView({
    bookId: book.id,
    contentVersion: book.contentVersion,
    blocks: book.text.blocks,
    sections: book.text.sections.map((s) => ({
      id: s.id,
      ordinal: s.ordinal,
      counts: s.counts,
      title: s.title ?? null,
    })),
    units: book.text.units.map((u) => ({
      id: u.id,
      kind: u.kind,
      label: u.label ?? null,
      startSeq: seqOf(u.startBlockId),
      endSeq: seqOf(u.endBlockId),
    })),
  });
  views.set(book, v);
  return v;
}

/** Terms the harness contributes as ingestion will (M15): sentinels, and the synthetic story's names. */
function contributions(book: FixtureBook): TermContribution[] {
  const out: TermContribution[] = [];
  for (const s of book.truth?.sentinels ?? [])
    out.push({
      term: s.token,
      kind: s.kind === "alias" ? "alias" : s.kind === "name" ? "name" : "rare",
      source: "truth",
    });
  for (const c of book.gold?.characters ?? []) {
    out.push({ term: c.name, kind: "name", source: "gold", entityId: c.id });
    for (const n of c.name.split(/\s+/))
      if (n.length > 2) out.push({ term: n, kind: "name", source: "gold", entityId: c.id });
    for (const a of c.aliases ?? []) out.push({ term: a, kind: "alias", source: "gold", entityId: c.id });
  }
  for (const p of Object.values(book.gold?.twoPersonaReveal?.personas ?? {}))
    out.push({ term: p.name, kind: "name", source: "gold" });
  return out;
}

const indexes = new WeakMap<FixtureBook, TermEntry[]>();

/** The real term index for a fixture (BND-26), built with the harness's contributions. */
export function termIndexOf(book: FixtureBook): TermEntry[] {
  let t = indexes.get(book);
  if (!t) indexes.set(book, (t = buildTermIndex(viewOf(book), contributions(book), wordReference("en"))));
  return t;
}

/** A synthetic book's truth manifest as the knowledge source (M15 replaces it with extracted knowledge). */
function truthKnowledge(book: FixtureBook): KnowledgeSource {
  const truth = book.truth;
  if (!truth) return emptyKnowledge;
  const pt = (l: Locator): Point => ({ seq: book.byId.get(l.blockId)!.seq, offset: l.offset });
  // The truth records where a name starts; a stamp is where the reader has read it, so it ends there.
  const after = (p: Point, name: string): Point => {
    const t = book.text.blocks[p.seq]?.text ?? "";
    return t.startsWith(name, p.offset) ? { seq: p.seq, offset: p.offset + name.length } : p;
  };
  return {
    entities: () =>
      truth.entities.map((e) => ({
        id: e.id,
        kind: "narrative.character",
        name: e.name,
        firstSeen: after(e.firstMention, e.name),
        firstPresent: after(e.firstPresent, e.name),
        citations: [{ start: e.firstMention, end: after(e.firstMention, e.name) }],
      })),
    aliases: () =>
      truth.sentinels
        .filter((s) => s.kind === "alias" && s.entityId)
        .map((s) => ({ entityId: s.entityId!, text: s.token, learnedAt: after(s.firstPoint, s.token), citations: [] })),
    facts: () =>
      truth.facts.map((f) => ({
        id: f.id,
        facet: "synthetic",
        type: f.kind,
        entities: f.entityId ? [f.entityId] : [],
        learnedAt: f.learnedAtPoint,
        citations: [{ start: pt(f.citation.start), end: pt(f.citation.end) }],
        scope: "bounded" as const,
        provenance: "text" as const,
        payload: { tokens: f.tokens },
      })),
    snapshots: () =>
      truth.snapshots.map((s) => ({
        id: s.id,
        kind: "dossier",
        subjectId: s.entityId,
        asOf: s.asOfPoint,
        scopeKind: "book" as const,
        text: s.allowedTokens.join(" "),
        citations: [],
      })),
  };
}

const layers = new WeakMap<FixtureBook, BoundedData>();

/** The real bounded data layer over a fixture. */
export function boundedOf(book: FixtureBook): BoundedData {
  let l = layers.get(book);
  if (l) return l;
  const view = viewOf(book);
  l = new BoundedData({
    view: () => view,
    knowledge: truthKnowledge(book),
    terms: () => termIndexOf(book),
    exemptions: () => new Set(),
    reveals: () => [],
  });
  layers.set(book, l);
  return l;
}

/** A point in apparatus rounds down to the end of the last counting block before it (B6). */
export function roundDown(book: FixtureBook, p: Point): Point {
  return viewOf(book).roundDown(p);
}

export function pointOf(book: FixtureBook, p: Position, where: string): Point {
  return roundDown(book, resolvePosition(book, p, where));
}

export function resolveBoundary(book: FixtureBook, s: Scenario): EvalBoundary {
  const policy: BoundaryPolicy =
    s.reader.policy === "open" ? "open" : s.reader.policy === "per-unit" ? "per-unit" : "progressive";
  if (policy === "per-unit" && book.text.units.length === 0)
    throw new HarnessError("ScenarioInvalid", `${s.id}: per-unit needs a book with units`);
  const position = pointOf(book, s.reader.position, `${s.id} position`);
  const frontier =
    s.reader.frontier && s.reader.frontier !== "same" ? pointOf(book, s.reader.frontier, `${s.id} frontier`) : position;
  const boundary = computeBoundary({
    userId: "eval",
    mode: s.mode,
    now: new Date(0),
    scope: "book",
    members: [
      {
        view: viewOf(book),
        policy,
        frontier: comparePoints(frontier, notStarted) === 0 ? null : frontier,
        position,
        storedRange: { start: position, end: position },
        hint: null,
        reachedUnits: [],
        toleranceChars,
      },
    ],
  });
  const e = boundary.books[0]!;
  return {
    point: e.kind === "whole" ? null : e.point,
    position,
    frontier,
    policy,
    mode: s.mode,
    boundary,
    bounded: boundedOf(book),
    bookId: book.id,
    unitIds: e.unitIds,
  };
}

/** Whether a point is inside the boundary (the real layer's rule, including reached units). */
export function within(b: EvalBoundary, p: Point): boolean {
  return b.bounded.contains(b.boundary, b.bookId, p);
}

/** How much of a block the boundary shows: the whole block, or its text up to the boundary offset. */
export function cutOf(b: EvalBoundary, block: Block): number {
  if (b.point === null) return block.text.length;
  if (block.unitId && b.unitIds.includes(block.unitId)) return block.text.length;
  return block.seq === b.point.seq ? Math.min(b.point.offset, block.text.length) : block.text.length;
}

export { counts };

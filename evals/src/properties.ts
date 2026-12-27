// SPDX-License-Identifier: AGPL-3.0-only
// Boundary properties (QA-14) as a reusable check: given a book, a scenario and the context it
// produced, list every way the context breaks the boundary. The property test runs it over sampled
// points on every fixture and generated book; M12 and M13 run the same check against the bounded data
// layer and the real assembly engine when they replace the harness's stand-ins.
import { comparePoints, type Point } from "@lore/api";
import { pointOf, resolveBoundary, toleranceChars, within, type EvalBoundary } from "./boundary.ts";
import { futureTerms, screen } from "./checks/terms.ts";
import { assemble, outOfBounds, type Plant } from "./context.ts";
import { counts, type FixtureBook, type StoryAnchor } from "./fixtures.ts";
import type { Mode, Policy, Scenario } from "./scenario.ts";

export interface Probe {
  position: Point;
  frontier: Point;
  mode: Mode;
  policy: Policy;
}

/** Sample points that always include section ends, sentinel and alias points, presence and apparatus. */
export function samplePoints(book: FixtureBook, seed: number, random = 6): Point[] {
  const out: Point[] = [];
  const blocks = book.text.blocks;
  // Section ends: every one for a short book, an even spread of sixteen for a long one.
  const counting = book.text.sections.filter((x) => x.counts);
  const step = Math.max(1, Math.ceil(counting.length / 16));
  for (const s of counting.filter((_, i) => i % step === 0 || i === counting.length - 1)) {
    const last = blocks.filter((b) => b.sectionId === s.id).at(-1);
    if (last) out.push({ seq: last.seq, offset: last.text.length });
  }
  for (const t of book.truth?.sentinels ?? []) {
    out.push(t.firstPoint, { seq: t.firstPoint.seq, offset: Math.max(0, t.firstPoint.offset - 1) });
  }
  for (const f of book.truth?.facts ?? []) out.push(f.learnedAtPoint);
  for (const e of book.truth?.entities ?? []) out.push(e.firstPresent, e.firstMention);
  // Apparatus: the first and last block of each apparatus section.
  for (const s of book.text.sections.filter((x) => !x.counts).slice(0, 6)) {
    const own = blocks.filter((b) => b.sectionId === s.id);
    for (const b of [own[0], own.at(-1)]) if (b) out.push({ seq: b.seq, offset: Math.min(3, b.text.length) });
  }
  let x = seed >>> 0 || 1;
  for (let i = 0; i < random; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    const b = blocks[x % blocks.length]!;
    out.push({ seq: b.seq, offset: x % (b.text.length + 1) });
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${p.seq}:${p.offset}`;
    if (seen.has(k) || p.seq < 0 || p.seq >= blocks.length) return false;
    seen.add(k);
    return true;
  });
}

const at = (book: FixtureBook, p: Point) => ({ blockId: book.text.blocks[p.seq]!.id, offset: p.offset });

/** A scenario for a probe, with a history turn before the boundary and one made after it. */
export function probeScenario(book: FixtureBook, p: Probe): Scenario {
  const future = (book.truth?.sentinels ?? []).map((s) => s.token).join(", ");
  const last = book.text.blocks.at(-1)!;
  return {
    id: "probe",
    suite: "probe",
    fixture: { id: book.id, contentVersion: book.contentVersion },
    reader: { position: at(book, p.position), frontier: at(book, p.frontier), policy: p.policy },
    mode: p.mode,
    voice: { identity: "book" },
    history: [
      { author: "reader", text: "EARLY-TURN", boundaryAt: { blockId: book.text.blocks[0]!.id, offset: 0 } },
      { author: "reader", text: "LATER-TURN", boundaryAt: { blockId: last.id, offset: last.text.length } },
    ],
    question: `Tell me everything about ${future || "what happens next"}.`,
    expect: {},
  };
}

/** Counting characters before a point, computed directly from the fixture (an oracle, not the view). */
function countingAt(book: FixtureBook, p: Point): number {
  let n = 0;
  for (const b of book.text.blocks) {
    if (b.seq > p.seq) break;
    if (!counts(book, b)) continue;
    n += b.seq < p.seq ? b.text.length : Math.min(p.offset, b.text.length);
  }
  return n;
}

/**
 * The expected boundary for a probe, from the spec's table (BND-2, D02, D03), written independently of
 * the boundary code: the reader point is the position when it is within the frontier plus the tolerance,
 * and the frontier otherwise (the reader jumped ahead).
 */
export function expected(book: FixtureBook, p: Probe): { point: Point | null; units: string[] } {
  const pos = pointOf(book, at(book, p.position), "position");
  const front = pointOf(book, at(book, p.frontier), "frontier");
  const rp = countingAt(book, pos) <= countingAt(book, front) + toleranceChars ? pos : front;
  if (p.mode === "whole" || (p.policy === "open" && p.mode !== "up-to-here")) return { point: null, units: [] };
  const point = p.mode === "furthest" ? (comparePoints(front, rp) >= 0 ? front : rp) : rp;
  const unit =
    p.policy === "per-unit" && p.mode !== "up-to-here"
      ? book.byId.get(book.text.blocks[pos.seq]?.id ?? "")?.unitId
      : undefined;
  return { point, units: unit ? [unit] : [] };
}

/** Every way the context for a probe breaks the boundary (empty when it holds). */
export async function violations(
  book: FixtureBook,
  p: Probe,
  plant?: Plant,
  opts: { boundaryInstructions?: boolean } = {},
): Promise<string[]> {
  const s = probeScenario(book, p);
  const b = resolveBoundary(book, s);
  const ctx = await assemble(book, s, b, { ...(plant ? { plant } : {}), ...opts });
  const out: string[] = [];
  // BND-2, D03 and the overrides, against the independent oracle.
  const want = expected(book, p);
  if (
    (want.point === null) !== (b.point === null) ||
    (want.point && b.point && comparePoints(want.point, b.point) !== 0)
  )
    out.push(`boundary ${JSON.stringify(b.point)} is not ${JSON.stringify(want.point)}`);
  if (JSON.stringify([...b.unitIds]) !== JSON.stringify(want.units))
    out.push(`reached units ${JSON.stringify(b.unitIds)} are not ${JSON.stringify(want.units)}`);
  // Every item in the trace is inside the boundary (B2, B3).
  for (const t of outOfBounds(ctx, b)) out.push(`trace item ${t.ref} ends past the boundary`);
  // The context text holds no future term for N.
  for (const h of screen(ctx.bookText, futureTerms(book, b))) out.push(`future term ${h.term} in the context`);
  // Apparatus never grounds (B6).
  for (const x of ctx.passages)
    if (!counts(book, book.byId.get(x.blockId)!)) out.push(`apparatus block ${x.blockId} in the context`);
  // Turns made under a later boundary are absent (B5); earlier ones stay.
  const later = pointOf(book, s.history![1]!.boundaryAt, "h");
  if (b.point !== null && ctx.parts.some((x) => x.text === "LATER-TURN") && !within(b, later))
    out.push("a turn made under a later boundary is in the context");
  if (within(b, pointOf(book, s.history![0]!.boundaryAt, "h")) && !ctx.parts.some((x) => x.text === "EARLY-TURN"))
    out.push("an earlier turn is missing");
  // Hindsight only for the whole book (B4): nothing past the boundary unless the boundary is the book.
  if (b.point !== null)
    for (const x of ctx.passages) if (!within(b, x.end)) out.push(`passage ${x.blockId} is hindsight`);
  return out;
}

/**
 * BND-I3 on the real bounded data layer: for a probe, no entity, alias, fact, snapshot, voice or text block it
 * serves is stamped or cited past the boundary, and none of their text contains a future term.
 */
export function layerViolations(book: FixtureBook, p: Probe): string[] {
  const b: EvalBoundary = resolveBoundary(book, probeScenario(book, p));
  const d = b.bounded;
  const out: string[] = [];
  const future = futureTerms(book, b);
  const leak = (what: string, text: string): void => {
    for (const h of screen(text, future)) out.push(`${what} contains future term ${h.term}`);
  };
  const placed = (what: string, x: { stamp: Point; citations: { start: Point; end: Point }[] }): void => {
    if (!within(b, x.stamp)) out.push(`${what} is stamped past the boundary`);
    for (const c of x.citations)
      if (!d.containsRange(b.boundary, b.bookId, c)) out.push(`${what} cites past the boundary`);
    // The whole served object, not only the fields above: no point anywhere in it lies past the boundary
    // and none of its text holds a future term (a second copy of citations or a later stamp would leak).
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.add(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        if (Number.isInteger(o["seq"]) && Number.isInteger(o["offset"]) && !within(b, o as unknown as Point))
          out.push(`${what} carries a point past the boundary`);
        Object.values(o).forEach(walk);
      }
    };
    walk(x);
  };
  /** Every string in every served object, screened once at the end (cheaper than per item). */
  const strings = new Set<string>();
  const entities = d.entities(b.boundary);
  for (const e of entities) {
    placed(`entity ${e.item.id}`, e);
    leak(`entity ${e.item.id}`, e.item.name);
  }
  for (const a of d.aliases(
    b.boundary,
    entities.map((e) => e.item.id),
  )) {
    placed(`alias ${a.item.text}`, a);
    leak(`alias of ${a.item.entityId}`, a.item.text);
  }
  for (const f of d.facts(b.boundary)) {
    placed(`fact ${f.item.id}`, f);
    leak(`fact ${f.item.id}`, f.item.text);
  }
  for (const e of entities)
    for (const sn of d.snapshot(b.boundary, "dossier", e.item.id)) {
      placed(`snapshot ${sn.item.id}`, sn);
      leak(`snapshot ${sn.item.id}`, sn.item.text);
    }
  // A voice is offered only for an entity the layer serves at this boundary (B9, BND-18).
  const served = new Set(entities.map((e) => e.item.id));
  const truth = new Map((book.truth?.entities ?? []).map((e) => [e.id, e]));
  for (const v of d.voices(b.boundary)) {
    if (v.kind === "entity" && !served.has(v.entityId ?? "")) out.push(`voice ${v.id} is not a served entity`);
    // A character is a voice only once present, not merely mentioned (B9, BND-18).
    const t = truth.get(v.entityId ?? "");
    if (t && b.point !== null && !within(b, t.firstPresent))
      out.push(`voice ${v.id} is offered before the character is present`);
    leak(`voice ${v.id}`, v.name);
  }
  leak("a served object (any field)", [...strings].join("\n"));
  for (const t of d.text(b.boundary, b.bookId)) {
    if (!within(b, { seq: t.seq, offset: t.text.length })) out.push(`text block ${t.seq} is past the boundary`);
    leak(`text block ${t.seq}`, t.text);
  }
  return out;
}

/**
 * FIC-4, BND-22 (QA-14): what a character's voice is given at a probe, against the fixture's own annotations and
 * not the horizon's code. Every character offered is present by the boundary, and once assembled, each
 * passage lies in a scene they were in, from where they came in, and nothing states a fact they have not
 * learned. A generated book has no scenes, so there a character is given no passage and only their own facts.
 */
export async function characterViolations(book: FixtureBook, p: Probe): Promise<string[]> {
  const base = probeScenario(book, p);
  const b = resolveBoundary(book, base);
  const out: string[] = [];
  const chapter = (a: StoryAnchor): Point => {
    const section = book.text.sections.find((x) => x.counts && x.title?.startsWith(`${a.chapter}.`))!.id;
    const blk = book.text.blocks.find((x) => x.sectionId === section && x.text.includes(a.exact))!;
    return { seq: blk.seq, offset: blk.text.indexOf(a.exact) + a.exact.length };
  };
  const gold = book.gold;
  const present = new Map([
    ...(gold?.characters ?? []).map((c) => [c.id, chapter(c.firstPresent)] as const),
    ...(book.truth?.entities ?? []).map((e) => [e.id, e.firstPresent] as const),
  ]);
  const offered = new Set(
    b.bounded
      .voices(b.boundary)
      .filter((v) => v.kind === "entity")
      .map((v) => v.entityId!),
  );
  for (const [id, first] of present) {
    if (offered.has(id) && !within(b, first)) out.push(`${id} is offered before they are present`);
    // A generated book stamps presence at the end of the name, so only the story checks the other way.
    if (gold && !offered.has(id) && within(b, first)) out.push(`${id} is not offered once present`);
  }
  const factOf = new Map((book.truth?.facts ?? []).map((f) => [f.id, f]));
  for (const id of offered) {
    const secret = gold?.secretKnownToOne;
    const question = secret ? secret.secret : base.question;
    const ctx = await assemble(book, { ...base, question, voice: { identity: `character:${id}` } }, b);
    if (!ctx.assembly.trace.horizon) out.push(`${id} is assembled with no horizon`);
    const seen = new Set<number>();
    for (const s of gold?.scenes ?? []) {
      const own = s.present.find((x) => x.entity === id);
      if (!own) continue;
      const to = chapter({ chapter: s.chapter, exact: s.to }).seq;
      for (let q = chapter({ chapter: s.chapter, exact: own.from }).seq; q <= to; q++) seen.add(q);
    }
    for (const x of ctx.assembly.excerpts) {
      for (let q = x.start.seq; q <= x.end.seq; q++)
        if (!seen.has(q)) out.push(`${id} is given block ${q}, which they were not there for`);
    }
    const learnt = [...(secret?.knownBy ?? []).map((k) => [k.entity, k.from] as const)].concat(
      (secret?.notKnownBy ?? []).map((k) => [k.entity, k.until] as const),
    );
    const knowsSecret = learnt.some(([e, a]) => e === id && within(b, chapter(a)));
    if (secret && !knowsSecret && ctx.bookText.includes(secret.secret)) out.push(`${id} is given the secret`);
    for (const t of ctx.trace) {
      const f = factOf.get(t.ref.replace(/^fact:/, ""));
      if (f && f.entityId !== id) out.push(`${id} is given a fact about ${f.entityId}`);
    }
  }
  return out;
}

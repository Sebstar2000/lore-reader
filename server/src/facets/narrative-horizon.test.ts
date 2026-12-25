// SPDX-License-Identifier: AGPL-3.0-only
// The character horizon rule on its own (FIC-4, BND-23), and the layer's hook around it (BND-22, BND-I4).
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import type { HorizonFact, HorizonRule } from "../boundary/horizon.ts";
import type { EntityItem, FactItem, KnowledgeSource } from "../boundary/knowledge.ts";
import { BoundedData } from "../boundary/layer.ts";
import { tinyView } from "../boundary/testing.ts";
import { Assembler, ContextError } from "../context/assemble.ts";
import { recipes } from "../context/recipes.ts";
import { FacetRegistry } from "../ingestion/registry.ts";
import { narrative } from "./narrative.ts";
import { characterHorizon, characterHorizonId } from "./narrative-horizon.ts";

const P = (seq: number, offset = 5): Point => ({ seq, offset });
let n = 0;
const fact = (type: string, from: number, x: Partial<HorizonFact> = {}, to = from): HorizonFact => ({
  id: `f${++n}`,
  type: `narrative.${type}`,
  entities: [],
  stamp: P(to),
  citations:
    from === to
      ? [{ start: P(from, 0), end: P(from) }]
      : [
          { start: P(from, 0), end: P(from) },
          { start: P(to, 0), end: P(to) },
        ],
  payload: {},
  knownBy: [],
  common: false,
  hindsight: false,
  outside: false,
  ...x,
});
const scene = (from: number, to: number, povId = ""): HorizonFact => fact("scene", from, { payload: { povId } }, to);
const appears = (id: string, at: number, how = "acts"): HorizonFact =>
  fact("appearance", at, { entities: [id], payload: { characterId: id, how } });
const run = (facts: HorizonFact[], reading: { start: Point; end: Point } | null = null, entityId = "ann") =>
  characterHorizon({ entityId, facts, reading });
const seqs = (r: { present: readonly { start: Point; end: Point }[] }): number[] => {
  const s = new Set<number>();
  for (const x of r.present) for (let i = x.start.seq; i <= x.end.seq; i++) s.add(i);
  return [...s].sort((a, b) => a - b);
};

describe("what a character knows (FIC-4)", { tags: ["unit"] }, () => {
  it("was there from where they first act to the end of the scene, or for all of one told from their view", () => {
    expect(seqs(run([scene(0, 4), appears("ann", 2), scene(5, 8), appears("bob", 5)]))).toEqual([2, 3, 4]);
    expect(seqs(run([scene(0, 4, "ann")]))).toEqual([0, 1, 2, 3, 4]);
    // A letter shows its writer's words, not the writer in the room.
    expect(seqs(run([scene(0, 4), appears("ann", 2, "writes")]))).toEqual([2]);
    // Someone only seen may be asleep, far off or dead: no more than that block.
    expect(seqs(run([scene(0, 4), appears("ann", 2, "perceived")]))).toEqual([2]);
    // A block two scenes share opens the later one.
    expect(seqs(run([scene(0, 4), scene(4, 6), appears("ann", 4)]))).toEqual([4, 5, 6]);
  });

  it("is still there in a scene the reader is in the middle of, and nowhere else without one", () => {
    const reading = { start: P(5, 0), end: P(9) };
    expect(seqs(run([scene(0, 4), appears("ann", 7)], reading))).toEqual([7, 8, 9]);
    // In an earlier section, or before a scene that has ended, an appearance no scene covers is one block.
    expect(seqs(run([appears("ann", 2)], reading))).toEqual([2]);
    expect(seqs(run([appears("ann", 6), scene(7, 8)], reading))).toEqual([6]);
    expect(seqs(run([appears("ann", 7)], null))).toEqual([7]);
  });

  it("knows what they are recorded as knowing, common knowledge, and otherwise what they were there for", () => {
    const base = [scene(0, 4), appears("ann", 2), scene(5, 8), appears("bob", 5)];
    const told = fact("event", 6, { knownBy: [{ entityId: "ann", mode: "told" }] });
    const secret = fact("event", 3, { knownBy: [{ entityId: "bob" }] });
    const common = fact("event", 7, { common: true });
    const seen = fact("description", 3);
    const before = fact("description", 1);
    const elsewhere = fact("event", 6);
    // Seen in part only: a fact resting on two places needs both.
    const half = fact("relationship-state", 3, {}, 6);
    const known = run([...base, told, secret, common, seen, before, elsewhere, half]).facts;
    for (const f of [told, common, seen]) expect(known, f.id).toContain(f.id);
    for (const f of [secret, before, elsewhere, half]) expect(known, f.id).not.toContain(f.id);
  });

  it("never knows an outside fact or one written with hindsight, even as common knowledge", () => {
    const facts = [
      scene(0, 4, "ann"),
      fact("event", 2, { hindsight: true, common: true }),
      fact("event", 2, { outside: true }),
    ];
    expect(run(facts).facts).toEqual(new Set([facts[0]!.id]));
  });

  it("treats two characters the text has shown to be one as one, and keeps them apart without the link", () => {
    const others = [scene(0, 4), appears("bob", 1)];
    const seen = fact("event", 3);
    const link = fact("identity-reveal", 9, { entities: ["ann", "bob"], payload: { aId: "ann", bId: "bob" } });
    expect(run([...others, seen]).facts).not.toContain(seen.id);
    const joined = run([...others, seen, link, appears("ann", 9)]);
    expect(joined.facts).toContain(seen.id);
    expect(joined.facts).toContain(link.id);
    expect(joined.self).toEqual(new Set(["ann", "bob"]));
    // Told to the reader while neither was there: the character learns neither it nor what the other knows.
    const secret = fact("event", 3, { knownBy: [{ entityId: "bob" }] });
    const unaware = run([...others, seen, secret, link]);
    expect(unaware.self).toEqual(new Set(["ann"]));
    for (const f of [seen, secret, link]) expect(unaware.facts).not.toContain(f.id);
  });

  it("speaks in the manner of its own lines, spread over the story, never of a line with no speaker", () => {
    const quote = (at: number, who: string[], text: string, attribution = "explicit"): HorizonFact =>
      fact("quotation", at, { entities: who, payload: { text, attribution } });
    const own = Array.from({ length: 40 }, (_, i) =>
      quote(i, ["ann"], `Line number ${i}`, i % 2 ? "explicit" : "inferred"),
    );
    const unknown = Array.from({ length: 10 }, (_, i) => quote(i, [], "Who said this?", "unknown"));
    const got = run([...own, ...unknown]).samples!;
    expect(got).toHaveLength(8);
    const at = got.map((id) => own.findIndex((f) => f.id === id));
    expect(at).not.toContain(-1);
    // Latest first, from every part of the story, each clearly attributed.
    expect(at[0]!).toBeGreaterThan(34);
    expect(at.at(-1)!).toBeLessThan(6);
    for (const i of at) expect(i % 2).toBe(1);
    expect(run(unknown).samples).toEqual([]);
  });
});

// ---- the hook in the bounded layer, and assembly around it ----

const view = tinyView([
  {
    title: "One",
    paras: ["Ann came in with a red lamp.", "Bob sat by the fire and hid the key.", "Ann saw the fire was out."],
  },
  { title: "Two", paras: ["Bob dug by the river at night.", "The river ran cold and the key sank.", "Ann slept."] },
]);
const stored = (id: string, type: string, seq: number, x: Partial<FactItem> = {}): FactItem => ({
  id,
  facet: "narrative",
  type: `narrative.${type}`,
  entities: [],
  learnedAt: { seq, offset: 8 },
  citations: [{ start: { seq, offset: 0 }, end: { seq, offset: 8 } }],
  scope: "bounded",
  provenance: "text",
  payload: { text: `FACT-${id}` },
  ...x,
});
const person = (id: string, name: string, seq: number): EntityItem => ({
  id,
  kind: "narrative.character",
  name,
  firstSeen: { seq, offset: name.length },
  firstPresent: { seq, offset: name.length },
  citations: [],
});
const source: KnowledgeSource = {
  entities: () => [person("ann", "Ann", 0), person("bob", "Bob", 1)],
  aliases: () => [],
  facts: () => [
    stored("s1", "scene", 0, {
      learnedAt: view.blockEnd(2),
      citations: [
        { start: P(0, 0), end: P(0) },
        { start: P(2, 0), end: view.blockEnd(2) },
      ],
      allCitationsRequired: true,
      payload: { placeIds: [], povId: "" },
    }),
    stored("a1", "appearance", 0, { entities: ["ann"], payload: { characterId: "ann", how: "acts" } }),
    stored("b1", "appearance", 1, { entities: ["bob"], payload: { characterId: "bob", how: "acts" } }),
    stored("b2", "appearance", 3, { entities: ["bob"], payload: { characterId: "bob", how: "acts" } }),
    stored("lamp", "event", 0, { entities: ["ann"] }),
    stored("key", "event", 1, { entities: ["bob"], knownBy: [{ entityId: "bob", learnedAt: P(1, 8) }] }),
    // Ann is told of the river only at the start of block 5.
    stored("river", "event", 3, {
      entities: ["bob"],
      knownBy: [
        { entityId: "bob", learnedAt: P(3, 8) },
        { entityId: "ann", learnedAt: P(5, 3) },
      ],
    }),
    stored("cold", "event", 4, { commonAt: P(5, 3) }),
  ],
  snapshots: () => [
    {
      id: "st",
      kind: "narrative.character-state",
      subjectId: "ann",
      asOf: P(2),
      scopeKind: "book",
      text: "STATE-ann",
      citations: [],
    },
    {
      id: "ds",
      kind: "narrative.dossier",
      subjectId: "ann",
      asOf: P(2),
      scopeKind: "book",
      text: "DOSSIER-ann",
      citations: [],
    },
    {
      id: "sb",
      kind: "narrative.character-state",
      subjectId: "bob",
      asOf: P(2),
      scopeKind: "book",
      text: "STATE-bob",
      citations: [],
    },
  ],
};
const registry = new FacetRegistry();
registry.register(narrative);
const layer = (rule?: HorizonRule): BoundedData =>
  new BoundedData({
    view: () => view,
    knowledge: source,
    terms: () => [],
    exemptions: () => new Set(),
    reveals: () => [],
    horizons: (id) => rule ?? registry.horizon(id),
  });
const at = (p: Point): Boundary =>
  computeBoundary({
    userId: "u",
    mode: "follow",
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy: "progressive",
        frontier: p,
        position: p,
        storedRange: null,
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
      },
    ],
  });
const annId = "entity:book-1:ann";

describe("the horizon hook (BND-22, BND-I4)", { tags: ["unit"] }, () => {
  const factsKept = (L: BoundedData, b: Boundary, voice = annId): string[] => {
    const h = L.horizon(b, voice, characterHorizonId);
    return L.facts(b)
      .filter((f) => h.keep({ id: f.item.id, kind: "fact", bookId: f.bookId, entityIds: f.item.entities }))
      .map((f) => f.item.id);
  };

  it("gives a character a fact only from the point where they learn it", () => {
    const L = layer();
    expect(factsKept(L, at(view.blockEnd(4)))).not.toContain("river");
    expect(factsKept(L, at(view.blockEnd(4)))).not.toContain("cold");
    expect(factsKept(L, at(view.blockEnd(5)))).toEqual(expect.arrayContaining(["river", "cold"]));
    expect(factsKept(L, at(view.blockEnd(5)))).not.toContain("key");
    expect(factsKept(L, at(view.blockEnd(5)), "entity:book-1:bob")).toEqual(expect.arrayContaining(["key", "river"]));
  });

  it("keeps only what the layer gave the rule, whatever the rule answers", () => {
    const greedy: HorizonRule = (i) => ({
      facts: new Set([...i.facts.map((f) => f.id), "river", "made-up"]),
      present: [{ start: P(-3, 0), end: P(900) }],
      self: new Set(["ann"]),
      snapshots: new Set(["narrative.character-state"]),
      samples: ["made-up", "lamp"],
    });
    const h = layer(greedy).horizon(at(view.blockEnd(2)), annId, "x");
    expect(h.keep({ id: "river", kind: "fact", bookId: "book-1", entityIds: [] })).toBe(false);
    expect(h.samples).toEqual(["lamp"]);
    // "Just now" never runs past the boundary.
    expect(h.recent!("book-1", 10)).toEqual([2, 1, 0]);
  });

  it("keeps nothing when the rule, the voice or its presence cannot be found (fail closed)", () => {
    const L = layer();
    const item = { id: "lamp", kind: "fact" as const, bookId: "book-1", entityIds: ["ann"] };
    expect(L.horizon(at(view.blockEnd(5)), annId, "narrative.no-such-rule").keep(item)).toBe(false);
    expect(L.horizon(at(view.blockEnd(5)), "entity:book-1:nobody", characterHorizonId).keep(item)).toBe(false);
    // Bob is not in the story yet.
    expect(L.horizon(at(P(0)), "entity:book-1:bob", characterHorizonId).keep(item)).toBe(false);
  });

  it("assembles a character's context from what they know and nothing else (FIC-I1)", async () => {
    const L = layer();
    const b = at(view.blockEnd(4));
    const voice = {
      id: annId,
      identity: "character",
      stance: "conversation",
      persona: {
        snapshots: [{ kind: "narrative.character-state", subjectId: "ann" }],
        facts: [{ entityIds: ["ann"] }],
      },
      horizon: L.horizon(b, annId, characterHorizonId),
    };
    const ask = (question: string, selection?: { bookId: string; start: Point; end: Point }) =>
      new Assembler({ bounded: L }).assemble({
        voice,
        rules: { text: "R", templates: [] },
        boundary: b,
        question,
        recipe: selection ? recipes.passage : recipes.chat,
        ...(selection ? { selection } : {}),
      });
    const a = await ask("Where is the key? Did Bob dig by the river?");
    const text = a.parts.map((p) => (p.kind === "context" ? p.text : "")).join("\n");
    expect(text).toContain("STATE-ann");
    expect(text).toContain("FACT-lamp");
    for (const x of ["DOSSIER-ann", "STATE-bob", "FACT-key", "FACT-river", "dug by the river", "ran cold"])
      expect(text, x).not.toContain(x);
    // The trace says which horizon ran and that it took something away.
    expect(a.trace.horizon!.id).toBe(characterHorizonId);
    expect(a.trace.horizon!.removed).toBeGreaterThan(0);
    // A passage they were not there for is refused by name; one they were there for is shown.
    await expect(ask("What is this?", { bookId: "book-1", start: P(3, 0), end: P(3, 8) })).rejects.toMatchObject({
      code: "selection-outside-horizon",
    } satisfies Partial<ContextError>);
    const ok = await ask("What is this?", { bookId: "book-1", start: P(2, 0), end: P(2, 8) });
    expect(ok.parts.at(-1)!.text).toContain("Ann saw");
  });
});

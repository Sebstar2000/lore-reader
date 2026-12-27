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
  recorded: x.recorded ?? !!x.knownBy?.length,
});
const scene = (from: number, to: number, povId = ""): HorizonFact => fact("scene", from, { payload: { povId } }, to);
const appears = (id: string, at: number, how = "acts"): HorizonFact =>
  fact("appearance", at, { entities: [id], payload: { characterId: id, how } });
const says = (id: string, at: number): HorizonFact =>
  fact("quotation", at, { entities: [id], payload: { text: `line ${at}`, attribution: "explicit" } });
const event = (kind: string, at: number, who: string[], x: Partial<HorizonFact> = {}): HorizonFact =>
  fact("event", at, {
    entities: who,
    payload: { kind, participantIds: who },
    knownBy: who.map((entityId) => ({ entityId, mode: "witnessed" })),
    ...x,
  });
const run = (facts: HorizonFact[], reading: { start: Point; end: Point } | null = null, entityId = "ann") =>
  characterHorizon({ entityId, facts, reading });
const seqs = (r: { present: readonly { start: Point; end: Point }[] }): number[] => {
  const s = new Set<number>();
  for (const x of r.present) for (let i = x.start.seq; i <= x.end.seq; i++) s.add(i);
  return [...s].sort((a, b) => a - b);
};

describe("what a character knows (FIC-4)", { tags: ["unit"] }, () => {
  it("was there from where they act to the last sign of them in the scene, or for all of one told from their view", () => {
    // An entrance alone shows no more than its own block: nothing says how long they stay.
    expect(seqs(run([scene(0, 6), appears("ann", 2)]))).toEqual([2]);
    expect(seqs(run([scene(0, 6), appears("ann", 2), says("ann", 4), says("bob", 6)]))).toEqual([2, 3, 4]);
    expect(seqs(run([scene(0, 6), appears("ann", 2), event("action", 5, ["ann", "bob"])]))).toEqual([2, 3, 4, 5]);
    // Taking part in it has to be shown, and a sign in another scene does not join the two.
    expect(seqs(run([scene(0, 6), appears("ann", 2), event("action", 5, ["ann"], { knownBy: [] })]))).toEqual([2]);
    expect(seqs(run([scene(0, 3), scene(4, 8), appears("ann", 2), says("ann", 6)]))).toEqual([2]);
    expect(seqs(run([scene(0, 4, "ann")]))).toEqual([0, 1, 2, 3, 4]);
    // An event told in two places shows them at each, and what lies between only where they were in it already.
    const twice = event("action", 1, ["ann"]);
    const cited = { ...twice, citations: [...twice.citations, { start: P(5, 0), end: P(5) }] };
    expect(seqs(run([scene(0, 3), scene(4, 8), appears("ann", 0), cited]))).toEqual([0, 1]);
    // A block two scenes share opens the later one.
    expect(seqs(run([scene(0, 4), scene(4, 6), appears("ann", 4), says("ann", 5)]))).toEqual([4, 5]);
  });

  it("is not there after leaving, until the text shows them back", () => {
    const base = [scene(0, 9), appears("ann", 1), says("ann", 2), event("departure", 3, ["ann"])];
    expect(seqs(run([...base]))).toEqual([1, 2, 3]);
    // Words of theirs repeated once they have gone do not bring them back; an arrival does.
    expect(seqs(run([...base, says("ann", 6)]))).toEqual([1, 2, 3]);
    expect(seqs(run([...base, event("arrival", 6, ["ann"]), says("ann", 8)]))).toEqual([1, 2, 3, 6, 7, 8]);
    // A return with no leaving told: what came just before it is not theirs.
    expect(seqs(run([scene(0, 9), appears("ann", 1), event("arrival", 5, ["ann"]), says("ann", 6)]))).toEqual([
      1, 5, 6,
    ]);
    // Somebody else going leaves them where they were.
    const other = event("departure", 3, ["bob"]);
    expect(seqs(run([scene(0, 9), appears("ann", 1), other, says("ann", 5)]))).toEqual([1, 2, 3, 4, 5]);
  });

  it("is given nothing for being seen, or for a letter on the page", () => {
    // A letter and its reader's private thoughts share a block; the writer is not given either.
    for (const how of ["writes", "perceived"]) {
      const thought = fact("description", 2);
      const got = run([scene(0, 4), appears("ann", 2, how), says("ann", 3), thought]);
      expect(seqs(got), how).toEqual([]);
      expect(got.facts, how).not.toContain(thought.id);
      // A `witnessed` entry drawn from such an appearance, as older extractions have, is not knowledge.
      const seen = event("action", 2, ["ann", "bob"]);
      expect(run([scene(0, 4), appears("ann", 2, how), seen]).facts, how).not.toContain(seen.id);
      const told = event("action", 2, ["ann"], { knownBy: [{ entityId: "ann", mode: "told" }] });
      expect(run([scene(0, 4), appears("ann", 2, how), told]).facts, how).toContain(told.id);
    }
  });

  it("is where a block shows them while no finished scene is recorded, with nothing filled in between", () => {
    const reading = { start: P(5, 0), end: P(12) };
    expect(seqs(run([scene(0, 4), appears("ann", 7)], reading))).toEqual([7]);
    expect(seqs(run([scene(0, 4), appears("ann", 7), says("ann", 9)], reading))).toEqual([7, 9]);
    const left = event("departure", 8, ["ann"]);
    expect(seqs(run([scene(0, 4), appears("ann", 7), left, says("ann", 10)], reading))).toEqual([7, 8]);
    expect(seqs(run([appears("ann", 2), says("ann", 3)], reading))).toEqual([2]);
    expect(seqs(run([appears("ann", 6), scene(7, 8), says("ann", 9)], reading))).toEqual([6]);
    expect(seqs(run([appears("ann", 7), says("ann", 8)], null))).toEqual([7]);
  });

  it("does not know a fact recorded as known to someone, though none of them is known to by now", () => {
    const base = [scene(0, 4), appears("ann", 0), says("ann", 4)];
    const open = fact("event", 2);
    const later = fact("event", 2, { recorded: true });
    expect(run([...base, open]).facts).toContain(open.id);
    const got = run([...base, open, later]);
    expect(got.facts).not.toContain(later.id);
    // What tells it is kept from them too, with anything else resting on the same words.
    expect(got.withheld).toEqual(later.citations);
    expect(got.facts).not.toContain(open.id);
    // Their own words there are still theirs.
    const mine = says("ann", 2);
    expect(run([...base, later, mine]).facts).toContain(mine.id);
  });

  it("knows what they are recorded as knowing, common knowledge, and otherwise what they were there for", () => {
    const base = [scene(0, 4), appears("ann", 2), says("ann", 4), scene(5, 8), appears("bob", 5)];
    const told = fact("event", 6, { knownBy: [{ entityId: "ann", mode: "told" }] });
    const secret = fact("event", 4, { knownBy: [{ entityId: "bob" }] });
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
    const others = [scene(0, 4), appears("bob", 1), says("bob", 4)];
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
    // Only seen there, or only writing: the text shows it to the reader, not to them.
    for (const how of ["perceived", "writes"])
      expect(run([...others, seen, link, appears("ann", 9, how)]).self, how).toEqual(new Set(["ann"]));
  });

  it("does not witness what happens once they have gone, or before they act, whatever older entries say", () => {
    const base = [scene(0, 9), appears("ann", 1), event("departure", 3, ["ann"])];
    const plot = event("conversation", 6, ["bob", "ann"]);
    expect(run([...base, plot]).facts).not.toContain(plot.id);
    expect(run([...base, plot, event("arrival", 5, ["ann"])]).facts).toContain(plot.id);
    const early = event("action", 4, ["ann"]);
    expect(run([scene(0, 9), appears("ann", 1, "perceived"), early, appears("ann", 8)]).facts).not.toContain(early.id);
  });

  it("joins the two only where the character takes part in what shows it", () => {
    const link = fact("identity-reveal", 5, { entities: ["ann", "bob"], payload: { aId: "ann", bId: "bob" } });
    const around = [scene(0, 9), appears("ann", 1), says("ann", 9), link];
    // In the scene, but the block that shows it shows nothing of them.
    expect(run(around).self).toEqual(new Set(["ann"]));
    expect(run([...around, says("ann", 5)]).self).toEqual(new Set(["ann", "bob"]));
    // Carol is told it there: what is kept from Ann does not join her to anyone.
    const aside = event("conversation", 5, ["carol"]);
    expect(run([...around, says("ann", 5), aside]).self).toEqual(new Set(["ann"]));
  });

  it("joins the two only for a character who knows it, where the text records who does", () => {
    const link = fact("identity-reveal", 9, { entities: ["ann", "bob"], payload: { aId: "ann", bId: "bob" } });
    const shown = (entityId: string, mode = "inferred"): HorizonFact =>
      event("reveal", 9, ["ann", "bob"], { knownBy: [{ entityId, mode }] });
    // Carol works it out in front of Ann: nothing says Ann does.
    expect(run([link, appears("ann", 9), shown("carol")]).self).toEqual(new Set(["ann"]));
    expect(run([link, appears("ann", 9), shown("ann")]).self).toEqual(new Set(["ann", "bob"]));
    // Told elsewhere, without being there.
    expect(run([link, shown("ann", "told")]).self).toEqual(new Set(["ann", "bob"]));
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
    // Ann speaks at the end of the scene: she is in it all through, the hiding of the key included.
    stored("a2", "quotation", 2, { entities: ["ann"], payload: { text: "Ann saw", attribution: "explicit" } }),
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
      citations: [{ start: P(0, 0), end: P(0, 8) }],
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
    // Ann was in the room when Bob hid the key, but the text records only Bob as knowing it (FIC-4).
    expect(text).not.toContain("hid the key");
    // A passage they were not there for is refused by name; one they were there for is shown.
    await expect(ask("What is this?", { bookId: "book-1", start: P(3, 0), end: P(3, 8) })).rejects.toMatchObject({
      code: "selection-outside-horizon",
    } satisfies Partial<ContextError>);
    const ok = await ask("What is this?", { bookId: "book-1", start: P(2, 0), end: P(2, 8) });
    expect(ok.parts.at(-1)!.text).toContain("Ann saw");
  });

  /** Everything a model would be given for a question to Ann, whatever kind of part it is in. */
  const given = async (
    L: BoundedData,
    p: Point,
    question = "Where is the key? What did Bob do by the fire?",
    selection?: { bookId: string; start: Point; end: Point },
  ): Promise<string> => {
    const b = at(p);
    const a = await new Assembler({ bounded: L }).assemble({
      voice: {
        id: annId,
        identity: "character",
        stance: "conversation",
        persona: {
          snapshots: [{ kind: "narrative.character-state", subjectId: "ann" }],
          facts: [{ entityIds: ["ann"] }, { types: ["narrative.event"] }],
        },
        horizon: L.horizon(b, annId, characterHorizonId),
      },
      rules: { text: "R", templates: [] },
      boundary: b,
      question,
      recipe: selection ? recipes.passage : recipes.chat,
      ...(selection ? { selection } : {}),
    });
    return JSON.stringify([a.parts, a.excerpts, [...a.citationMap.values()]]);
  };
  const layerOf = (change: (f: FactItem) => FactItem, snapshots = source.snapshots): BoundedData =>
    new BoundedData({
      view: () => view,
      knowledge: { ...source, facts: (b, v) => source.facts(b, v).map(change), snapshots },
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
      horizons: (id) => registry.horizon(id),
    });

  it("gives someone in the room no part of what the text says another did unseen (FIC-I1)", async () => {
    const L = layer();
    const key = { bookId: "book-1", start: P(1, 0), end: P(1, 36) };
    for (const p of [view.blockEnd(1), view.blockEnd(2), view.blockEnd(5)]) {
      const all = await given(L, p);
      expect(all).toContain("red lamp");
      expect(all).not.toMatch(/hid the key|sat by the fire|FACT-key/);
      expect(L.horizon(at(p), annId, characterHorizonId).recent!("book-1", 10)).not.toContain(1);
      // Neither the passage itself nor a longer one around it.
      for (const s of [key, { ...key, start: P(0, 0), end: P(2, 3) }].filter((x) => x.end.seq <= p.seq))
        await expect(given(L, p, "What is this?", s)).rejects.toMatchObject({ code: "selection-outside-horizon" });
    }
    // Next to a selection that is theirs, the withheld passage is not brought in as its surroundings.
    const beside = await given(L, view.blockEnd(2), "What is this?", { ...key, start: P(2, 0), end: P(2, 8) });
    expect(beside).toContain("Ann saw");
    expect(beside).not.toContain("hid the key");
  });

  it("gives a fact, its passage and its selection only from where they learn it, and takes them back (B5)", async () => {
    // Ann finds out where the key went at the start of block 5.
    const L = layerOf((f) =>
      f.id === "key" ? { ...f, knownBy: [...f.knownBy!, { entityId: "ann", learnedAt: P(5, 3) }] } : f,
    );
    // A fact whose only entry is still to come: nobody is known to know it yet, which is not "nothing recorded".
    const only = layerOf((f) => (f.id === "key" ? { ...f, knownBy: [{ entityId: "ann", learnedAt: P(5, 3) }] } : f));
    const key = { bookId: "book-1", start: P(1, 0), end: P(1, 36) };
    for (const x of [L, only])
      for (const [p, knows] of [
        [view.blockEnd(4), false],
        [view.blockEnd(5), true],
        [view.blockEnd(4), false],
        [view.blockEnd(2), false],
      ] as const) {
        const all = await given(x, p);
        expect(all.includes("FACT-key"), `${p.seq}`).toBe(knows);
        expect(all.includes("hid the key"), `${p.seq}`).toBe(knows);
        const asked = given(x, p, "What is this?", key);
        if (knows) expect(await asked).toContain("hid the key");
        else await expect(asked).rejects.toMatchObject({ code: "selection-outside-horizon" });
      }
  });

  it("tells a rule that somebody comes to know a fact, and nothing of who, when or how many", () => {
    let seen: unknown[] = [];
    const spy: HorizonRule = (i) => {
      seen = i.facts.filter((f) => f.id === "river" || f.id === "cold" || f.id === "lamp");
      return { facts: new Set(), present: [], self: new Set(), snapshots: new Set() };
    };
    layer(spy).horizon(at(view.blockEnd(4)), annId, "x");
    expect(seen).toMatchObject([
      { id: "lamp", recorded: false, knownBy: [] },
      { id: "river", recorded: true, knownBy: [{ entityId: "bob" }] },
      { id: "cold", recorded: true, knownBy: [], common: false },
    ]);
    for (const f of seen as object[]) expect(Object.keys(f)).not.toContain("commonAt");
    expect(JSON.stringify((seen as object[])[1])).not.toContain("ann");
  });

  it("speaks from a state only while everything it was written from is the character's to know", async () => {
    const state = (id: string, asOf: number, cites: number[]) => ({
      id,
      kind: "narrative.character-state",
      subjectId: "ann",
      asOf: view.blockEnd(asOf),
      scopeKind: "book" as const,
      text: `STATE-${id}`,
      citations: cites.map((seq) => ({ start: P(seq, 0), end: P(seq, 8) })),
    });
    const same = (f: FactItem): FactItem => f;
    const L = (...s: ReturnType<typeof state>[]): BoundedData => layerOf(same, () => s);
    expect(await given(L(state("one", 2, [0, 2])), view.blockEnd(2))).toContain("STATE-one");
    // Bob's secret, a scene without her, and a state that does not say what it rests on.
    for (const cites of [[0, 1], [0, 3], []])
      expect(await given(L(state("one", 3, cites)), view.blockEnd(3)), `${cites}`).not.toContain("STATE");
    // The next one is written from the last, so it can carry on what that one took in.
    const chain = L(state("one", 2, [0, 1]), state("two", 5, [2]));
    expect(await given(chain, view.blockEnd(5))).not.toContain("STATE");
  });

  it("asked whether they are someone, answers first from what is known of the two of them (CONV-4)", async () => {
    const later = Array.from({ length: 30 }, (_, i) =>
      stored(`bob-${i}`, "event", 4, { entities: ["bob"], common: true }),
    );
    const L = new BoundedData({
      view: () => view,
      knowledge: {
        ...source,
        facts: () => [...later, stored("same", "description", 0, { entities: ["ann", "bob"], common: true })],
      },
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
      horizons: () => (i) => ({
        facts: new Set(i.facts.map((f) => f.id)),
        present: [],
        self: new Set(["ann"]),
        snapshots: new Set(),
      }),
    });
    const b = at(view.blockEnd(5));
    const facts = async (horizon: boolean): Promise<string[]> => {
      const a = await new Assembler({ bounded: L }).assemble({
        voice: {
          id: annId,
          identity: "character",
          stance: "conversation",
          persona: { snapshots: [], facts: [{ entityIds: ["ann"], types: ["narrative.none"] }] },
          ...(horizon ? { horizon: L.horizon(b, annId, "x") } : {}),
        },
        rules: { text: "R", templates: [] },
        boundary: b,
        question: "Are you Bob?",
        recipe: recipes.chat,
      });
      return a.citationMap.flatMap((x) => x.ids);
    };
    // The one fact about both is the earliest of many about Bob, past what one answer takes in.
    expect(await facts(true)).toContain("fact:same");
    expect(await facts(false)).not.toContain("fact:same");
  });
});

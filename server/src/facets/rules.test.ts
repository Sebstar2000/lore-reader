// SPDX-License-Identifier: AGPL-3.0-only
// The narrative facet's declarations and pure rules (M16): the module registers, entity references in
// payloads resolve to ids and are checked like the fact's entities (FIC-D3), knownBy entries carry a
// declared mode, witnessed entries are derived from scenes and appearances (N5), and reveal pairs come
// from facts the text reveals late (FIC-6). No database, no model.
import { describe, expect, it } from "vitest";
import { sortRevealWords } from "../ingestion/knowledge.ts";
import { FacetRegistry, type SectionFact } from "../ingestion/registry.ts";
import { Lint, outputSchema, validatePass, type PassBundle } from "../ingestion/steps.ts";
import type { StepBlock } from "../ingestion/text.ts";
import { factReveal, statement, narrative, witnessed } from "./narrative.ts";

const bs: StepBlock[] = [
  "Orla Fenn rowed out to the light.",
  "There Brannoc Hale was waiting, and he told her the lamp was broken.",
].map((text, i) => ({ h: `b${i + 1}`, blockId: `blk${i + 1}`, seq: i, type: "paragraph", text }));

const decl = (type: string) => {
  const d = narrative.factTypes.find((t) => t.type === type)!;
  return {
    type,
    description: d.description,
    schema: d.schema,
    storyTime: d.storyTime === true,
    knownBy: d.knownBy === true,
    ...(d.knownByModes ? { knownByModes: d.knownByModes } : {}),
    ...(d.common ? { common: true } : {}),
    ...(d.entityFields ? { entityFields: d.entityFields } : {}),
  };
};

const bundle: PassBundle = {
  v: 1,
  step: "loc:facts:s1:0",
  kind: "local",
  bookId: "bk",
  facet: "narrative",
  facetVersion: "1",
  promptVersion: "1",
  model: "m",
  role: "extract",
  horizon: { seq: 1, offset: bs[1]!.text.length },
  lang: "en",
  pass: "facts",
  instructions: "",
  blocks: bs,
  registry: [
    {
      h: "e1",
      id: "ent1",
      kind: "narrative.character",
      name: "Orla Fenn",
      aliases: [],
      firstSeen: { seq: 0, offset: 9 },
    },
    {
      h: "e2",
      id: "ent2",
      kind: "narrative.character",
      name: "Brannoc Hale",
      aliases: [],
      firstSeen: { seq: 1, offset: 18 },
    },
  ],
  snapshots: [],
  facts: [],
  factTypes: [decl("narrative.event")],
  snapshotKinds: [],
  maxOutputTokens: 1000,
};

const event = (o: Record<string, unknown> = {}) => ({
  payload: {
    summary: "Orla Fenn rowed out.",
    kind: "action",
    participantIds: ["e1"],
    placeIds: [],
    objectIds: [],
    revealedId: "",
    revealWords: [],
  },
  entities: [],
  citations: [{ h: "b1", quote: "Orla Fenn rowed out" }],
  storyTime: "",
  knownBy: [],
  common: false,
  ...o,
});

const run = (items: unknown[]) =>
  validatePass(
    bundle,
    { facts: { "narrative.event": items } },
    { lint: new Lint([]), final: true, composite: new Set(), verify: new Set(), rejectShare: 1 },
  );

describe("the narrative module (M16)", { tags: ["unit"] }, () => {
  it("registers, with entity fields named so they are never served as text", () => {
    const r = new FacetRegistry();
    r.register(narrative);
    expect(r.voiceKinds()).toEqual(new Set(["narrative.character"]));
    const rest = { ...narrative };
    delete rest.presence;
    delete rest.sameAsFact;
    expect(() =>
      new FacetRegistry().register({
        ...rest,
        factTypes: [{ ...narrative.factTypes[0]!, entityFields: ["place"] }],
        passes: [],
      }),
    ).toThrow(/must end in Id/);
  });

  it("asks for a declared knownBy mode and every property (strict structured output)", () => {
    const s = outputSchema(bundle) as unknown as {
      properties: {
        facts: {
          properties: Record<
            string,
            {
              items: {
                required: string[];
                properties: Record<string, { items?: { properties: Record<string, { enum?: string[] }> } }>;
              };
            }
          >;
        };
      };
    };
    const item = s.properties.facts.properties["narrative.event"]!.items;
    expect(item.required).toEqual(["payload", "entities", "citations", "storyTime", "knownBy", "common"]);
    expect(item.properties["knownBy"]!.items!.properties["mode"]!.enum).toEqual(narrative.factTypes[2]!.knownByModes);
  });

  it("resolves entity references in the payload to ids and adds them to the fact's entities (FIC-D3)", () => {
    const r = run([event()]);
    expect(r.rejected).toEqual([]);
    expect(r.stored.facts[0]!.payload).toMatchObject({ participantIds: ["ent1"] });
    expect(r.stored.facts[0]!.entities).toEqual(["ent1"]);
  });

  it("rejects an unknown reference, or one first seen after the fact", () => {
    expect(run([event({ payload: { ...event().payload, participantIds: ["e9"] } })]).rejected[0]!.detail).toMatch(
      /unknown entity e9/,
    );
    // Brannoc Hale is first seen in b2; a fact learned in b1 cannot name him, even by reference.
    expect(run([event({ payload: { ...event().payload, participantIds: ["e2"] } })]).rejected[0]!.detail).toMatch(
      /first seen after/,
    );
  });

  it("keeps knownBy modes and citations, and refuses an undeclared mode", () => {
    const told = run([
      event({
        citations: [{ h: "b2", quote: "the lamp was broken" }],
        payload: { ...event().payload, summary: "The lamp was broken.", participantIds: ["e2"] },
        knownBy: [{ entity: "e1", h: "b2", quote: "he told her", mode: "told" }],
        common: true,
      }),
    ]);
    expect(told.rejected).toEqual([]);
    expect(told.stored.facts[0]!.knownBy).toEqual([
      expect.objectContaining({ entityId: "ent1", mode: "told", citation: expect.anything() }),
    ]);
    expect(told.stored.facts[0]!.common).toBe(true);
    const bad = run([event({ knownBy: [{ entity: "e1", h: "b1", quote: "Orla Fenn rowed", mode: "guessed" }] })]);
    expect(bad.rejected[0]!.rule).toBe("schema");
  });

  it("derives witnessed entries for participants on the page in the event's scene (N5)", () => {
    const loc = (b: number, o: number) => ({ blockId: `blk${b}`, offset: o });
    const cite = (b: number, s: number, e: number) => ({
      range: { start: loc(b, s), end: loc(b, e) },
      start: { seq: b, offset: s },
      end: { seq: b, offset: e },
    });
    const f = (
      id: string,
      type: string,
      payload: Record<string, unknown>,
      c: ReturnType<typeof cite>[],
    ): SectionFact => ({
      id,
      type,
      payload,
      entities: [],
      learned: c.at(-1)!.range.end,
      learnedPoint: c.at(-1)!.end,
      citations: c,
      knownBy: [],
    });
    const facts = [
      f("s", "narrative.scene", {}, [cite(0, 0, 5), cite(5, 0, 5)]),
      f("a1", "narrative.appearance", { characterId: "x", how: "speaks" }, [cite(1, 0, 4)]),
      f("a2", "narrative.appearance", { characterId: "y", how: "acts" }, [cite(4, 0, 4)]),
      f("a3", "narrative.appearance", { characterId: "seen", how: "perceived" }, [cite(1, 0, 4)]),
      f("a4", "narrative.appearance", { characterId: "writer", how: "writes" }, [cite(1, 0, 4)]),
      f("ev", "narrative.event", { participantIds: ["x", "y", "z", "seen", "writer"] }, [cite(2, 0, 9)]),
      f("out", "narrative.event", { participantIds: ["x"] }, [cite(9, 0, 9)]),
    ];
    const w = witnessed(facts);
    // x was on the page before the event; y arrives after it; z never appears; no scene covers "out". Being
    // seen or writing a letter does not show someone taking in what happens around it.
    expect(w.get("ev")!.map((k) => [k.entityId, k.mode])).toEqual([["x", "witnessed"]]);
    expect(w.get("ev")![0]!.learnedAt).toEqual(loc(2, 9));
    expect(w.has("out")).toBe(false);
    // Gone before it: named in it, not there for it, until the text shows them back.
    const move = (id: string, kind: string, b: number) =>
      f(id, "narrative.event", { kind, participantIds: ["x"] }, [cite(b, 0, 9)]);
    const later = f("later", "narrative.event", { participantIds: ["x"] }, [cite(4, 0, 9)]);
    const left = [...facts, move("go", "departure", 2), later];
    expect(witnessed(left).has("later")).toBe(false);
    expect(witnessed([...left, move("back", "arrival", 3)]).has("later")).toBe(true);
  });

  it("makes reveal pairs only from facts that name what the text reveals (FIC-6)", () => {
    expect(
      factReveal({
        type: "narrative.relationship-state",
        payload: { fromId: "a", toId: "b", revealWords: ["father"] },
        entities: [],
      }),
    ).toEqual({ a: "a", b: "b", roleWords: ["father"] });
    expect(
      factReveal({
        type: "narrative.description",
        payload: { entityId: "a", revealWords: ["smuggler"] },
        entities: [],
      }),
    ).toEqual({ a: "a", b: { role: "smuggler" }, roleWords: ["smuggler"] });
    expect(
      factReveal({
        type: "narrative.relationship-state",
        payload: { fromId: "a", toId: "b", revealWords: [] },
        entities: [],
      }),
    ).toBeNull();
    // A culprit: the event names who it reveals, with the deed's words.
    expect(
      factReveal({
        type: "narrative.event",
        payload: { kind: "reveal", revealedId: "a", revealWords: ["murderer"] },
        entities: [],
      }),
    ).toEqual({ a: "a", b: { role: "murderer" }, roleWords: ["murderer"] });
    expect(
      factReveal({ type: "narrative.event", payload: { revealedId: "", revealWords: ["murderer"] }, entities: [] }),
    ).toBeNull();
  });

  it("keeps only words that are not names the reader has among a reveal's words (BND-29a)", () => {
    const p = (seq: number) => ({ seq, offset: 0 });
    const entity = (id: string, name: string, seq: number) => ({
      id,
      name,
      kind: "k",
      firstSeen: p(seq),
      citations: [],
    });
    const all = {
      entities: [entity("a", "Mr. Wren", 1), entity("b", "Dr. Osk", 2), entity("c", "Lord Vane", 3)],
      aliases: [{ entityId: "a", text: "Tobin Wren", learnedAt: p(4), citations: [] }],
    };
    const sort = (words: string[], at = 9) => sortRevealWords(words, ["a"], all, p(at));
    expect(sort(["Wren", "the Wrens", "Wrens", "Tobin"])).toEqual({ words: ["the Wrens"], others: [] });
    expect(sort(["Osk", "thief"])).toEqual({ words: ["thief"], others: ["b"] });
    expect(sort(["Osk's", "Wren’s"])).toEqual({ words: [], others: ["b"] });
    // A title is a role, a member's own too; a phrase that says more than a name stays; so does a name first given here.
    expect(sort(["Lord", "murderer of Osk"])).toEqual({ words: ["Lord", "murderer of Osk"], others: [] });
    expect(sort(["Mr", "Father"])).toEqual({ words: ["Mr", "Father"], others: [] });
    // First given in the block that reveals, before the fact's own point: a reader before it lacks the name.
    const first = { ...entity("d", "Marl", 9), firstSeen: { seq: 9, offset: 20 } };
    const seen = { ...all, entities: [...all.entities, first, entity("e", "the Murderer", 1)] };
    expect(sortRevealWords(["Marl"], ["a"], seen, { seq: 9, offset: 80 })).toEqual({ words: ["Marl"], others: [] });
    // Someone the text calls by the role: it stays a role.
    expect(sortRevealWords(["Murderer"], ["a"], seen, p(9))).toEqual({ words: ["Murderer"], others: [] });
  });

  it("states facts with typed roles, never losing who is which side (FIC-D3)", () => {
    expect(
      statement({
        type: "narrative.relationship-state",
        payload: { fromId: "a", toId: "b", kind: "employer", state: "uneasy", revealWords: [] },
      }),
    ).toBe("{{a}} (from) and {{b}} (to): employer; uneasy.");
    expect(
      statement({
        type: "narrative.event",
        payload: { summary: "The lamp broke.", participantIds: ["a", "b"], placeIds: ["p"], objectIds: [] },
      }),
    ).toBe("The lamp broke. Taking part: {{a}}, {{b}}. Where: {{p}}.");
    expect(statement({ type: "narrative.scene", payload: { placeIds: ["p"], povId: "" } })).toBe("Scene at {{p}}.");
    expect(statement({ type: "narrative.quotation", payload: {} })).toBeNull();
  });
});

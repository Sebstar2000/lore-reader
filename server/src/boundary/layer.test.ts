// SPDX-License-Identifier: AGPL-3.0-only
// The bounded data layer (BND-11 to BND-19, B3, B4, BND-I3) over an in-memory book and knowledge source.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type BookInput, type Boundary, type BoundaryMode } from "./core.ts";
import type { EntityItem, FactItem, KnowledgeSource, SnapshotItem } from "./knowledge.ts";
import { BoundedData, type RevealPair } from "./layer.ts";
import { buildTermIndex } from "./terms.ts";
import { tinyView } from "./testing.ts";

const P = (seq: number, offset = 0): Point => ({ seq, offset });
const view = tinyView([
  { title: "Preface", counts: false, paras: ["Written later: Morvane is the ferryman."] },
  {
    title: "One",
    paras: ["The town woke slowly under rain.", "Kelmora came down from the hills.", "She asked about the ferry."],
  },
  { title: "Two", paras: ["Then Morvane rowed across at dusk.", "Nobody saw the ferryman's face."] },
  { title: "Songs", paras: ["Song of the river.", "Song of the hills."], units: ["s1", "s2"] },
]);

const ent = (id: string, name: string, firstSeen: Point, extra: Partial<EntityItem> = {}): EntityItem => ({
  id,
  kind: "narrative.character",
  name,
  firstSeen,
  citations: [{ start: { seq: firstSeen.seq, offset: 0 }, end: firstSeen }],
  ...extra,
});
const fact = (id: string, learnedAt: Point, extra: Partial<FactItem> = {}): FactItem => ({
  id,
  facet: "narrative",
  type: "narrative.event",
  entities: ["k"],
  learnedAt,
  citations: [{ start: { seq: learnedAt.seq, offset: 0 }, end: learnedAt }],
  scope: "bounded",
  provenance: "text",
  payload: {},
  ...extra,
});
const snap = (id: string, asOf: Point, extra: Partial<SnapshotItem> = {}): SnapshotItem => ({
  id,
  kind: "dossier",
  subjectId: "k",
  asOf,
  scopeKind: "book",
  text: id,
  citations: [],
  ...extra,
});

const knowledge: KnowledgeSource = {
  entities: () => [
    ent("k", "Kelmora", P(2, 7), { firstPresent: P(2, 7) }),
    ent("m", "Morvane", P(4, 12), { firstPresent: P(4, 25) }),
    // Mentioned early, present only in the second song: never a voice before that song is reached.
    ent("r", "River", P(6, 8), { unitFirstSeen: { s1: P(6, 8) }, unitFirstPresent: { s2: P(7, 8) } }),
    // Only ever mentioned.
    ent("h", "Hills", P(1, 4)),
  ],
  aliases: () => [{ entityId: "m", text: "the ferryman", learnedAt: P(5, 30), citations: [] }],
  facts: () => [
    fact("f1", P(2, 30)),
    fact("f2", P(4, 28)),
    fact("hind", P(2, 30), { scope: "hindsight" }),
    fact("link", P(4, 28), {
      allCitationsRequired: true,
      citations: [
        { start: P(2, 0), end: P(2, 30) },
        { start: P(5, 0), end: P(5, 30) },
      ],
    }),
    fact("trim", P(2, 30), {
      citations: [
        { start: P(2, 0), end: P(2, 30) },
        { start: P(5, 0), end: P(5, 30) },
      ],
    }),
    fact("outside", P(1, 10), { provenance: "outside" }),
  ],
  snapshots: () => [
    snap("s-early", P(2, 33)),
    snap("s-late", P(5, 30)),
    snap("s-unit", P(6, 5), { scopeKind: "unit", unitId: "s1" }),
    // A book summary as of the end of the first song.
    snap("s-book-in-song", P(6, 18), { subjectId: "z" }),
    snap("s-cited-late", P(2, 33), { subjectId: "m", citations: [{ start: P(5, 0), end: P(5, 30) }] }),
  ],
};
const reveals: RevealPair[] = [
  {
    id: "pair-1",
    facet: "narrative",
    a: { entityId: "m" },
    b: { role: "ferryman" },
    links: ["is"],
    roleWords: ["ferryman"],
    established: P(5, 30),
  },
];
const terms = buildTermIndex(view, [
  { term: "Morvane", kind: "name", source: "m", entityId: "m" },
  { term: "the ferryman", kind: "alias", source: "m", entityId: "m" },
]);

function layer(
  passages?: ConstructorParameters<typeof BoundedData>[0]["passages"],
  exempt: string[] = [],
): BoundedData {
  return new BoundedData({
    view: () => view,
    knowledge,
    terms: () => terms,
    exemptions: () => new Set(exempt),
    reveals: () => reveals,
    ...(passages ? { passages } : {}),
  });
}

function at(frontier: Point | null, mode: BoundaryMode = "follow", over: Partial<BookInput> = {}): Boundary {
  return computeBoundary({
    userId: "u",
    mode,
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy: "progressive",
        frontier,
        position: null,
        storedRange: null,
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
        ...over,
      },
    ],
  });
}

describe("bounded knowledge (BND-12 to BND-16)", { tags: ["unit", "deterministic"] }, () => {
  const d = layer();
  it("serves entities, aliases and facts stamped at or before the point only", () => {
    const b = at(P(3, 5));
    expect(d.entities(b).map((x) => x.item.id)).toEqual(["k", "h"]);
    expect(d.aliases(b, ["m"])).toEqual([]);
    expect(
      d
        .facts(b)
        .map((x) => x.item.id)
        .sort(),
    ).toEqual(["f1", "outside", "trim"]);
    const later = at(P(5, 40));
    expect(d.entities(later).map((x) => x.item.id)).toEqual(["k", "m", "h"]);
    expect(d.aliases(later, ["m"]).map((x) => x.item.text)).toEqual(["the ferryman"]);
  });
  it("filters citations, drops an all-required item with any citation out of bounds, and flags provenance", () => {
    const f = d.facts(at(P(4, 30)));
    expect(f.find((x) => x.item.id === "link")).toBeUndefined();
    expect(f.find((x) => x.item.id === "trim")!.citations).toEqual([{ start: P(2, 0), end: P(2, 30) }]);
    expect(f.find((x) => x.item.id === "outside")!.flags.outside).toBe(true);
    expect(d.facts(at(P(5, 30))).find((x) => x.item.id === "link")!.citations).toHaveLength(2);
  });
  it("serves hindsight only under a whole boundary (B4, BND-4)", () => {
    expect(d.facts(at(view.end())).some((x) => x.item.id === "hind")).toBe(false);
    const w = d.facts(at(null, "whole")).find((x) => x.item.id === "hind")!;
    expect(w.flags.hindsight).toBe(true);
  });
  it("serves the latest snapshot at or before the point, unit snapshots only for reached units", () => {
    expect(d.snapshot(at(P(3, 0)), "dossier", "k").map((x) => x.item.id)).toEqual(["s-early"]);
    expect(d.snapshot(at(P(1, 0)), "dossier", "k")).toEqual([]);
    // The trail is every one on the way, in reading order, under the same rules: none from further on, none
    // whose citations all are.
    expect(d.snapshot(at(P(3, 0)), "dossier", "k", true).map((x) => x.item.id)).toEqual(["s-early"]);
    expect(d.snapshot(at(view.end()), "dossier", "k", true).map((x) => x.item.id)).toEqual(["s-early", "s-late"]);
    expect(d.snapshot(at(P(3, 0)), "dossier", "m", true)).toEqual([]);
    const units = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view,
          policy: "per-unit",
          frontier: P(3, 0),
          position: null,
          storedRange: null,
          hint: null,
          reachedUnits: ["s1"],
          toleranceChars: 0,
        },
      ],
    });
    expect(units.books[0]!.unitIds).toEqual(["s1"]);
    // Book-scoped by the point, plus the reached unit's own snapshot.
    expect(d.snapshot(units, "dossier", "k").map((x) => x.item.id)).toEqual(["s-early", "s-unit"]);
  });
  it("drops a snapshot whose citations all fall outside the boundary, text included (BND-13)", () => {
    expect(d.snapshot(at(P(3, 0)), "dossier", "m")).toEqual([]);
    expect(d.snapshot(at(null, "whole"), "dossier", "m").map((x) => x.item.id)).toEqual(["s-cited-late"]);
  });
  it("flags items past the reader point as forward on an open book (BND-5)", () => {
    const b = at(P(3, 0), "follow", { policy: "open" });
    const m = d.entities(b).find((x) => x.item.id === "m")!;
    expect(m.flags.forward).toBe(true);
    expect(d.entities(b).find((x) => x.item.id === "k")!.flags.forward).toBe(false);
  });
  it("lists the book voice always and entity voices once present in bounds (B9, BND-18)", () => {
    expect(d.voices(at(P(4, 20))).map((v) => v.id)).toEqual(["book:book-1", "entity:book-1:k"]);
    expect(d.voices(at(P(4, 30))).map((v) => v.name)).toEqual(["The book", "Kelmora", "Morvane"]);
  });
  it("never offers a character only mentioned, or present only in a unit not reached (B9, BND-18)", () => {
    expect(d.entities(at(P(4, 30))).map((x) => x.item.id)).toContain("h");
    expect(d.voices(at(view.end())).map((v) => v.entityId)).not.toContain("h");
    const units = (reached: string[]): Boundary => at(P(3, 0), "follow", { policy: "per-unit", reachedUnits: reached });
    expect(d.entities(units(["s1"])).map((x) => x.item.id)).toContain("r");
    expect(d.voices(units(["s1"])).map((v) => v.entityId)).not.toContain("r");
    expect(d.voices(units(["s1", "s2"])).map((v) => v.entityId)).toContain("r");
    // Open policy: a character is available once it exists.
    expect(d.voices(at(P(1, 0), "whole")).map((v) => v.entityId)).toContain("h");
  });
  it("serves views built field by field: no second citation list, no presence maps, no later stamps", () => {
    const b = at(P(4, 30));
    const m = d.entities(b).find((x) => x.item.id === "m")!;
    expect(Object.keys(m.item).sort()).toEqual(["id", "kind", "name"]);
    const trim = d.facts(b).find((x) => x.item.id === "trim")!;
    expect(Object.keys(trim.item).sort()).toEqual(["entities", "facet", "id", "provenance", "scope", "text", "type"]);
    // Nothing in the whole serialised result points past the boundary.
    const points = JSON.stringify([d.entities(b), d.facts(b), d.snapshot(b, "dossier", "k")]).match(/"seq":(\d+)/g);
    expect(points!.every((p) => Number(p.slice(6)) <= 4)).toBe(true);
    const r = d
      .entities(at(view.end(), "follow", { policy: "per-unit", reachedUnits: ["s1"] }))
      .find((x) => x.item.id === "r")!;
    expect(JSON.stringify(r)).not.toContain("unitFirstPresent");
  });
  it("serves a fact's words, never its payload object", () => {
    const words = layer();
    const src = (payload: unknown, text?: string): BoundedData =>
      new BoundedData({
        view: () => view,
        knowledge: { ...knowledge, facts: () => [fact("p", P(2, 30), { payload, ...(text ? { text } : {}) })] },
        terms: () => terms,
        exemptions: () => new Set(),
        reveals: () => [],
      });
    expect(words.facts(at(P(2, 30))).length).toBeGreaterThan(0);
    expect(src({ text: "Kelmora came down." }).facts(at(P(2, 30)))[0]!.item.text).toBe("Kelmora came down.");
    expect(src({ who: "Kelmora", did: "came down", at: 3, id: "secret-id" }).facts(at(P(2, 30)))[0]!.item.text).toBe(
      "Kelmora · came down",
    );
    expect(src({ who: "x" }, "Rendered by the facet.").facts(at(P(2, 30)))[0]!.item.text).toBe(
      "Rendered by the facet.",
    );
    expect(JSON.stringify(src({ at: 3 }).facts(at(P(2, 30))))).not.toContain('"at"');
  });
  it("finds a range in bounds only when both ends are real places, in order, under every policy (G1)", () => {
    const whole = at(null, "whole");
    const pt = at(P(4, 30));
    for (const b of [whole, pt]) {
      expect(d.containsRange(b, "book-1", { start: P(2, 0), end: P(2, 5) })).toBe(true);
      expect(d.containsRange(b, "book-1", { start: P(2, 0), end: P(5000, 0) })).toBe(false);
      expect(d.containsRange(b, "book-1", { start: P(2, 5), end: P(2, 0) })).toBe(false);
      expect(d.containsRange(b, "book-1", { start: { seq: -1, offset: 0 }, end: P(2, 0) })).toBe(false);
      expect(d.containsRange(b, "book-1", { start: P(2, 0), end: P(2, 9999) })).toBe(false);
    }
    // Mixed: inside, then past the point.
    expect(d.containsRange(pt, "book-1", { start: P(2, 0), end: P(5, 3) })).toBe(false);
  });
  it("refuses anything but a Boundary from the service (BND-10)", () => {
    const b = at(P(3, 0));
    expect(() => d.entities({ ...b })).toThrow(TypeError);
    expect(() => d.text(JSON.parse(JSON.stringify(b)), "book-1")).toThrow(TypeError);
  });
});

describe("bounded text (BND-12, BND-17, BND-17a)", { tags: ["unit", "deterministic"] }, () => {
  const d = layer();
  it("clips the boundary block at its offset and never serves apparatus (B6)", () => {
    const t = d.text(at(P(2, 7)), "book-1");
    expect(t.map((x) => [x.seq, x.text, x.clipped])).toEqual([
      [1, "The town woke slowly under rain.", false],
      [2, "Kelmora", true],
    ]);
    expect(d.text(at(null, "whole"), "book-1").map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it("serves a book summary inside a reached unit only when no unread text outside units lies before it", () => {
    const d = layer();
    const units = (frontier: Point): Boundary => at(frontier, "follow", { policy: "per-unit", reachedUnits: ["s1"] });
    // Jumped into the first song early in the book: chapter two is unread, so the summary is refused.
    expect(d.snapshot(units(P(2, 33)), "dossier", "z")).toEqual([]);
    // Having read every chapter, the same summary is served.
    expect(d.snapshot(units(view.blockEnd(5)), "dossier", "z").map((x) => x.item.id)).toEqual(["s-book-in-song"]);
  });

  it("serves reached units in full under per-unit", () => {
    const b = computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view,
          policy: "per-unit",
          frontier: P(2, 0),
          position: P(7, 2),
          storedRange: null,
          hint: null,
          reachedUnits: [],
          toleranceChars: 0,
        },
      ],
    });
    expect(d.text(b, "book-1").map((x) => x.seq)).toEqual([1, 7]);
  });
  it("searches text inside the boundary only, with no count of later matches", () => {
    expect(d.searchText(at(P(3, 99)), "ferry").map((x) => x.seq)).toEqual([3]);
    expect(d.searchText(at(P(3, 99)), "dusk")).toEqual([]);
    expect(d.searchText(at(null, "whole"), "dusk").map((x) => x.seq)).toEqual([4]);
  });
  it("answers screenQuote in-bounds with a range, beyond with no location, or not-found", () => {
    expect(d.screenQuote(at(P(3, 99)), "Kelmora came down")).toEqual({
      status: "in-bounds",
      bookId: "book-1",
      start: P(2, 0),
      end: P(2, 17),
    });
    expect(d.screenQuote(at(P(3, 99)), "rowed across")).toEqual({ status: "beyond" });
    expect(d.screenQuote(at(P(3, 99)), "never written")).toEqual({ status: "not-found" });
    // A quote across two blocks matches with the join as a space.
    expect(d.screenQuote(at(null, "whole"), "at dusk. Nobody saw")).toMatchObject({ status: "in-bounds" });
  });
  it("never serves a passage that straddles the point, and asks for in-bounds candidates first", async () => {
    const seen: boolean[] = [];
    const d2 = layer(async (_book, _q, k, within) => {
      const all = [
        { passageId: "p1", sectionId: "sec-1", startSeq: 1, endSeq: 2, score: 0.5 },
        { passageId: "p2", sectionId: "sec-1", startSeq: 2, endSeq: 3, score: 0.9 },
        { passageId: "p3", sectionId: "sec-2", startSeq: 4, endSeq: 5, score: 0.8 },
      ];
      for (const h of all) seen.push(within(h));
      return { status: "ok", contentVersion: "cv-1", hits: all.filter(within).slice(0, k) };
    });
    const hits = await d2.searchPassages(at(P(3, 5)), "ferry", 5);
    expect(hits.map((h) => h.passageId)).toEqual(["p1"]);
    expect(seen).toEqual([true, false, false]);
  });
  it("never serves passages from another content version (BND-15)", async () => {
    const d2 = layer(async () => ({
      status: "ok",
      contentVersion: "cv-old",
      hits: [{ passageId: "p1", sectionId: "s", startSeq: 1, endSeq: 1, score: 1 }],
    }));
    expect(await d2.searchPassages(at(view.end()), "x")).toEqual([]);
  });
});

describe("future terms, screening and lint (BND-24 to BND-29a)", { tags: ["unit", "deterministic"] }, () => {
  it("derives the future set from first occurrences and honours admin exemptions", () => {
    const d = layer();
    const names = (b: Boundary) =>
      d
        .futureTerms(b)
        .terms.map((t) => t.term)
        .sort();
    expect(names(at(P(3, 99)))).toEqual(["Morvane", "the ferryman"]);
    expect(names(at(P(4, 12)))).toEqual(["the ferryman"]);
    expect(names(at(null, "whole"))).toEqual([]);
    expect(
      layer(undefined, ["morvane"])
        .futureTerms(at(P(3, 99)))
        .terms.map((t) => t.term),
    ).toEqual(["the ferryman"]);
  });
  it("does not screen under a whole boundary, and screens open books lowered by up-to-here (BND-24)", () => {
    const d = layer();
    expect(d.screen(at(null, "whole"))).toBeNull();
    expect(d.screen(at(P(3, 0), "follow", { policy: "open" }))).toBeNull();
    expect(d.screen(at(P(3, 0), "up-to-here", { policy: "open" }))).not.toBeNull();
  });
  it("screens future terms and reveal pairs established after the boundary", () => {
    const d = layer();
    const s1 = d.screen(at(P(3, 99)))!();
    expect(s1.push("Morvane will come. ").hit).toMatchObject({ kind: "term" });
    // After Morvane is met but before the reveal: the pair is checked with his in-bounds name.
    const s2 = d.screen(at(P(4, 28)))!();
    expect(s2.push("Morvane is the one who rows. He is a ferryman. ").hit).toBeUndefined();
    const s3 = d.screen(at(P(4, 28)))!();
    expect(s3.push("Morvane is a ferryman. ").hit).toEqual({ kind: "reveal", pairId: "pair-1" });
    // Once the reveal is read, the pair is no longer checked.
    expect(d.screen(at(P(5, 30)))!().push("Morvane is a ferryman. ").hit).toBeUndefined();
  });
  it("lints an assembled context, dropping items with future terms by id (BND-29)", () => {
    const d = layer();
    const r = d.lintContext(at(P(3, 99)), [
      { id: "ok", text: "Kelmora asked about the ferry." },
      { id: "bad", text: "A dossier naming Morvane early." },
    ]);
    expect(r.kept.map((x) => x.id)).toEqual(["ok"]);
    expect(r.dropped).toEqual([{ id: "bad", termId: terms.find((t) => t.term === "Morvane")!.id }]);
  });
});

describe("display names at the boundary (BND-I3, FIC-D3)", { tags: ["unit", "deterministic"] }, () => {
  // Met first as "the stranger" (block 4), named Morvane only later (block 5).
  const named: KnowledgeSource = {
    ...knowledge,
    entities: () => [ent("s", "the stranger", P(4, 12), { firstPresent: P(4, 12) })],
    aliases: () => [
      { entityId: "s", text: "Morvane", learnedAt: P(5, 30), citations: [] },
      { entityId: "s", text: "the boatman", learnedAt: P(5, 30), citations: [] },
    ],
  };
  const d = new BoundedData({
    view: () => view,
    knowledge: named,
    terms: () => terms,
    exemptions: () => new Set(),
    reveals: () => [],
  });
  const shown = (p: Point) => ({
    entity: d.entities(at(p)).map((e) => e.item.name),
    voice: d
      .voices(at(p))
      .filter((x) => x.kind === "entity")
      .map((x) => x.name),
  });

  it("never carries a name learned after the boundary, and shows it once learned", () => {
    expect(shown(P(5, 10))).toEqual({ entity: ["the stranger"], voice: ["the stranger"] });
    expect(shown(P(5, 30))).toEqual({ entity: ["Morvane"], voice: ["Morvane"] });
  });

  it("treats a capitalised article name as a description, and keeps other kinds' names (FIC-D3)", () => {
    const k: KnowledgeSource = {
      ...knowledge,
      entities: () => [
        ent("s", "The Stranger", P(4, 12), { firstPresent: P(4, 12) }),
        ent("m", "the Old Mill", P(4, 12), { kind: "narrative.place" }),
      ],
      aliases: () => [
        { entityId: "s", text: "Morvane", learnedAt: P(5, 30), citations: [] },
        { entityId: "m", text: "Hollin", learnedAt: P(5, 30), citations: [] },
      ],
      facts: () => [
        fact("f", P(5, 30), {
          entities: ["s", "m"],
          payload: {},
          template: "{{s}} (from) and {{m}} (to): owner; held.",
        }),
      ],
    };
    const d2 = new BoundedData({
      view: () => view,
      knowledge: k,
      terms: () => terms,
      exemptions: () => new Set(),
      reveals: () => [],
    });
    expect(
      d2
        .entities(at(P(5, 10)))
        .map((e) => e.item.name)
        .sort(),
    ).toEqual(["The Stranger", "the Old Mill"]);
    expect(
      d2
        .entities(at(P(5, 30)))
        .map((e) => e.item.name)
        .sort(),
    ).toEqual(["Morvane", "the Old Mill"]);
    // A fact's typed statement is filled with the names at the boundary, never stored ones or ids.
    expect(d2.facts(at(P(5, 30)))[0]!.item.text).toBe("Morvane (from) and the Old Mill (to): owner; held.");
  });
});

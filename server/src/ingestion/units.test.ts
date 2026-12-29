// SPDX-License-Identifier: AGPL-3.0-only
// The pure parts of ingestion: quotation detection on a labelled synthetic sample (ING-32), the entity
// registry's merge rules (ING-29 to ING-31), citation resolution, output validation (ING-20, ING-26,
// G6), the hindsight lint (ING-34) and windows (ING-22). No database, no model.
import { describe, expect, it } from "vitest";
import { validate } from "../ai/schema.ts";
import type { TermEntry } from "../boundary/terms.ts";
import { buildRegistry, resolveMentions, type Mention, type RegistryOp } from "./entities.ts";
import { isList } from "./extraction.ts";
import { checkSpeakers, detectQuotes } from "./quotes.ts";
import {
  Lint,
  alikeNames,
  askSame,
  itemEnvelope,
  linkAlike,
  markInvalidItems,
  outputSchema,
  samePairs,
  validatePass,
  validateRegistry,
  validateSame,
  type PassBundle,
  type RegistryBundle,
  type SameBundle,
} from "./steps.ts";
import { resolveCitation, unitWindows, windows, type StepBlock } from "./text.ts";

const blocks = (texts: string[], type = "paragraph"): StepBlock[] =>
  texts.map((text, i) => ({ h: `b${i + 1}`, blockId: `blk${i + 1}`, seq: i, type, text }));

describe("quotation detection (ING-32)", { tags: ["unit"] }, () => {
  // A labelled sample: each paragraph with the speech it holds. Invented text.
  const sample: [string, string[]][] = [
    ["“Come in,” said the keeper, “and shut the door.”", ["Come in,", "and shut the door."]],
    ["She looked at the sea for a long time.", []],
    ["“Is it far?” he asked.", ["Is it far?"]],
    ["The sign read ‘Closed’ in faded paint, and nobody spoke.", []],
    ["“The captain said ‘never again’ and meant it,” Wren replied.", ["The captain said ‘never again’ and meant it,"]],
    ["It was the boat’s third winter; the men’s hands were raw.", []],
    ["“Wait!”", ["Wait!"]],
    ["They walked on in silence until dusk.", []],
  ];
  it("finds the speech in a labelled sample with full precision and recall", () => {
    const bs = blocks(sample.map((s) => s[0]));
    const found = detectQuotes(bs).map((q) => q.text);
    const expected = sample.flatMap((s) => s[1]);
    const hits = found.filter((f) => expected.includes(f)).length;
    expect(hits / found.length).toBe(1); // precision
    expect(hits / expected.length).toBe(1); // recall
  });

  it("continues a quotation across paragraphs that reopen with a mark", () => {
    const bs = blocks(["“It began in the spring,” she said. “We had no warning.", "“Then the river rose.”"]);
    const qs = detectQuotes(bs);
    expect(qs.map((q) => q.text)).toEqual(["It began in the spring,", "We had no warning.\nThen the river rose."]);
    expect(qs[1]!.parts.map((p) => p.h)).toEqual(["b1", "b2"]);
  });

  it("reads straight quotes and dash dialogue when there are no marks", () => {
    expect(detectQuotes(blocks(['"Go now," he said.'])).map((q) => q.text)).toEqual(["Go now,"]);
    expect(
      detectQuotes(blocks(["— Where are you going? — asked the boy.", "No one answered."])).map((q) => q.text),
    ).toEqual(["Where are you going?"]);
  });

  it("refuses a speaker not yet met, or one only named later in the section (ING-33)", () => {
    const bs = blocks(["“Hello,” said someone at the door.", "It was Tamsin Reed, soaked through."]);
    const qs = detectQuotes(bs);
    const tamsin = { id: "e1", names: ["Tamsin Reed"], firstSeen: { seq: 1, offset: 20 } };
    const bad = checkSpeakers(bs, qs, [{ q: qs[0]!.q, entityId: "e1", confidence: 0.9, evidence: null }], [tamsin]);
    expect(bad.has(qs[0]!.q)).toBe(true);
    // Low confidence is refused even for a known speaker.
    const known = { ...tamsin, firstSeen: { seq: 0, offset: 0 } };
    const bs2 = blocks(["Tamsin Reed came in. “Hello,” she said."]);
    const q2 = detectQuotes(bs2);
    expect(
      checkSpeakers(bs2, q2, [{ q: q2[0]!.q, entityId: "e1", confidence: 0.3, evidence: null }], [known]).size,
    ).toBe(1);
    expect(
      checkSpeakers(bs2, q2, [{ q: q2[0]!.q, entityId: "e1", confidence: 0.9, evidence: null }], [known]).size,
    ).toBe(0);
  });
});

const range = (seq: number, start: number, end: number) => ({
  start: { blockId: `blk${seq}`, offset: start },
  end: { blockId: `blk${seq}`, offset: end },
});
const mention = (name: string, seq: number, over: Partial<Mention> = {}): Mention => ({
  name,
  kind: "narrative.character",
  at: range(seq, 0, name.length),
  point: { seq, offset: name.length },
  present: true,
  unitId: null,
  aliasOf: null,
  sameAs: null,
  ...over,
});
const d = { bookId: "bk", facet: "narrative" };

describe("the same-person check (ING-31)", { tags: ["unit"] }, () => {
  const person = (id: string, name: string, seq: number, aliases: string[] = []) => ({
    id,
    names: [name, ...aliases].map((text) => ({ text, learned: { seq, offset: 0 } })),
    firstSeen: { seq, offset: 0 },
  });
  const text = blocks([
    "Oren Pike set the lamp down beside the Grey Heron's letter.",
    "“I wrote it,” he said.",
    "Tilda Marsh wept. So Oren Pike had been the Grey Heron all along.",
    "The doctor called at noon.",
  ]);
  const oren = person("a", "Oren Pike", 0);
  const heron = person("b", "the Grey Heron", 0, ["the doctor"]);
  const tilda = person("c", "Tilda Marsh", 2);
  const none = (): boolean => false;
  const bundle = (bs: StepBlock[], people = [oren, heron]): SameBundle => ({
    v: 1,
    step: "same:s:0",
    kind: "same",
    bookId: "bk",
    facet: "narrative",
    facetVersion: "1",
    promptVersion: "1",
    model: null,
    role: "extract",
    horizon: { seq: 3, offset: 0 },
    lang: "en",
    blocks: bs,
    pairs: samePairs(people, bs, none),
  });
  /** A model that says yes with this quote whenever the text it is given has `needs`. */
  const model = (h: string, quote: string, needs: string) => {
    const asked: string[] = [];
    const ask = async (parts: { text: string }[]) => {
      const t = parts.map((p) => p.text).join("\n");
      asked.push(t);
      return [{ pair: "p1", same: t.includes(needs), h, quote }];
    };
    return { ask, asked };
  };

  it("asks about pairs both named in the text, closest first, and not those already linked", () => {
    const pairs = samePairs([oren, heron, tilda], text, none);
    expect(pairs.map((x) => [x.a.id, x.b.id])).toEqual([
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
    ]);
    // A description that may be anybody is not a name the text uses for them.
    expect(pairs[0]!.b.names.map((n) => n.text)).toEqual(["the Grey Heron"]);
    expect(samePairs([oren, heron], text, (a, b) => a === "a" && b === "b")).toEqual([]);
    const absent = person("z", "Nobody Here", 0);
    expect(samePairs([oren, absent], text, none)).toEqual([]);
    // A pair the registry pass claims is asked about first, even where the text names only one of them.
    const claimed = samePairs([oren, heron, absent], text, none, (a, b) => a === "a" && b === "z");
    expect(claimed.map((x) => [x.a.id, x.b.id])).toEqual([
      ["a", "z"],
      ["a", "b"],
    ]);
    expect(claimed[0]!.b.names.map((n) => n.text)).toEqual(["Nobody Here"]);
  });

  it("pairs people named in very many short blocks", () => {
    const many = blocks(Array.from({ length: 3000 }, (_, i) => (i % 2 ? "Oren Pike" : "Tilda Marsh")));
    expect(samePairs([oren, tilda], many, none).map((x) => [x.a.id, x.b.id])).toEqual([["a", "c"]]);
  });

  it("learns the link at the quoted block only when the text up to there says so by itself", async () => {
    const b = bundle(text);
    const plain = model("b3", "Oren Pike had been the Grey Heron", "all along");
    const yes = validateSame(b, await askSame(b, plain.ask));
    expect(yes.stored.ops).toMatchObject([{ op: "same-as", a: "a", b: "b", point: { seq: 2 } }]);
    // The second question has the text up to the quoted block and nothing after it.
    expect(plain.asked).toHaveLength(2);
    expect(plain.asked[1]).toContain("all along");
    expect(plain.asked[1]).not.toContain("called at noon");
    // Quoting the hint, which only the third block explains: learned at the end of the text.
    const hint = model("b1", "beside the Grey Heron's letter", "all along");
    const late = validateSame(b, await askSame(b, hint.ask));
    expect(late.stored.ops).toMatchObject([{ point: { seq: 3 }, learned: { blockId: "blk4" } }]);
  });

  it("does not tell the second question a name learned later (B4)", async () => {
    const bs = blocks([
      "The Grey Heron had written again.",
      "Oren Pike signed the book as Mr Vane.",
      "Rain fell all day.",
      "So Mr Vane was the Grey Heron.",
      "Nobody spoke.",
    ]);
    const vane = {
      ...heron,
      names: [
        { text: "the Grey Heron", learned: { seq: 0, offset: 14 } },
        { text: "Mr Vane", learned: { seq: 3, offset: 29 } },
      ],
    };
    const b = bundle(bs, [oren, vane]);
    const asked: string[] = [];
    // A model that says yes to whatever pair it is given, quoting the signature.
    const answer = await askSame(b, async (parts) => {
      asked.push(parts.at(-1)!.text);
      return [
        {
          pair: "p1",
          same: asked.length === 1 || parts.at(-1)!.text.includes("Mr Vane"),
          h: "b2",
          quote: "as Mr Vane",
        },
      ];
    });
    expect(asked[0]).toContain("Mr Vane");
    expect(asked.slice(1).join()).not.toContain("Mr Vane");
    expect(validateSame(b, answer).stored.ops).toMatchObject([{ point: { seq: 4 } }]);
  });

  it("asks once more for a quote that is not in the text, then drops the answer", async () => {
    const b = bundle(text);
    const wrong = model("b3", "he was the heron", "all along");
    const r = validateSame(b, await askSame(b, wrong.ask));
    expect(wrong.asked[1]).toContain("Copy each quote exactly");
    expect(r.stored.ops).toEqual([]);
    expect(r.rejected).toMatchObject([{ rule: "citations" }]);
  });

  it("never rests a link on another unit's text (D28)", async () => {
    const units = text.map((x, i) => ({ ...x, unitId: i < 2 ? "u1" : "u2" }));
    const b = bundle(units);
    const r = validateSame(b, await askSame(b, model("b1", "the Grey Heron's letter", "all along").ask));
    expect(r.stored.ops).toEqual([]);
    expect(r.rejected).toMatchObject([{ rule: "support" }]);
  });

  it("does not link a person before the registry has met them", () => {
    const b = bundle(text, [oren, { ...heron, firstSeen: { seq: 3, offset: 5 } }]);
    const r = validateSame(b, { pairs: [{ pair: "p1", h: "b1", quote: "Oren Pike", confirmed: true }] });
    expect(r.stored.ops).toMatchObject([{ point: { seq: 3 } }]);
  });

  it("keeps the earlier of two reveals of one pair", () => {
    const ops: RegistryOp[] = resolveMentions(d, [], [mention("Oren Pike", 0), mention("The Heron", 1)]).ops;
    const [a, b] = ops.map((o) => (o as { entityId: string }).entityId) as [string, string];
    const link = (seq: number): RegistryOp => ({
      op: "same-as",
      a,
      b,
      at: range(seq, 0, 4),
      point: { seq, offset: 4 },
    });
    for (const order of [
      [link(9), link(5)],
      [link(5), link(9)],
    ]) {
      const built = buildRegistry(d, [...ops, ...order], []);
      expect(built.sameAs).toHaveLength(1);
      expect(built.sameAs[0]!.point.seq).toBe(5);
    }
  });
});

describe("the entity registry (ING-29 to ING-31)", { tags: ["unit"] }, () => {
  it("never merges on a bare surname: it proposes and creates nothing", () => {
    const first = resolveMentions(d, [], [mention("Harlan Voss", 0)]);
    const voss = first.ops.find((o) => o.op === "mention")!;
    const known = [
      { id: (voss as { entityId: string }).entityId, kind: "narrative.character", name: "Harlan Voss", aliases: [] },
    ];
    const r = resolveMentions(d, known, [mention("Voss", 3)]);
    expect(r.ops.map((o) => o.op)).toEqual(["proposal"]);
    const built = buildRegistry(d, [...first.ops, ...r.ops], []);
    expect(built.entities).toHaveLength(1);
    expect(built.proposals).toHaveLength(1);
    // An admin accepting the proposal makes it an alias, learned where it was seen.
    const merged = buildRegistry(
      d,
      [...first.ops, ...r.ops],
      [{ id: "d1", kind: "merge", subject: { name: "Voss", kind: "narrative.character", into: known[0]!.id } }],
    );
    expect(merged.proposals).toHaveLength(0);
    expect(merged.aliases.map((a) => [a.text, a.learned.point.seq])).toEqual([["Voss", 3]]);
  });

  it("links names of one person in one answer, and refuses a link to someone the name does not fit", () => {
    const names = [
      mention("Mr. Pell", 0),
      mention("Dr. Vane", 1),
      mention("Tobias Vane", 2, { aliasOf: "Dr. Vane" }),
      mention("Ada Vane", 3, { aliasOf: "Mr. Pell" }),
      mention("the Grey Factor", 4, { aliasOf: "Mr. Pell" }),
    ];
    const r = resolveMentions(d, [], names);
    const built = buildRegistry(d, r.ops, []);
    expect(built.entities.map((e) => e.name)).toEqual(["Mr. Pell", "Dr. Vane", "Ada Vane"]);
    expect(built.aliases.map((a) => a.text)).toEqual(["Tobias Vane", "the Grey Factor"]);
    expect(r.rejected).toEqual([{ name: "Ada Vane", rule: "alias-of-another-name" }]);
    // A description with no name in it is theirs where the model says so, and never matched by its words.
    const people = new Set(["narrative.character"]);
    const doctors = resolveMentions(
      { ...d, people },
      [],
      [
        mention("Dr. Vane", 0),
        mention("the doctor", 1, { aliasOf: "Dr. Vane" }),
        mention("Dr. Pell", 2),
        mention("the doctor", 3, { aliasOf: "Dr. Pell" }),
      ],
    );
    const two = buildRegistry(d, doctors.ops, []);
    expect(two.entities.map((e) => e.name)).toEqual(["Dr. Vane", "Dr. Pell"]);
    expect(two.aliases.map((a) => a.learned.point.seq)).toEqual([1, 3]);
  });

  it("asks once whether a new name that ends like a known one is the same person, and links only a yes", () => {
    const text = ["Vane came in.", "Tobias Vane sat down.", "Ada Vane laughed."];
    const b: RegistryBundle = {
      bookId: "bk",
      facet: "narrative",
      lang: "en",
      kind: "registry",
      role: "extract",
      promptVersion: "1",
      instructions: "",
      blocks: blocks(text),
      registry: [],
      entityKinds: [{ kind: "narrative.character", description: "a person", people: true }],
    } as unknown as RegistryBundle;
    const say = (name: string, h: string) => ({ name, h, quote: name, present: true, aliasOf: "", sameAs: "" });
    const first = {
      mentions: { "narrative.character": [say("Vane", "b1"), say("Tobias Vane", "b2"), say("Ada Vane", "b3")] },
    };
    const opts = { lint: new Lint([]), rejectShare: 0.5 };
    const asked = validateRegistry(b, first, { ...opts, final: false }) as unknown as {
      status: string;
      hint: string[];
    };
    expect(asked.status).toBe("regenerate");
    const pairs = alikeNames(asked.hint);
    expect(pairs.map((p) => [p.name, p.like])).toEqual([
      ["Tobias Vane", "Vane"],
      ["Ada Vane", "Vane"],
      ["Ada Vane", "Tobias Vane"],
    ]);
    const answer = (h: string, quote: string) => ({
      pairs: [
        { pair: "p1", same: true, h, quote },
        { pair: "p2", same: false, h: "", quote: "" },
      ],
    });
    // Shown only after the name is read, or not shown at all: two entities, and no early identity.
    for (const late of [answer("b3", "Ada Vane laughed"), answer("b2", "never written")])
      expect(linkAlike(b, first, pairs, late)).toEqual(first);
    const second = linkAlike(b, first, pairs, answer("b2", "Tobias Vane sat down"));
    const r = validateRegistry(b, second, { ...opts, final: true }) as unknown as { stored: { ops: RegistryOp[] } };
    const built = buildRegistry(d, r.stored.ops, []);
    expect(built.entities.map((e) => e.name)).toEqual(["Vane", "Ada Vane"]);
    // Learned at the end of the words that show it.
    expect(built.aliases.map((a) => [a.text, a.learned.point])).toEqual([["Tobias Vane", { seq: 1, offset: 20 }]]);
  });

  it("is deterministic and keeps the earliest first point (ING-30)", () => {
    const ops = resolveMentions(d, [], [mention("Ada Quell", 5), mention("Ada Quell", 2)]).ops;
    const a = buildRegistry(d, ops, []);
    expect(buildRegistry(d, ops, [])).toEqual(a);
    expect(a.entities[0]!.first.point.seq).toBe(2);
  });

  it("links two entities as the same only where the text reveals it (ING-31)", () => {
    const one = resolveMentions(d, [], [mention("The Grey Rider", 1), mention("Lord Ambry", 2)]);
    const known = one.ops
      .filter((o) => o.op === "mention")
      .map((o) => ({
        id: (o as { entityId: string }).entityId,
        kind: "narrative.character",
        name: (o as { name: string }).name,
        aliases: [],
      }));
    const reveal = resolveMentions(d, known, [mention("The Grey Rider", 9, { sameAs: known[1]!.id })]);
    const built = buildRegistry(d, [...one.ops, ...reveal.ops], []);
    expect(built.entities).toHaveLength(2); // never merged
    expect(built.sameAs).toHaveLength(1);
    expect(built.sameAs[0]!.point.seq).toBe(9);
  });
});

describe("citations, lint and validation (ING-20, ING-26, ING-34)", { tags: ["unit"] }, () => {
  const bs = blocks(["Orla Fenn mended the net.", "At noon Brannoc Hale rowed out to meet Orla Fenn."]);
  const terms: TermEntry[] = [
    { id: "t1", term: "Orla Fenn", normalised: "orla fenn", kind: "name", first: { seq: 0, offset: 9 } } as TermEntry,
    {
      id: "t2",
      term: "Brannoc Hale",
      normalised: "brannoc hale",
      kind: "name",
      first: { seq: 1, offset: 8 },
    } as TermEntry,
  ];
  const bundle = (over: Partial<PassBundle> = {}): PassBundle => ({
    v: 1,
    step: "loc:events:s1:0",
    kind: "local",
    bookId: "bk",
    facet: "narrative",
    facetVersion: "1",
    promptVersion: "1",
    model: "m",
    role: "extract",
    horizon: { seq: 1, offset: bs[1]!.text.length },
    lang: "en",
    pass: "events",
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
        firstSeen: { seq: 1, offset: 20 },
      },
    ],
    snapshots: [],
    facts: [],
    factTypes: [
      {
        type: "narrative.event",
        description: "",
        storyTime: true,
        knownBy: false,
        schema: {
          type: "object",
          properties: { summary: { type: "string" } },
          required: ["summary"],
          additionalProperties: false,
        },
      },
    ],
    snapshotKinds: [],
    maxOutputTokens: 1000,
    ...over,
  });
  const run = (facts: unknown[], final = true) =>
    validatePass(
      bundle(),
      { facts: { "narrative.event": facts } },
      {
        lint: new Lint(terms),
        final,
        composite: new Set(),
        verify: new Set(),
        rejectShare: 0.9,
      },
    );

  it("resolves a citation to the last occurrence of the quote in its block, with typographic quotes normalised", () => {
    const b = blocks(["He said 'yes' and then he said 'yes' again."]);
    const r = resolveCitation(b, { h: "b1", quote: "said ‘yes’" });
    expect("error" in r).toBe(false);
    expect((r as { start: { offset: number } }).start.offset).toBe(b[0]!.text.lastIndexOf("said 'yes'"));
    expect("error" in resolveCitation(b, { h: "b2", quote: "yes" })).toBe(true);
    expect("error" in resolveCitation(b, { h: "b1", quote: "no" })).toBe(true);
  });

  it("stamps a fact at its citation and rejects bad items, keeping the good ones (G6)", () => {
    const good = {
      payload: { summary: "Orla Fenn mends a net." },
      entities: ["e1"],
      citations: [{ h: "b1", quote: "mended the net" }],
    };
    const r = run([
      good,
      { payload: { summary: 3 }, entities: [], citations: [{ h: "b1", quote: "net" }] }, // schema
      { payload: { summary: "x" }, entities: [], citations: [] }, // no citation
      { payload: { summary: "x" }, entities: [], citations: [{ h: "b1", quote: "not there" }] }, // quote
      { payload: { summary: "x" }, entities: ["e9"], citations: [{ h: "b1", quote: "net" }] }, // unknown entity
      { payload: { summary: "x" }, entities: ["e2"], citations: [{ h: "b1", quote: "net" }] }, // entity met later
      { payload: { summary: "x" }, entities: [], storyTime: "last spring", citations: [{ h: "b1", quote: "net" }] }, // EDTF
    ]);
    expect(r.status).toBe("accepted");
    const out = r as unknown as {
      stored: { facts: { learnedPoint: { seq: number } }[] };
      rejected: { rule: string }[];
    };
    expect(out.stored.facts).toHaveLength(1);
    expect(out.stored.facts[0]!.learnedPoint.seq).toBe(0);
    expect(out.rejected.map((x) => x.rule)).toEqual([
      "schema",
      "citations",
      "citations",
      "entities",
      "entities",
      "story-time",
    ]);
  });

  it("accepts an empty answer where a snapshot is owed only when told it may be, and only a truly empty one", () => {
    const answer = (raw: unknown, mayAddNothing = true) => {
      const r = validatePass(
        bundle({ snapshotKinds: [{ kind: "test.recap", description: "x" }], snapshotRequired: true }),
        raw,
        {
          lint: new Lint(terms),
          final: true,
          composite: new Set(),
          verify: new Set(),
          rejectShare: 0.9,
          mayAddNothing,
        },
      );
      return [r.status, (r as { rejected: { rule: string }[] }).rejected.map((x) => x.rule)];
    };
    expect(answer({ facts: {}, snapshots: [] })).toEqual(["accepted", ["empty"]]);
    expect(answer({ facts: { "narrative.event": [] }, snapshots: [] })).toEqual(["accepted", ["empty"]]);
    expect(answer({ facts: {}, snapshots: [] }, false)[0]).toBe("invalid");
    for (const raw of [{ facts: { event: [{}] }, snapshots: [] }, { facts: {} }, { snapshots: [] }, null])
      expect(answer(raw)[0], JSON.stringify(raw)).toBe("invalid");
  });

  it("takes only short lines for a list: not prose, a list with prose beside it, or a dialogue", () => {
    const mk = (n: number, size: number, unitId = "u1") =>
      Array.from({ length: n }, () => ({ text: "word ".repeat(size), unitId })) as unknown as Parameters<
        typeof isList
      >[0];
    const none = new Set<string>();
    expect(isList([...mk(115, 10), ...mk(2, 180)], none)).toBe(true);
    expect(isList(mk(19, 10), none)).toBe(false);
    expect(isList(mk(30, 16), none)).toBe(false);
    expect(isList([...mk(20, 10), ...mk(10, 60)], none)).toBe(false);
    expect(isList(mk(115, 10), new Set(["u1"]))).toBe(false);
    expect(isList(mk(115, 10), new Set(["u2"]))).toBe(true);
  });

  it("keeps a snapshot without its misquoted citation, and drops one whose citations mostly fail", () => {
    const snapshot = (...quotes: string[]) => {
      const r = validatePass(
        bundle({ snapshotKinds: [{ kind: "test.recap", description: "what has happened" }] }),
        {
          facts: {},
          snapshots: [
            {
              kind: "test.recap",
              subject: "book",
              text: "A net is mended.",
              citations: quotes.map((quote) => ({ h: "b1", quote })),
            },
          ],
        },
        { lint: new Lint(terms), final: true, composite: new Set(), verify: new Set(), rejectShare: 1 },
      );
      return r as unknown as {
        stored: { snapshots: { citations: unknown[] }[] };
        rejected: { rule: string }[];
      };
    };
    const kept = snapshot("mended the net", "never written");
    expect(kept.stored.snapshots).toHaveLength(1);
    expect(kept.stored.snapshots[0]!.citations).toHaveLength(1);
    expect(kept.rejected.map((x) => x.rule)).toEqual(["citations"]); // recorded, never silent
    const dropped = snapshot("mended the net", "never written", "nor this");
    expect(dropped.stored.snapshots).toHaveLength(0);
    expect(dropped.rejected.map((x) => x.rule)).toEqual(["citations"]);
  });

  it("reads snapshots the model put among the facts, and gives up a citation with a slip, not the snapshot", () => {
    const b = bundle({ snapshotKinds: [{ kind: "test.recap", description: "what has happened" }] });
    const recap = {
      kind: "test.recap",
      subject: "book",
      text: "A net is mended.",
      citations: [
        { h: "b1", quote: "mended the net" },
        { h2: "b1", quote: "net" },
      ],
    };
    const answer = { facts: { "narrative.event": [], snapshots: [recap] } };
    expect(validate(itemEnvelope(outputSchema(b)), answer)).toEqual([]);
    const r = validatePass(b, markInvalidItems(outputSchema(b), answer), {
      lint: new Lint(terms),
      final: true,
      composite: new Set(),
      verify: new Set(),
      rejectShare: 0.5,
    }) as unknown as { stored: { snapshots: { citations: unknown[] }[] } };
    expect(r.stored.snapshots).toHaveLength(1);
    expect(r.stored.snapshots[0]!.citations).toHaveLength(1);
  });

  it("asks for one regeneration when a fact names a later character, then rejects it (ING-34)", () => {
    const planted = {
      payload: { summary: "Orla Fenn waits for Brannoc Hale." },
      entities: ["e1"],
      citations: [{ h: "b1", quote: "net" }],
    };
    const first = run([planted], false);
    expect(first.status).toBe("regenerate");
    expect((first as { hint: string[] }).hint).toEqual(["Brannoc Hale"]);
    const last = run([planted], true);
    const out = last as unknown as { status: string; rejected: { rule: string }[] };
    expect(out.status === "invalid" || out.rejected.some((x) => x.rule === "terms")).toBe(true);
    // Cited where he is introduced, the same summary is fine.
    expect(run([{ ...planted, citations: [{ h: "b2", quote: "meet Orla Fenn" }] }]).status).toBe("accepted");
  });

  it("splits an oversized section into ordered, overlapping windows (ING-22)", () => {
    const many = blocks(Array.from({ length: 30 }, (_, i) => `Paragraph ${i} `.repeat(10)));
    const ws = windows(many, 600, 2);
    expect(ws.length).toBeGreaterThan(1);
    expect(
      ws
        .flat()
        .map((b) => b.h)
        .filter((h, i, a) => a.indexOf(h) === i),
    ).toEqual(many.map((b) => b.h));
    for (let i = 1; i < ws.length; i++) expect(ws[i]![0]!.h).toBe(ws[i - 1]!.at(-2)!.h);
  });
});

describe("windows that respect units (philosophy-and-essays §4.2 part 3)", { tags: ["unit"] }, () => {
  const mk = (spec: [string | undefined, number][]) =>
    spec.map(([unitId, n], i) => ({ text: "x".repeat(n), seq: i, ...(unitId ? { unitId } : {}) }));
  it("packs whole units, never splits one across windows unless it alone is too long", () => {
    const bs = mk([
      [undefined, 10],
      ["u1", 30],
      ["u1", 30],
      ["u2", 30],
      ["u3", 50],
      ["u3", 50],
      ["u3", 50],
    ]);
    const ws = unitWindows(bs, 100, 1).map((w) => w.map((b) => b.seq));
    expect(ws).toEqual([[0, 1, 2], [3], [4], [5], [6]]);
    // No window holds part of a unit with anything else.
    for (const w of unitWindows(bs, 100, 1)) {
      const units = new Set(w.map((b) => b.unitId));
      for (const u of units) {
        const all = bs.filter((b) => b.unitId === u).length;
        if (units.size > 1) expect(w.filter((b) => b.unitId === u)).toHaveLength(all);
      }
    }
    // The oversized unit overlaps only inside itself.
    const big = unitWindows(bs, 100, 1).filter((w) => w.every((b) => b.unitId === "u3"));
    expect(big.length).toBeGreaterThan(1);
  });
});

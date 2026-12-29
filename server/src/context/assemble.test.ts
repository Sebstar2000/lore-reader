// SPDX-License-Identifier: AGPL-3.0-only
// The context assembly engine (BND-30 to BND-39, BND-42) over an in-memory book and knowledge source.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { turnScope } from "../ai/types.ts";
import { computeBoundary, type BookInput, type Boundary, type BoundaryMode } from "../boundary/core.ts";
import type { EntityItem, FactItem, KnowledgeSource, SnapshotItem } from "../boundary/knowledge.ts";
import { BoundedData, stampOf, type PassageSearch } from "../boundary/layer.ts";
import { buildTermIndex } from "../boundary/terms.ts";
import { tinyView } from "../boundary/testing.ts";
import { Assembler, ContextError, headers, type AssembleInput, type HistoryTurn, type VoiceInput } from "./assemble.ts";
import { breakdown, diffSnapshots, traceSnapshot } from "./dryrun.ts";
import { classifyTrigram, KindClassifier } from "./kinds.ts";
import { recipes, type Recipe } from "./recipes.ts";

const P = (seq: number, offset = 0): Point => ({ seq, offset });
const view = tinyView([
  { title: "Preface", counts: false, paras: ["Written later: Morvane is the ferryman of the river."] },
  {
    title: "One",
    paras: [
      "The town woke slowly under rain and the river rose.",
      "Kelmora came down from the hills with a lantern.",
      "She asked the boatmen about the ferry and the river crossing.",
      "Nobody would answer her about the ferry that night.",
    ],
  },
  {
    title: "Two",
    paras: ["Then Morvane rowed across at dusk.", "Nobody saw the ferryman's face, Morvane kept it hidden."],
  },
  { title: "Songs", paras: ["Song of the river.", "Song of the hills."], units: ["s1", "s2"] },
]);
const end = (seq: number): Point => view.blockEnd(seq);

const ent = (id: string, name: string, firstSeen: Point, extra: Partial<EntityItem> = {}): EntityItem => ({
  id,
  kind: "narrative.character",
  name,
  firstSeen,
  citations: [{ start: { seq: firstSeen.seq, offset: 0 }, end: firstSeen }],
  ...extra,
});
const fact = (id: string, learnedAt: Point, text: string, extra: Partial<FactItem> = {}): FactItem => ({
  id,
  facet: "narrative",
  type: "narrative.event",
  entities: ["k"],
  learnedAt,
  citations: [{ start: { seq: learnedAt.seq, offset: 0 }, end: learnedAt }],
  scope: "bounded",
  provenance: "text",
  payload: { text },
  ...extra,
});
const snap = (id: string, asOf: Point, text: string): SnapshotItem => ({
  id,
  kind: "dossier",
  subjectId: "k",
  asOf,
  scopeKind: "book",
  text,
  citations: [],
});

const knowledge: KnowledgeSource = {
  entities: () => [
    ent("k", "Kelmora", P(2, 7), { firstPresent: P(2, 7) }),
    ent("m", "Morvane", P(5, 12), { firstPresent: P(5, 12) }),
  ],
  aliases: () => [],
  facts: () => [
    fact("f-lantern", end(2), "Kelmora carries a lantern."),
    fact("f-ferry", end(3), "Kelmora asks about the ferry."),
    // A data defect: an in-bounds fact naming a future character (context lint must drop it).
    fact("f-defect", end(2), "Kelmora is looking for Morvane."),
    fact("f-later", end(6), "Kelmora finds the ferryman."),
  ],
  snapshots: () => [snap("d-early", end(2), "Kelmora, a traveller with a lantern."), snap("d-late", end(6), "later")],
};
const terms = buildTermIndex(view, [{ term: "Morvane", kind: "name", source: "m", entityId: "m" }]);

function layer(passages?: PassageSearch): BoundedData {
  return new BoundedData({
    view: () => view,
    knowledge,
    terms: () => terms,
    exemptions: () => new Set(),
    reveals: () => [],
    ...(passages ? { passages } : {}),
  });
}

function at(position: Point, mode: BoundaryMode = "follow", over: Partial<BookInput> = {}): Boundary {
  return computeBoundary({
    userId: "u",
    mode,
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy: "progressive",
        frontier: position,
        position,
        storedRange: { start: position, end: position },
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
        ...over,
      },
    ],
  });
}

/** A book too long to send whole is searched instead. */
const searched: Recipe = { ...recipes.chat, budget: { ...recipes.chat.budget, whole: 0 } };
const bookVoice: VoiceInput = {
  id: "book:book-1",
  identity: "book",
  stance: "default",
  persona: { snapshots: [], facts: [] },
};
const rules = { text: "Answer from the numbered passages.", templates: [{ name: "t", sha: "x" }] };

function input(b: Boundary, over: Partial<AssembleInput> = {}): AssembleInput {
  return { voice: bookVoice, rules, boundary: b, question: "What about the ferry?", recipe: recipes.chat, ...over };
}

const textOf = (a: { parts: { text: string }[] }): string => a.parts.map((p) => p.text).join("\n");

describe("context assembly (BND-30 to BND-39)", { tags: ["unit"] }, () => {
  it("serves only in-bounds text, ordered by layer, with numbered citations (BND-31, BND-32, BND-I3)", async () => {
    const a = await new Assembler({ bounded: layer() }).assemble(input(at(end(4))));
    const all = textOf(a);
    expect(all).toContain("ferry");
    expect(all).not.toContain("Morvane");
    expect(all).not.toContain("Written later");
    // All the text there is so far, then the facts nearest the question.
    expect(a.parts.map((p) => p.kind)).toEqual(["system", "context", "context", "user"]);
    expect(a.parts[0]!.cacheable).toBe(true);
    for (const c of a.citationMap) expect(c.end.seq).toBeLessThanOrEqual(4);
    // Each passage has its own number, so a citation points at one block, not a run of them.
    const blocks = a.citationMap.filter((x) => x.kind === "excerpt");
    expect(blocks.length).toBeGreaterThan(1);
    for (const c of blocks) expect(c.end.seq).toBe(c.start.seq);
    // Every citation handle in the text is in the map.
    for (const m of a.parts[1]!.text.matchAll(/\[(\d+)\]/g))
      expect(a.citationMap.some((c) => c.handle === Number(m[1]))).toBe(true);
    expect(a.trace.layers.map((l) => l.name)).toEqual(["rules", "persona", "history", "grounding", "question"]);
    expect(a.trace.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("clips the block the boundary falls in and never serves past it", async () => {
    // The boundary falls inside "Then Morvane rowed": the block is cut before the name.
    const a = await new Assembler({ bounded: layer() }).assemble(input(at(P(5, 8)), { question: "Then what?" }));
    expect(textOf(a)).not.toContain("Morvane");
    expect(a.excerpts.every((x) => x.end.seq < 5 || x.end.offset <= 8)).toBe(true);
  });

  it("is deterministic: the same input gives the same model input and trace snapshot", async () => {
    const e = new Assembler({ bounded: layer() });
    const one = await e.assemble(input(at(end(4))));
    const two = await e.assemble(input(at(end(4))));
    expect(two.trace.inputHash).toBe(one.trace.inputHash);
    expect(diffSnapshots(traceSnapshot(one.trace), traceSnapshot(two.trace))).toEqual([]);
    expect(breakdown(one)).toContain("layer 4 grounding");
  });

  it("refuses a voice not available at the boundary (B9)", async () => {
    const m: VoiceInput = { ...bookVoice, id: "entity:book-1:m", identity: "character" };
    await expect(new Assembler({ bounded: layer() }).assemble(input(at(end(4)), { voice: m }))).rejects.toMatchObject({
      code: "voice-unavailable",
    });
    await expect(new Assembler({ bounded: layer() }).assemble(input(at(end(6)), { voice: m }))).resolves.toBeTruthy();
  });

  it("refuses a selection past the boundary and includes one inside it (BND-34, CONV-17, CONV-18)", async () => {
    const e = new Assembler({ bounded: layer() });
    await expect(
      e.assemble(input(at(end(2)), { selection: { bookId: "book-1", start: P(3, 0), end: P(3, 10) } })),
    ).rejects.toBeInstanceOf(ContextError);
    const a = await e.assemble(
      input(at(end(4)), { recipe: recipes.passage, selection: { bookId: "book-1", start: P(3, 4), end: P(3, 22) } }),
    );
    const user = a.parts.at(-1)!.text;
    expect(user).toContain('"asked the boatmen"');
    const h = a.citationMap.find((c) => c.kind === "selection")!;
    expect(h.start).toEqual(P(3, 4));
    expect(user).toContain(`[${h.handle}]`);
    // Its neighbours are there, and the rest of its own paragraph on either side of it.
    expect(a.excerpts.some((x) => x.text.includes("lantern"))).toBe(true);
    expect(a.excerpts.find((x) => x.start.seq === 3)).toMatchObject({ start: P(3, 0), end: end(3) });
    // Selected from end to end, a paragraph is not sent twice.
    const all = await e.assemble(
      input(at(end(4)), { recipe: searched, selection: { bookId: "book-1", start: P(3, 0), end: end(3) } }),
    );
    expect(all.excerpts.some((x) => x.start.seq === 3)).toBe(false);
    // The passage recipe needs a selection.
    await expect(e.assemble(input(at(end(4)), { recipe: recipes.passage }))).rejects.toMatchObject({
      code: "selection-outside-boundary",
    });
  });

  it("allows a selection in apparatus (B6), and context lint drops it when it names a future term", async () => {
    const a = await new Assembler({ bounded: layer() }).assemble(
      input(at(end(4)), { selection: { bookId: "book-1", start: P(0, 0), end: P(0, 13) } }),
    );
    expect(a.parts.at(-1)!.text).toContain("Written later");
    const b = await new Assembler({ bounded: layer() }).assemble(
      input(at(end(4)), { selection: { bookId: "book-1", start: P(0, 0), end: P(0, 30) } }),
    );
    expect(textOf(b)).not.toContain("Morvane");
    expect(b.trace.lint).toContainEqual({ id: "selection", termId: expect.any(String) });
  });

  it("sends no later name to a search or its embedding, from a selection or an earlier question (BND-29)", async () => {
    const queries: string[] = [];
    const passages: PassageSearch = (_b, q) => {
      queries.push(q);
      return Promise.resolve({ status: "ok", contentVersion: "cv-1", hits: [] });
    };
    const b = at(end(4));
    const stamp = stampOf(b);
    const history = (): HistoryTurn[] => [
      { id: "1", speaker: "user", text: "Who asked for the ferry?", stamp },
      { id: "2", speaker: "assistant", text: "A traveller did.", stamp },
      { id: "3", speaker: "user", text: "Is Morvane the ferryman?", stamp },
      { id: "4", speaker: "assistant", text: "Nobody says.", stamp },
    ];
    for (const over of [
      { selection: { bookId: "book-1", start: P(0, 0), end: P(0, 30) } },
      { conversationId: "c" },
    ] as Partial<AssembleInput>[]) {
      queries.length = 0;
      const turn = turnScope();
      const a = await new Assembler({ bounded: layer(passages), history }).assemble(
        input(b, { question: "And why?", recipe: searched, turn, ...over }),
      );
      expect(queries.length).toBeGreaterThan(0);
      expect([...queries, ...turn.queries!, textOf(a)].join("\n")).not.toContain("Morvane");
      expect(a.trace.lint.length).toBeGreaterThan(0);
    }
    // The question itself is the reader's own, and stays as they wrote it.
    queries.length = 0;
    await new Assembler({ bounded: layer(passages) }).assemble(
      input(b, { question: "Who is Morvane?", recipe: searched }),
    );
    expect(queries).toEqual(["Who is Morvane?"]);
  });

  it("filters history by boundary stamps: going back drops later turns, keeps earlier ones (BND-33, B5)", async () => {
    const early = stampOf(at(end(2)));
    const late = stampOf(at(end(6)));
    const turns: HistoryTurn[] = [
      { id: "1", speaker: "user", text: "EARLY QUESTION", stamp: early },
      { id: "2", speaker: "assistant", text: "EARLY ANSWER", stamp: early },
      { id: "3", speaker: "user", text: "LATE QUESTION", stamp: late },
      { id: "4", speaker: "assistant", text: "LATE ANSWER", stamp: late },
    ];
    const e = new Assembler({ bounded: layer(), history: () => turns });
    const back = await e.assemble(input(at(end(3)), { conversationId: "c" }));
    expect(back.parts.filter((p) => p.kind === "history").map((p) => p.text)).toEqual([
      "EARLY QUESTION",
      "EARLY ANSWER",
    ]);
    expect(back.trace.degraded).toContain("history-left-out:2");
    const ahead = await e.assemble(input(at(end(6)), { conversationId: "c" }));
    expect(ahead.parts.filter((p) => p.kind === "history")).toHaveLength(4);
    // A whole-book stamp enters only a whole boundary.
    const whole = stampOf(at(end(6), "whole"));
    const L = layer();
    expect(L.containsStamp(at(end(6)), whole)).toBe(false);
    expect(L.containsStamp(at(end(2), "whole"), whole)).toBe(true);
    // Per-unit: a turn stamped with a unit that is no longer reached (after "start again") stays out (B2, B5).
    const unitAt = (seq: number, reached: string[]): Boundary =>
      at(end(seq), "follow", { policy: "per-unit", reachedUnits: reached });
    const s1Turn = stampOf(unitAt(7, ["s1"]));
    expect(s1Turn[0]!.unitIds).toContain("s1");
    expect(L.containsStamp(unitAt(8, ["s2"]), s1Turn)).toBe(false);
    expect(L.containsStamp(unitAt(8, ["s1", "s2"]), s1Turn)).toBe(true);
    // Another content version is never contained.
    expect(L.containsStamp(at(end(6)), [{ ...early[0]!, contentVersion: "cv-old" }])).toBe(false);
  });

  it("never brings back history from another reading pass, even on the same page (SYNC-25a, B5)", async () => {
    const inA = at(end(4), "follow", { passId: "pass-a" });
    const inB = at(end(4), "follow", { passId: "pass-b" });
    const turns: HistoryTurn[] = [
      { id: "1", speaker: "user", text: "ASKED IN PASS A", stamp: stampOf(inA) },
      {
        id: "2",
        speaker: "user",
        text: "ASKED BEFORE READING",
        stamp: stampOf(at(end(0), "follow", { passId: null })),
      },
    ];
    expect(stampOf(inA)[0]!.passId).toBe("pass-a");
    const L = layer();
    expect(L.containsStamp(inA, turns[0]!.stamp)).toBe(true);
    expect(L.containsStamp(inB, turns[0]!.stamp)).toBe(false);
    const a = await new Assembler({ bounded: L, history: () => turns }).assemble(input(inB, { conversationId: "c" }));
    expect(a.parts.filter((p) => p.kind === "history").map((p) => p.text)).toEqual(["ASKED BEFORE READING"]);
  });

  it("serves persona snapshots and facts for the voice, latest in bounds (CONV-5, BND-38)", async () => {
    const k: VoiceInput = {
      id: "entity:book-1:k",
      identity: "character",
      stance: "default",
      persona: { snapshots: [{ kind: "dossier", subjectId: "k", required: true }], facts: [{ entityIds: ["k"] }] },
    };
    const a = await new Assembler({ bounded: layer() }).assemble(input(at(end(4)), { voice: k }));
    const persona = a.parts.find((p) => p.text.startsWith(headers.persona))!.text;
    expect(persona).toContain("traveller with a lantern");
    expect(persona).toContain("carries a lantern");
    expect(persona).not.toContain("finds the ferryman");
    // A required snapshot that is not in bounds yet.
    await expect(new Assembler({ bounded: layer() }).assemble(input(at(P(1, 5)), { voice: k }))).rejects.toMatchObject({
      code: "voice-unavailable",
    });
  });

  it("drops items with a future term and reports them by id (context lint, BND-29)", async () => {
    const a = await new Assembler({ bounded: layer() }).assemble(
      input(at(end(4)), { question: "What about Kelmora?" }),
    );
    expect(textOf(a)).toContain("carries a lantern");
    expect(textOf(a)).not.toContain("Morvane");
    expect(a.trace.lint.map((x) => x.id)).toEqual(["fact:f-defect"]);
  });

  it("applies a horizon that only narrows (B10, BND-I4)", async () => {
    const e = new Assembler({ bounded: layer() });
    const full = await e.assemble(input(at(end(4)), { question: "What about Kelmora and the ferry?" }));
    const narrowed = await e.assemble(
      input(at(end(4)), {
        question: "What about Kelmora and the ferry?",
        voice: { ...bookVoice, horizon: { id: "no-facts", keep: (c) => c.kind !== "fact" } },
      }),
    );
    expect(narrowed.trace.horizon).toEqual({ id: "no-facts", removed: 3 });
    const ids = (x: typeof full): string[] => x.trace.layers.flatMap((l) => l.items.map((i) => i.id));
    for (const id of ids(narrowed)) if (id.startsWith("fact:")) expect(ids(full)).toContain(id);
    expect(ids(narrowed).some((i) => i.startsWith("fact:"))).toBe(false);
  });

  it("merges overlapping retrieval into one excerpt (retrieve, deduplicate, then allocate, BND-35)", async () => {
    const passages: PassageSearch = async (_b, _q, _k, within) => {
      const hits = [{ passageId: "p1", sectionId: "sec-1", startSeq: 1, endSeq: 3, score: 0.9 }].filter(within);
      return { status: "ok", contentVersion: "cv-1", hits };
    };
    const a = await new Assembler({ bounded: layer(passages) }).assemble(input(at(end(4)), { recipe: searched }));
    const seqs = a.excerpts.flatMap((x) => x.blockIds);
    expect(new Set(seqs).size).toBe(seqs.length);
    const grounding = a.trace.layers[3]!.items;
    expect(grounding.some((i) => i.sources?.includes("vector") && i.sources.includes("lexical"))).toBe(true);
  });

  it("degrades visibly below the searchable tier (BND-39)", async () => {
    const a = await new Assembler({ bounded: layer(), searchable: () => false }).assemble(input(at(end(4))));
    expect(a.trace.degraded).toContain("lexical-only:book-1");
    expect(a.excerpts.length).toBeGreaterThan(0);
  });

  it("sizes the budget per turn: what is in bounds, user limit, refusal (BND-37, RL3)", async () => {
    const e = new Assembler({ bounded: layer() });
    const early = await e.assemble(input(at(end(1))));
    const later = await e.assemble(input(at(end(6))));
    expect(early.trace.budget.inBoundsTokens).toBeLessThan(later.trace.budget.inBoundsTokens);
    const capped = await e.assemble(input(at(end(4)), { userMaxInputTokens: 100 }));
    expect(capped.trace.budget.budget).toBe(100);
    expect(capped.trace.budget.used).toBeLessThanOrEqual(100);
    await expect(e.assemble(input(at(end(4)), { userMaxInputTokens: 5 }))).rejects.toMatchObject({
      code: "budget-refused",
    });
    expect(["moment", "detail", "broad", "chat", "default"]).toContain(later.trace.budget.kind);
  });

  it("refuses a question that cannot fit before it searches, which would send it to a model (RL3)", async () => {
    let searches = 0;
    const passages: PassageSearch = () => {
      searches++;
      return Promise.resolve({ status: "ok", contentVersion: "cv-1", hits: [] });
    };
    const e = new Assembler({ bounded: layer(passages) });
    await expect(e.assemble(input(at(end(6)), { userMaxInputTokens: 5, recipe: searched }))).rejects.toMatchObject({
      code: "budget-refused",
    });
    expect(searches).toBe(0);
  });

  it("counts with the provider when it can, cached by content hash (BND-36)", async () => {
    let calls = 0;
    const e = new Assembler({
      bounded: layer(),
      count: {
        model: () => "m1",
        fn: (t) => {
          calls++;
          return { tokens: Math.ceil(t.length / 4), exact: true };
        },
        method: "provider",
      },
      window: () => ({ contextWindow: 2000, maxOutput: 500 }),
    });
    const a = await e.assemble(input(at(end(4))));
    expect(a.trace.budget.tokenizer).toBe("provider");
    expect(a.trace.budget.window).toBe(1500);
    expect(a.trace.budget.windowSource).toBe("model");
    const before = calls;
    await e.assemble(input(at(end(4))));
    expect(calls).toBe(before);
    const est = await new Assembler({ bounded: layer() }).assemble(input(at(end(4))));
    expect(est.trace.budget.tokenizer).toBe("estimate");
  });
});

describe("question kinds (BND-37, OD-4)", { tags: ["unit"] }, () => {
  it("classifies by nearest centroid of labelled examples, not keywords", () => {
    expect(classifyTrigram("Summarise everything that has happened so far.").kind).toBe("broad");
    expect(classifyTrigram("Thanks!").kind).toBe("chat");
    expect(classifyTrigram("").kind).toBe("default");
  });

  it("uses an embedder when given one, and falls back when it fails", async () => {
    const embed = async (texts: string[]) => ({
      spaceId: "s",
      vectors: texts.map((t) => Float32Array.from([t.includes("?") ? 1 : 0, t.length > 25 ? 1 : 0, 1])),
    });
    const r = await new KindClassifier(embed).classify("A question?");
    expect(r.method).toBe("embedding");
    const failing = new KindClassifier(async () => {
      throw new Error("no model");
    });
    expect((await failing.classify("Thanks!")).method).toBe("trigram");
  });
});

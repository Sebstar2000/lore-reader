// SPDX-License-Identifier: AGPL-3.0-only
// What a turn searches with, and how much it sends (BND-33, BND-35, BND-37): follow-ups search with the
// exchange before them, only where that exchange is inside the boundary; everything read is sent when it
// fits; earlier recaps and facts compete by how near they are to the question.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { turnScope } from "../ai/types.ts";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import type { Horizon } from "../boundary/horizon.ts";
import type { FactItem, KnowledgeSource, SnapshotItem } from "../boundary/knowledge.ts";
import { BoundedData, stampOf, type PassageSearch } from "../boundary/layer.ts";
import { tinyView } from "../boundary/testing.ts";
import type { TextView } from "../boundary/view.ts";
import { Assembler, headers, type Evidence, type AssembleInput, type Assembly, type HistoryTurn } from "./assemble.ts";
import { recipes } from "./recipes.ts";

const filler = "slowly the grey barge drifted past reeds and quiet farms ".repeat(14).trim();
/** Chapters of ten paragraphs that share no word with any question, but for the ones written over. */
const book = (chapters: number, over: Record<number, string> = {}): TextView =>
  tinyView(
    Array.from({ length: chapters }, (_, c) => ({
      title: `Chapter ${c + 1}`,
      paras: Array.from({ length: 10 }, (_, p) => over[c * 10 + p] ?? `Paragraph ${c * 10 + p}: ${filler}`),
    })),
    "book-1",
  );
const long = book(12, { 12: "The cooper broke the lantern in a rage.", 47: "The miller mended the clock at dawn." });
const none: KnowledgeSource = { entities: () => [], aliases: () => [], facts: () => [], snapshots: () => [] };

interface Setup {
  view?: TextView;
  knowledge?: KnowledgeSource;
  /** Records what is searched for; finds nothing. */
  queries?: string[];
  window?: { contextWindow: number; maxOutput: number };
}
function setup(s: Setup = {}): {
  bounded: BoundedData;
  at: (seq: number) => Boundary;
  engine: (h?: HistoryTurn[]) => Assembler;
} {
  const view = s.view ?? long;
  const passages: PassageSearch = (_id, query) => {
    s.queries?.push(query);
    return Promise.resolve({ status: "ok", contentVersion: view.contentVersion, hits: [] });
  };
  const bounded = new BoundedData({
    view: () => view,
    knowledge: s.knowledge ?? none,
    terms: () => [],
    exemptions: () => new Set(),
    reveals: () => [],
    passages,
  });
  const at = (seq: number): Boundary => {
    const p = view.blockEnd(seq);
    return computeBoundary({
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
          storedRange: { start: p, end: p },
          hint: null,
          reachedUnits: [],
          toleranceChars: 0,
        },
      ],
    });
  };
  const engine = (h?: HistoryTurn[]): Assembler =>
    new Assembler({ bounded, ...(h ? { history: () => h } : {}), ...(s.window ? { window: () => s.window! } : {}) });
  return { bounded, at, engine };
}
const input = (boundary: Boundary, question: string, over: Partial<AssembleInput> = {}): AssembleInput => ({
  voice: { id: "book:book-1", identity: "book", stance: "conversation", persona: { snapshots: [], facts: [] } },
  rules: { text: "Rules.", templates: [] },
  boundary,
  question,
  conversationId: "c",
  recipe: recipes.chat,
  ...over,
});
/** A book too long to send whole is searched instead. */
const searched = { ...recipes.chat, budget: { ...recipes.chat.budget, whole: 0 } };
/** A reply that rested on these runs of blocks. */
const rested = (...runs: [number, number][]): Evidence => ({
  blocks: [{ bookId: "book-1", contentVersion: long.contentVersion, runs }],
  facts: [],
  snapshots: [],
});
const shown = (a: Assembly): number[] => a.excerpts.map((x) => x.start.seq);
const turn = (
  id: string,
  speaker: "user" | "assistant",
  text: string,
  at: Boundary,
  cited?: HistoryTurn["cited"],
): HistoryTurn => ({ id, speaker, text, stamp: stampOf(at), ...(cited ? { cited } : {}) });
const cite = (seq: number, view = long): NonNullable<HistoryTurn["cited"]>[number] => ({
  bookId: "book-1",
  contentVersion: view.contentVersion,
  start: { seq, offset: 0 },
  end: view.blockEnd(seq),
});

describe("follow-up questions (BND-35)", { tags: ["unit"] }, () => {
  it("searches with the exchange before, and with the question alone", async () => {
    const queries: string[] = [];
    const s = setup({ queries });
    const b = s.at(110);
    const h = [turn("1", "user", "What did the cooper break?", b), turn("2", "assistant", "A lamp of some kind.", b)];
    const a = await s.engine(h).assemble(input(b, "Why did he do that?"));
    expect(queries[0]).toBe("Why did he do that?");
    expect(queries.slice(1).every((q) => q.includes("What did the cooper break?") && q.includes("Why did he"))).toBe(
      true,
    );
    expect(queries.some((q) => q.includes("A lamp of some kind."))).toBe(true);
    expect(shown(a)).toContain(12);
    // Told to the turn before the first search, so that they are embedded together (AI-20).
    const scope = turnScope();
    await s.engine(h).assemble(input(b, "Why did he do that?", { turn: scope }));
    expect(scope.queries).toEqual(queries.slice(0, 3));
    // Alone, the same words find nothing.
    expect(shown(await s.engine().assemble(input(b, "Why did he do that?")))).not.toContain(12);
  });

  it("follows the exchange before a question that is asked again, not its own rejected answer", async () => {
    const queries: string[] = [];
    const s = setup({ queries });
    const b = s.at(110);
    const h = [
      turn("1", "user", "What did the cooper break?", b),
      turn("2", "assistant", "A lamp of some kind.", b),
      turn("3", "user", "Why did he do that?", b),
      turn("4", "assistant", "They drifted on [1].", b, [cite(30)]),
    ];
    const got = shown(await s.engine(h).assemble(input(b, "Why did he do that?", { askedIn: "3" })));
    expect(queries.some((q) => q.includes("What did the cooper break?"))).toBe(true);
    expect(queries.some((q) => q.includes("drifted"))).toBe(false);
    expect(got).toContain(12);
    expect(got).not.toContain(30);
  });

  it("sends the model neither the question twice nor the answer being replaced", async () => {
    const s = setup();
    const b = s.at(110);
    const h = [
      turn("1", "user", "What did the cooper break?", b),
      turn("2", "assistant", "A lamp of some kind.", b),
      turn("3", "user", "Why did he do that?", b),
      turn("4", "assistant", "They drifted on [1].", b),
    ];
    const a = await s.engine(h).assemble(input(b, "Why did he do that?", { askedIn: "3" }));
    expect(a.parts.filter((p) => p.kind === "history").map((p) => p.text)).toEqual([
      "What did the cooper break?",
      "A lamp of some kind.",
    ]);
    // A draft to go on with is counted, and is the caller's to send.
    const draft = { text: "It was in a rage that ".repeat(20) };
    const more = await s.engine(h).assemble(input(b, "Why did he do that?", { askedIn: "3", draft, recipe: searched }));
    expect(more.parts.map((p) => p.text).join()).not.toContain(draft.text);
    await expect(
      s.engine(h).assemble(input(b, "Why?", { askedIn: "3", draft, userMaxInputTokens: 60 })),
    ).rejects.toMatchObject({ code: "budget-refused" });
  });

  it("leaves room in the search for the question after a very long one", async () => {
    const queries: string[] = [];
    const s = setup({ queries });
    const b = s.at(110);
    const h = [turn("1", "user", "so ".repeat(1_300), b), turn("2", "assistant", "yes ".repeat(900), b)];
    await s.engine(h).assemble(input(b, "Why did the cooper do that?"));
    expect(queries).toHaveLength(3);
    for (const q of queries) {
      expect(q).toContain("Why did the cooper do that?");
      expect(q.length).toBeLessThan(1_000);
    }
  });

  it("starts from what the last answer cited and the text either side of it", async () => {
    const s = setup();
    const b = s.at(110);
    const h = [turn("1", "user", "And then?", b), turn("2", "assistant", "They drifted on [1].", b, [cite(30)])];
    const got = shown(await s.engine(h).assemble(input(b, "And after that?")));
    for (const seq of [29, 30, 31]) expect(got).toContain(seq);
    // A citation into another edition of the book says nothing about this one.
    const old = [h[0]!, { ...h[1]!, cited: [{ ...cite(30), contentVersion: "cv-old" }] }];
    expect(shown(await s.engine(old).assemble(input(b, "And after that?")))).not.toContain(30);
  });

  it("never searches with an exchange from past where the reader is now (B5)", async () => {
    const queries: string[] = [];
    const s = setup({ queries });
    const later = s.at(110);
    const h = [
      turn("1", "user", "What did the miller mend?", later),
      turn("2", "assistant", "The clock.", later, [cite(47)]),
    ];
    const a = await s.engine(h).assemble(input(s.at(40), "Why did he do that?", { recipe: searched }));
    expect(queries).toEqual(["Why did he do that?"]);
    expect(Math.max(...shown(a))).toBeLessThanOrEqual(40);
  });

  it("keeps what the last answer cited inside what the voice knows (B10)", async () => {
    const s = setup();
    const b = s.at(110);
    const horizon: Horizon = { id: "h", keep: (c) => c.kind === "turn" || !!c.seqs?.every((q) => q !== 30) };
    const h = [
      turn("1", "user", "And then?", b),
      { ...turn("2", "assistant", "They drifted on [1].", b, [cite(30)]), evidence: rested([29, 29]) },
    ];
    const got = shown(
      await s.engine(h).assemble(input(b, "And after?", { voice: { ...input(b, "").voice, horizon } })),
    );
    expect(got).toContain(29);
    expect(got).not.toContain(30);
  });
});

describe("earlier replies of a voice with a horizon (B10)", { tags: ["unit"] }, () => {
  const denied = "the lost ring lay under the mill";
  const horizon: Horizon = { id: "h", keep: (c) => c.kind === "turn" || !!c.seqs?.every((q) => q !== 30) };
  const run = async (evidence: Evidence | null, over: Partial<AssembleInput> = {}): Promise<string> => {
    const queries: string[] = [];
    const s = setup({ queries });
    const b = s.at(110);
    const h = [turn("1", "user", "And then?", b), { ...turn("2", "assistant", `I saw that ${denied}.`, b), evidence }];
    const scope = turnScope();
    const voice = { ...input(b, "").voice, horizon };
    const a = await s.engine(h).assemble(input(b, "And after?", { voice, turn: scope, ...over }));
    return [...queries, ...(scope.queries ?? []), ...a.parts.map((p) => p.text)].join("\n");
  };

  it("leaves out, of the search and of the prompt, one that rested on what the voice no longer knows", async () => {
    expect(await run(rested([28, 29]))).toContain(denied);
    expect(await run(rested([28, 31]))).not.toContain(denied);
    // A reply from before this was kept, and one about another edition, cannot be checked.
    expect(await run(null)).not.toContain(denied);
    const other = rested([28, 29]);
    other.blocks[0]!.contentVersion = "cv-old";
    expect(await run(other)).not.toContain(denied);
  });

  it("refuses to go on with a draft that did", async () => {
    await expect(run(null, { draft: { text: "I saw", evidence: rested([30, 30]) } })).rejects.toMatchObject({
      code: "draft-outdated",
    });
    await expect(run(null, { draft: { text: "I saw", evidence: rested([29, 29]) } })).resolves.toBeTypeOf("string");
  });

  it("knows a summary rewritten under the same id for another one", async () => {
    let text = "She has the key.";
    const snapshots = (): SnapshotItem[] => [
      {
        id: "s1",
        kind: "state",
        subjectId: "e1",
        scopeKind: "book",
        asOf: long.blockEnd(20),
        text,
        citations: [],
      } as unknown as SnapshotItem,
    ];
    const s = setup({ knowledge: { ...none, snapshots } });
    const b = s.at(110);
    const persona = { snapshots: [{ kind: "state", subjectId: "e1" }], facts: [] };
    const voice = { ...input(b, "").voice, persona, horizon: { id: "h", keep: () => true } };
    const first = await s.engine([]).assemble(input(b, "And then?", { voice }));
    expect(first.evidence!.snapshots).toHaveLength(1);
    const h = [turn("1", "user", "And then?", b), { ...turn("2", "assistant", denied, b), evidence: first.evidence }];
    const next = async (): Promise<string> =>
      (await s.engine(h).assemble(input(b, "And after?", { voice }))).parts.map((p) => p.text).join("\n");
    expect(await next()).toContain(denied);
    expect(s.engine().stillHolds(b, voice, first)).toBe(true);
    text = "She never had the key.";
    expect(await next()).not.toContain(denied);
    expect(s.engine().stillHolds(b, voice, first)).toBe(false);
  });

  it("says what each reply rests on, with what the replies it was shown rested on", async () => {
    const s = setup();
    const b = s.at(110);
    const h = [turn("1", "user", "And then?", b), { ...turn("2", "assistant", "So.", b), evidence: rested([2, 3]) }];
    const voice = { ...input(b, "").voice, horizon };
    const a = await s.engine(h).assemble(input(b, "And after?", { voice }));
    const seqs = a.evidence!.blocks.flatMap((x) =>
      x.runs.flatMap(([p, q]) => long.blocks.slice(p, q + 1).map((_, i) => p + i)),
    );
    expect(new Set(seqs)).toEqual(new Set([2, 3, ...shown(a)]));
    expect((await s.engine(h).assemble(input(b, "And after?"))).evidence).toBeNull();
  });
});

describe("how much is sent (BND-37)", { tags: ["unit"] }, () => {
  it("loses nothing of it, however long the last paragraph is", async () => {
    const last = `Opening marker. ${filler} `.repeat(14).trim();
    const s = setup({ view: book(1, { 9: last }) });
    const b = s.at(9);
    const open = await s.engine().assemble(input(b, "Who is it?"));
    const used = open.trace.budget.used;
    // From just enough room upwards it is all there; it never says so when it is not.
    for (const room of [used + 1_500, used + 1_900, used + 4_000]) {
      const a = await s.engine().assemble(input(b, "Who is it?", { userMaxInputTokens: room }));
      const text = a.excerpts.find((x) => x.start.seq === 9)!;
      if (a.trace.budget.whole) expect(text).toMatchObject({ start: { seq: 9, offset: 0 }, text: last });
      expect(a.trace.budget.used).toBeLessThanOrEqual(room);
    }
    expect(
      (await s.engine().assemble(input(b, "Who is it?", { userMaxInputTokens: used + 4_000 }))).trace.budget.whole,
    ).toBe(true);
  });

  it("keeps the rest of a paragraph the reader selected a word of", async () => {
    const s = setup({ view: book(1, { 5: "Before it the lantern after it." }) });
    const a = await s.engine().assemble(
      input(s.at(9), "What is this?", {
        selection: { bookId: "book-1", start: { seq: 5, offset: 14 }, end: { seq: 5, offset: 21 } },
      }),
    );
    expect(a.parts.at(-1)!.text).toContain('"lantern"');
    expect(a.excerpts.find((x) => x.start.seq === 5)!.text).toBe("Before it the lantern after it.");
  });

  it("sends a small part in a long book all it knows, and searches for nothing", async () => {
    const queries: string[] = [];
    const s = setup({ view: book(42), queries });
    const b = s.at(419);
    const mine = Array.from({ length: 18 }, (_, i) => i * 20);
    const horizon: Horizon = { id: "h", keep: (c) => !!c.seqs?.every((q) => mine.includes(q)) };
    const scope = turnScope();
    const voice = { ...input(b, "").voice, horizon };
    const a = await s.engine().assemble(input(b, "Zebra?", { voice, turn: scope }));
    expect(a.trace.budget.whole).toBe(true);
    expect(shown(a)).toEqual(mine);
    expect(queries).toEqual([]);
    expect(scope.queries).toEqual([]);
  });

  it("never sends all of it when the instance says so", async () => {
    const s = setup({ view: book(3) });
    // More than a selection's worth is sent whole only where the instance asks for it.
    const more = setup({ view: book(10) });
    const ask = input(more.at(99), "Who is it?");
    const sent = async (d: { wholeText?: () => number }): Promise<Assembly["trace"]["budget"]> =>
      (
        await new Assembler({
          bounded: more.bounded,
          window: () => ({ contextWindow: 200_000, maxOutput: 800 }),
          ...d,
        }).assemble(ask)
      ).trace.budget;
    const usual = await sent({});
    expect(usual.whole).toBe(false);
    expect(usual.used).toBeLessThanOrEqual(recipes.chat.budget.usual);
    expect((await sent({ wholeText: () => 64_000 })).whole).toBe(true);
    const a = await new Assembler({ bounded: s.bounded, wholeText: () => 0 }).assemble(input(s.at(24), "Who is it?"));
    expect(a.trace.budget.whole).toBe(false);
    expect(a.excerpts.length).toBeGreaterThan(0);
  });

  it("never gives a larger window less, from a small one up", async () => {
    const sizes = [8_799, 8_800, 8_801, 10_000, 14_000, 20_000];
    const got: number[] = [];
    for (const contextWindow of sizes) {
      const s = setup({ window: { contextWindow, maxOutput: 4_000 } });
      got.push((await s.engine().assemble(input(s.at(110), "Who is the doctor?"))).trace.budget.budget);
    }
    expect(got).toEqual([7_999, 8_000, 8_000, 8_000, 8_000, 11_520]);
  });

  it("sends everything read so far, in order and first, when it fits", async () => {
    const s = setup({ view: book(3) });
    const b = s.at(24);
    const one = await s.engine().assemble(input(b, "Who is the doctor?"));
    expect(shown(one)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(one.trace.budget.whole).toBe(true);
    expect(one.parts[1]).toMatchObject({ kind: "context", cacheable: true });
    expect(one.parts[1]!.text.startsWith(headers.whole)).toBe(true);
    // The same start for another question, so a provider's cache of it is used again; and longer, never changed,
    // when the reader has gone on.
    const two = await s.engine().assemble(input(b, "What are the main themes so far?"));
    expect(two.parts[1]!.text).toBe(one.parts[1]!.text);
    const on = await s.engine().assemble(input(s.at(26), "Who is the doctor?"));
    expect(on.parts[1]!.text.startsWith(one.parts[1]!.text)).toBe(true);
  });

  it("leaves out of it what the voice does not know (B10)", async () => {
    const s = setup({ view: book(3) });
    const b = s.at(24);
    const horizon: Horizon = { id: "h", keep: (c) => !!c.seqs?.every((q) => q < 5 || q > 9) };
    const a = await s.engine().assemble(input(b, "Who is it?", { voice: { ...input(b, "").voice, horizon } }));
    expect(a.trace.budget.whole).toBe(true);
    expect(shown(a)).toEqual([0, 1, 2, 3, 4, ...Array.from({ length: 15 }, (_, i) => i + 10)]);
  });

  it("gives a question taken for small talk as much room as any other", async () => {
    const s = setup();
    const chat = await s.engine().assemble(input(s.at(110), "Tell me more."));
    const detail = await s.engine().assemble(input(s.at(110), "Who is the doctor?"));
    expect(chat.trace.budget.kind).toBe("chat");
    expect(chat.trace.budget.budget).toBe(detail.trace.budget.budget);
  });

  it("does not fill a small model's window", async () => {
    for (const [contextWindow, most] of [
      [32_000, 0.6 * 32_000],
      [8_192, 8_192 - 800],
    ] as const) {
      const s = setup({ window: { contextWindow, maxOutput: 4_000 } });
      const a = await s.engine().assemble(input(s.at(110), "Who is the doctor?"));
      expect(a.trace.budget.budget).toBeLessThanOrEqual(most);
      expect(a.trace.budget.used).toBeLessThanOrEqual(a.trace.budget.budget);
    }
  });
});

describe("recaps and facts (BND-35)", { tags: ["unit"] }, () => {
  const end = (seq: number): Point => long.blockEnd(seq);
  const recap = (chapter: number, text: string): SnapshotItem => ({
    id: `r${chapter}`,
    kind: "narrative.recap",
    subjectId: "book",
    asOf: end(chapter * 10 - 1),
    scopeKind: "book",
    text,
    citations: [{ start: { seq: chapter * 10 - 5, offset: 0 }, end: end(chapter * 10 - 5) }],
  });
  const fact = (id: string, seq: number, text: string): FactItem => ({
    id,
    facet: "narrative",
    type: "narrative.event",
    entities: [],
    learnedAt: end(seq),
    citations: [{ start: { seq, offset: 0 }, end: end(seq) }],
    scope: "bounded",
    provenance: "text",
    payload: {},
    text,
  });
  const knowledge: KnowledgeSource = {
    ...none,
    facts: () => [
      fact("old", 3, "The ferryman sold his boat to a widow."),
      ...Array.from({ length: 40 }, (_, i) => fact(`f${i}`, 20 + i, `Someone crossed the bridge number ${i}.`)),
      fact("future", 115, "The ferryman bought the boat again."),
    ],
    snapshots: () => [
      recap(2, "RECAP-2 a widow buys the boat"),
      ...[3, 4, 5, 6, 7, 8, 9].map((c) => recap(c, `RECAP-${c} travellers cross the hills`)),
      recap(12, "RECAP-12 the flood"),
    ],
  };
  const s = setup({ knowledge });
  const b = s.at(95);
  const voice = {
    ...input(b, "").voice,
    persona: { snapshots: [{ kind: "narrative.recap", subjectId: "book" }], facts: [] },
  };
  const recaps = (a: Assembly): string[] =>
    [
      ...a.parts
        .map((p) => p.text)
        .join("\n")
        .matchAll(/RECAP-(\d+)/g),
    ].map((m) => m[1]!);

  it("gives a broad question every recap on the way, in order, and none from further on", async () => {
    const a = await s.engine().assemble(input(b, "What are the main themes so far?", { voice }));
    expect(a.trace.budget.kind).toBe("broad");
    // The latest is what the voice knows; the earlier ones follow in the order of the story.
    expect(recaps(a)).toEqual(["9", "2", "3", "4", "5", "6", "7", "8"]);
  });

  it("gives any other the ones that bear on it, and the text they rest on", async () => {
    const a = await s.engine().assemble(input(b, "Who bought it from the widow?", { voice }));
    expect(recaps(a)).toEqual(["9", "2"]);
    expect(shown(a)).toContain(15);
  });

  it("takes the fact nearest the question, however early, and none from further on", async () => {
    const a = await s.engine().assemble(input(b, "What did the ferryman do with his boat?", { voice }));
    const facts = a.trace.layers[3]!.items.filter((x) => x.kind === "fact").map((x) => x.id);
    expect(facts).toEqual(["fact:old"]);
  });
});

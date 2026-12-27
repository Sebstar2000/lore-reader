// SPDX-License-Identifier: AGPL-3.0-only
// What M22 adds to context assembly: facts chosen by the question, one unit's summary instead of every
// unit's, "ask about this essay" as a hint and as a scope (philosophy-and-essays §4.1 part 5), and the
// signal that the question's words are nowhere in bounds (G5, CONV-39).
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type Boundary, type BoundaryMode } from "../boundary/core.ts";
import type { FactItem, KnowledgeSource, SnapshotItem } from "../boundary/knowledge.ts";
import { BoundedData, stampOf } from "../boundary/layer.ts";
import { tinyView } from "../boundary/testing.ts";
import {
  Assembler,
  type AssembleInput,
  type Assembly,
  type HistorySource,
  type HistoryTurn,
  type PersonaPlan,
} from "./assemble.ts";
import { recipes } from "./recipes.ts";
import { relevance } from "./relevance.ts";

const essay = (id: string, about: string): { title: string; paras: string[]; units: string[] } => ({
  title: id,
  paras: [`${about} begins with a judgement.`, `A second thought on ${about}.`, `So ${about} ends in assent.`],
  units: [id, id, id],
});
const view = tinyView([
  { title: "Introduction", counts: false, paras: ["The translator thinks pleasure is the only good."] },
  essay("grief", "Grief"),
  essay("anger", "Anger"),
  essay("wealth", "Wealth"),
  ...Array.from({ length: 12 }, (_, i) => essay(`other-${i}`, `Topic${i}`)),
]);
const end = (seq: number): Point => view.blockEnd(seq);
const last = view.blocks.length - 1;

const claim = (id: string, seq: number, text: string): FactItem => ({
  id,
  facet: "ideas",
  type: "ideas.claim",
  entities: [],
  learnedAt: end(seq),
  citations: [{ start: { seq, offset: 0 }, end: end(seq) }],
  scope: "bounded",
  provenance: "text",
  payload: { text },
});
const state = (id: string, seq: number, unitId?: string): SnapshotItem => ({
  id,
  kind: "ideas.argument-state",
  subjectId: "book",
  asOf: end(seq),
  scopeKind: unitId ? "unit" : "book",
  ...(unitId ? { unitId } : {}),
  text: `state of ${unitId ?? "the book"}`,
  citations: [{ start: { seq: unitId ? seq - 2 : 1, offset: 0 }, end: end(seq) }],
});
const knowledge: KnowledgeSource = {
  entities: () => [],
  aliases: () => [],
  facts: () => [
    claim("c-anger", 4, "View of the author: anger is a judgement we can withhold."),
    claim("c-grief", 1, "View of the author: grief passes."),
    ...Array.from({ length: 30 }, (_, i) => claim(`c-${i}`, 10 + i, `View of the author: matter ${i}.`)),
  ],
  snapshots: () => [state("s-book", last), state("s-grief", 3, "grief"), state("s-anger", 6, "anger")],
};
const bounded = new BoundedData({
  view: () => view,
  knowledge,
  terms: () => [],
  exemptions: () => new Set(),
  reveals: () => [],
});

function at(mode: BoundaryMode = "follow", policy: "open" | "per-unit" = "open", reached: string[] = []): Boundary {
  const p = end(last);
  return computeBoundary({
    userId: "u",
    mode,
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy,
        frontier: p,
        position: p,
        storedRange: { start: p, end: p },
        hint: null,
        reachedUnits: reached,
        toleranceChars: 0,
      },
    ],
  });
}

const persona: PersonaPlan = {
  snapshots: [{ kind: "ideas.argument-state", subjectId: "book" }],
  facts: [{ facet: "ideas", match: "question" }],
  absentWords: true,
};
const ask = (
  question: string,
  over: Partial<AssembleInput> = {},
  history?: HistorySource,
  data = bounded,
): Promise<Assembly> =>
  new Assembler({ bounded: data, ...(history ? { history } : {}) }).assemble({
    voice: { id: "book:book-1", identity: "book", stance: "conversation", persona },
    rules: { text: "Rules.", templates: [] },
    boundary: at(),
    question,
    recipe: recipes.chat,
    ...over,
  });
const ids = (a: Assembly): string[] => a.trace.layers.flatMap((l) => l.items.map((x) => x.id));
const text = (a: Assembly): string => a.parts.map((p) => p.text).join("\n");

describe("persona facts that match the question", { tags: ["unit"] }, () => {
  it("takes the claims the question is about, however early, and none that share no word with it", async () => {
    const a = await ask("Should I give in to anger?");
    expect(ids(a).filter((x) => x.startsWith("fact:"))).toEqual(["fact:c-anger"]);
  });

  it("scores a rare shared word above a common one, and inflections as the same word", () => {
    const [a, b, c] = relevance("Does the author judge grief?", ["judgements judged", "grief and judgement", "wealth"]);
    expect(b).toBeGreaterThan(a!);
    expect(a).toBeGreaterThan(0);
    expect(c).toBe(0);
  });
});

describe("unit focus: ask about this essay (philosophy-and-essays §4.1)", { tags: ["unit"] }, () => {
  const focus = { bookId: "book-1", unitId: "anger" };
  const blocksOf = (a: Assembly): string[] => a.excerpts.map((x) => view.blocks[x.start.seq]!.unitId ?? "");

  it("prefers the focused unit's passages without leaving the others out", async () => {
    const q = "How does it begin?";
    const a = await ask(q, { unitFocus: focus });
    const scores = a.trace.layers[3]!.items.filter((x) => x.kind === "excerpt").sort((x, y) => y.score - x.score);
    const best = scores.slice(0, 3).map((x) => view.blocks[x.citations[0]!.start.seq]!.unitId);
    expect(best).toEqual(["anger", "anger", "anger"]);
    expect(blocksOf(a).some((u) => u !== "anger")).toBe(true);
    // Without the focus, the page on screen comes first, and it is in another essay.
    const plain = (await ask(q)).trace.layers[3]!.items.filter((x) => x.kind === "excerpt");
    const top = plain.sort((x, y) => y.score - x.score)[0]!;
    expect(view.blocks[top.citations[0]!.start.seq]!.unitId).not.toBe("anger");
  });

  it("answers from nothing but the unit when it is the whole scope", async () => {
    const a = await ask("What of grief and anger?", { unitFocus: { ...focus, only: true } });
    expect(new Set(blocksOf(a))).toEqual(new Set(["anger"]));
    expect(ids(a)).toContain("snapshot:s-anger");
    expect(ids(a)).not.toContain("snapshot:s-book");
    for (const c of a.citationMap) expect(view.blocks[c.start.seq]!.unitId).toBe("anger");
  });

  it("leaves out an earlier recap of the book too, even one that cites only the unit", async () => {
    // Each recap starts from the one before, so its words can tell of essays that its citations do not name.
    const recap: SnapshotItem = {
      ...state("s-early", 6),
      text: "Grief passes, and anger is a judgement.",
      citations: [{ start: { seq: 4, offset: 0 }, end: end(6) }],
    };
    const withRecap = new BoundedData({
      view: () => view,
      knowledge: { ...knowledge, snapshots: (...a) => [...knowledge.snapshots(...a), recap] },
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
    });
    const asked = async (only: boolean): Promise<string[]> =>
      ids(await ask("What of grief and anger?", { unitFocus: { ...focus, only } }, undefined, withRecap));
    expect(await asked(false)).toContain("snapshot:s-early");
    expect(await asked(true)).not.toContain("snapshot:s-early");
  });

  it("leaves out a person's summary of the whole book, whatever it cites", async () => {
    const dossier: SnapshotItem = {
      ...state("s-dossier", 6),
      kind: "narrative.dossier",
      subjectId: "p-1",
      text: "She grieved long before.",
      citations: [{ start: { seq: 4, offset: 0 }, end: end(6) }],
    };
    const elsewhere: SnapshotItem = { ...dossier, id: "s-other", scopeKind: "unit", unitId: "grief" };
    const own: SnapshotItem = { ...dossier, id: "s-own", scopeKind: "unit", unitId: "anger" };
    const withDossier = new BoundedData({
      view: () => view,
      knowledge: {
        ...knowledge,
        entities: () => [{ id: "p-1", kind: "narrative.character", name: "Maren", firstSeen: end(4), citations: [] }],
        snapshots: () => [dossier, elsewhere, own],
      },
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
    });
    const asked = async (only: boolean): Promise<string[]> =>
      ids(
        await ask(
          "Is Maren angry?",
          {
            unitFocus: { ...focus, only },
            voice: {
              id: "book:book-1",
              identity: "book",
              stance: "conversation",
              persona: { snapshots: [], facts: [], namedSnapshots: ["narrative.dossier"] },
            },
          },
          undefined,
          withDossier,
        ),
      ).filter((x) => x.startsWith("snapshot:"));
    expect(await asked(false)).toContain("snapshot:s-dossier");
    expect(await asked(true)).toEqual(["snapshot:s-own"]);
  });

  it("refuses a scope the reader has not reached, and serves the boundary, never the hint", async () => {
    const boundary = at("follow", "per-unit", ["grief"]);
    await expect(ask("What is wealth?", { boundary, unitFocus: { ...focus, only: true } })).rejects.toMatchObject({
      code: "selection-outside-boundary",
    });
    const a = await ask("What is anger?", { boundary, unitFocus: focus });
    expect(text(a)).not.toContain("Anger begins");
  });

  it("keeps every layer to the unit when it is the whole scope: history and the selection too", async () => {
    const stamp = stampOf(at());
    const only = { bookId: "book-1", unitId: "anger" };
    const turns: HistoryTurn[] = [
      { id: "r1", speaker: "user", text: "Asked of everything.", stamp },
      { id: "v1", speaker: "assistant", text: "Said of everything.", stamp },
      { id: "r2", speaker: "user", text: "Asked of anger.", stamp, only },
      { id: "v2", speaker: "assistant", text: "Said of anger.", stamp, only },
      { id: "r3", speaker: "user", text: "Asked of grief.", stamp, only: { ...only, unitId: "grief" } },
    ];
    const scoped = (over: Partial<AssembleInput>): Promise<Assembly> =>
      ask("And now?", { conversationId: "c", unitFocus: { ...focus, only: true }, ...over }, () => turns);
    const said = (a: Assembly): string[] => a.parts.filter((p) => p.kind === "history").map((p) => p.text);
    expect(said(await scoped({}))).toEqual(["Asked of anger.", "Said of anger."]);
    expect(said(await scoped({ unitFocus: focus }))).toHaveLength(5);
    const pick = (seq: number) => ({ bookId: "book-1", start: { seq, offset: 0 }, end: end(seq) });
    await expect(scoped({ recipe: recipes.passage, selection: pick(1) })).rejects.toMatchObject({
      code: "selection-outside-scope",
    });
    const a = await scoped({ recipe: recipes.passage, selection: pick(4) });
    expect(a.parts.at(-1)!.text).toContain("Anger begins");
  });

  it("names the piece to a voice with a horizon only when it was there for all of it", async () => {
    const voice = (seqs: number[]): AssembleInput["voice"] => ({
      id: "book:book-1",
      identity: "character",
      stance: "conversation",
      persona: { snapshots: [], facts: [] },
      horizon: { id: "h", keep: (c) => !!c.seqs?.every((s) => seqs.includes(s)) },
    });
    const about = { unitFocus: focus, unitName: '"The Boathouse Secret"' };
    for (const seqs of [[], [4], [4, 5]])
      expect(text(await ask("What happened?", { ...about, voice: voice(seqs) }))).not.toContain("Boathouse");
    expect(text(await ask("What happened?", { ...about, voice: voice([4, 5, 6]) }))).toContain("Boathouse");
    // The reply then rests on the whole piece, even when none of its passages were sent.
    const recipe = { ...recipes.chat, layers: { ...recipes.chat.layers, grounding: false } };
    const titled = await ask("What happened?", { ...about, voice: voice([4, 5, 6]), recipe });
    expect(titled.excerpts).toEqual([]);
    expect(titled.evidence!.blocks[0]!.runs).toEqual([[4, 6]]);
  });

  it("takes outside arguments out of history for an answer from the text alone, and keeps them marked otherwise", async () => {
    const turn: HistoryTurn = {
      id: "v",
      speaker: "assistant",
      text: "The book says so. Habit misleads. Ask on.",
      stamp: stampOf(at()),
      outside: [{ from: 18, to: 33, date: "2026" }],
    };
    const said = async (outside: boolean): Promise<string | undefined> =>
      (await ask("Go on.", { conversationId: "c", outside }, () => [turn])).parts.find((p) => p.kind === "history")
        ?.text;
    expect(await said(false)).toBe("The book says so.  Ask on.");
    expect(await said(true)).toBe('The book says so. <outside date="2026">Habit misleads.</outside> Ask on.');
  });

  it("brings the book's summary once, not one for every unit", async () => {
    expect(ids(await ask("What is wealth?")).filter((x) => x.startsWith("snapshot:"))).toEqual(["snapshot:s-book"]);
    const focused = ids(await ask("What is it about?", { unitFocus: focus })).filter((x) => x.startsWith("snapshot:"));
    expect(focused.sort()).toEqual(["snapshot:s-anger", "snapshot:s-book"]);
  });
});

describe("silence (G5, CONV-39)", { tags: ["unit"] }, () => {
  it("names the question's words that occur nowhere in bounds, and says nothing when there are none", async () => {
    expect(text(await ask("What do you make of smartphones and anger?"))).toContain(
      "are not the text's own (it may still speak of the matter in other words; look at the passages first): make, smartphones.",
    );
    expect(text(await ask("What of anger and judgements?"))).not.toContain("Words of the question");
  });

  it("marks a selected note as not the author's own text (PHIL-I1)", async () => {
    const a = await ask("Do you agree?", {
      recipe: recipes.passage,
      selection: { bookId: "book-1", start: { seq: 0, offset: 0 }, end: end(0) },
    });
    expect(a.parts.at(-1)!.text).toContain("not the author's own text");
  });
});

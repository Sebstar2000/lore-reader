// SPDX-License-Identifier: AGPL-3.0-only
// Which passages reach the model in a long book (BND-35, BND-37): a passage from an early chapter that the
// search ranks well below the top still has room, and the page on screen keeps its place beside it.
import { describe, expect, it } from "vitest";
import { computeBoundary } from "../boundary/core.ts";
import { BoundedData, type PassageSearch } from "../boundary/layer.ts";
import { tinyView } from "../boundary/testing.ts";
import type { TextView } from "../boundary/view.ts";
import { Assembler, type AssembleInput, type Assembly } from "./assemble.ts";
import type { QuestionKind } from "./kinds.ts";
import { recipes } from "./recipes.ts";

/** The reader's place: the last paragraph. */
const last = 99;
const filler = (words: number): string =>
  "slowly the grey barge drifted past reeds and quiet farms ".repeat(words / 10).trim();
/** Ten chapters of ten paragraphs. None shares a word with the questions, so only the vector search and the page
 * on screen can bring one in. */
const book = (bookId = "book-1", lastWords = 140): TextView =>
  tinyView(
    Array.from({ length: 10 }, (_, c) => ({
      title: `Chapter ${c + 1}`,
      paras: Array.from(
        { length: 10 },
        (_, p) => `Paragraph ${c}-${p}: ${filler(c * 10 + p === last ? lastWords : 140)}`,
      ),
    })),
    bookId,
  );
async function ask(
  question: string,
  kind: QuestionKind,
  views: TextView[] = [book()],
  over: Partial<AssembleInput> = {},
): Promise<Assembly> {
  const of = (id: string): TextView => views.find((v) => v.bookId === id)!;
  /** Ranks a book's paragraphs from the start: the paragraph at `seq` is hit number `seq`, best first. */
  const passages: PassageSearch = (id, _query, k) =>
    Promise.resolve({
      status: "ok",
      contentVersion: of(id).contentVersion,
      hits: Array.from({ length: k }, (_, i) => ({
        passageId: `${id}-${i}`,
        sectionId: "s",
        startSeq: i,
        endSeq: i,
        score: 1 - i / 1000,
      })),
    });
  const bounded = new BoundedData({
    view: of,
    knowledge: { entities: () => [], aliases: () => [], facts: () => [], snapshots: () => [] },
    terms: () => [],
    exemptions: () => new Set(),
    reveals: () => [],
    passages,
  });
  const boundary = computeBoundary({
    userId: "u",
    mode: "follow",
    now: new Date(0),
    scope: views.length > 1 ? "set" : "book",
    members: views.map((view) => {
      const end = view.blockEnd(last);
      return {
        view,
        policy: "progressive",
        frontier: end,
        position: end,
        storedRange: { start: end, end },
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
      };
    }),
  });
  const a = await new Assembler({ bounded }).assemble({
    voice: { id: "book:book-1", identity: "book", stance: "conversation", persona: { snapshots: [], facts: [] } },
    rules: { text: "Rules.", templates: [] },
    boundary,
    question,
    recipe: recipes.chat,
    ...over,
  });
  expect(a.trace.budget.kind).toBe(kind);
  expect(a.trace.budget.used).toBeLessThanOrEqual(a.trace.budget.budget);
  return a;
}
const shown = (a: Assembly, bookId = "book-1"): number[] =>
  a.excerpts
    .filter((x) => x.bookId === bookId)
    .flatMap((x) => Array.from({ length: x.end.seq - x.start.seq + 1 }, (_, i) => x.start.seq + i));

describe("retrieval in a long book", { tags: ["unit"] }, () => {
  it("shows an early passage the search ranks 16th (BND-37)", async () => {
    expect(shown(await ask("Who is the doctor?", "detail"))).toContain(15);
  });

  it("keeps the page on screen when the question is not taken to be about it (BND-35)", async () => {
    const got = shown(await ask("Who is the doctor?", "detail"));
    expect(got).toContain(last);
    // A place, not the whole page: the rest of the room goes to what the search found.
    expect(got).not.toContain(last - 5);
  });

  it("puts the page first when the question is about the moment", async () => {
    const got = shown(await ask("What just happened in this scene?", "moment"));
    for (let i = 0; i < 5; i++) expect(got).toContain(last - i);
  });

  it("keeps the paragraph the reader is on even when it is longer than the page's floor", async () => {
    const got = shown(await ask("Who is the doctor?", "detail", [book("book-1", 300)]));
    expect(got).toContain(last);
  });

  it("keeps each book's page in a collection, whichever the search prefers", async () => {
    const a = await ask("Who is the doctor?", "detail", [book("book-1"), book("book-2"), book("book-3")]);
    for (const id of ["book-1", "book-2", "book-3"]) expect(shown(a, id)).toContain(last);
  });

  it("puts the text around a selection before the page on screen (CONV-17)", async () => {
    const view = book();
    const a = await ask("Who is the doctor?", "detail", [view], {
      recipe: recipes.passage,
      selection: { bookId: "book-1", start: { seq: 40, offset: 0 }, end: view.blockEnd(40) },
      userMaxInputTokens: 1_500,
    });
    const got = shown(a);
    expect(got).toContain(39);
    expect(got).not.toContain(last);
  });
});

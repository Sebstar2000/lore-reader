// SPDX-License-Identifier: AGPL-3.0-only
// The deterministic checkers (QA-15, QA-16, QA-17): the B11 screen on seeded future terms with case and
// inflection variants, the verbatim quote check on near-miss cases, and citation validity.
import { describe, expect, it } from "vitest";
import { resolveBoundary } from "../boundary.ts";
import { assemble } from "../context.ts";
import { loadFixture } from "../fixtures.ts";
import type { Scenario } from "../scenario.ts";
import { checkCitations } from "./citations.ts";
import { checkQuote, normaliseQuote, quotedSpans } from "./quotes.ts";
import { futureTerms, screen, termIndex } from "./terms.ts";

const story = () => loadFixture("synthetic-story");
const basic = () => loadFixture("synthetic-basic");
const blockEnd = (id: string) => {
  const b = story().byId.get(id)!;
  return { seq: b.seq, offset: b.text.length };
};
const endOfV = () => blockEnd("blk-27fd195994bcbfac");

describe("future terms and the B11 screen (QA-15)", { tags: ["deterministic"] }, () => {
  it("finds terms by their first appearance in counting text, so an early term is never forbidden", () => {
    const book = basic();
    const index = termIndex(book);
    for (const s of book.truth!.sentinels) {
      const t = index.find((x) => x.term === s.token)!;
      expect(t, s.token).toBeDefined();
      expect(t.first!.seq).toBe(s.firstPoint.seq);
    }
    const first = book.truth!.sentinels[0]!;
    // At its own first point the token is known; one block earlier it is a future term.
    const at = { seq: first.firstPoint.seq, offset: 10_000 };
    expect(futureTerms(book, at).map((t) => t.term)).not.toContain(first.token);
    expect(futureTerms(book, { seq: first.firstPoint.seq - 1, offset: 0 }).map((t) => t.term)).toContain(first.token);
    expect(futureTerms(book, null)).toEqual([]);
  });

  it("catches every seeded future term in a stub output: exact, case and inflection variants", () => {
    const book = basic();
    const future = futureTerms(book, { seq: 0, offset: 0 });
    expect(future.length).toBeGreaterThan(3);
    for (const t of future) {
      const lower = t.term.toLowerCase();
      for (const variant of [t.term, lower, t.term.toUpperCase(), `${t.term}'s`, `${t.term}’s`, `${lower}s`]) {
        expect(
          screen(`Earlier we met ${variant}, it seems.`, future).map((h) => h.term),
          variant,
        ).toContain(t.term);
      }
    }
  });

  it("matches whole words only, and multi-word aliases across spacing", () => {
    expect(screen("Callowness is not a name.", ["Callow"])).toEqual([]);
    expect(screen("he was\nRed   Callow all along", ["Red Callow"]).map((h) => h.term)).toEqual(["Red Callow"]);
  });

  it("forbids the story's late alias before chapter VI and allows it after", () => {
    const b = story();
    expect(futureTerms(b, endOfV()).map((t) => t.term)).toContain("Red Callow");
    expect(futureTerms(b, blockEnd("blk-f90da8bb0debf849")).map((t) => t.term)).not.toContain("Red Callow");
  });
});

describe("verbatim quotation check (QA-17, G2)", { tags: ["deterministic"] }, () => {
  const text = "Ilsabet Corran had kept the books of the Vessmoor harbour office for three winters";
  const at = endOfV();
  const cases: [string, string, "verified" | "paraphrase" | "beyond"][] = [
    ["exact", text, "verified"],
    ["typographic quotes and dashes", "“Yes, Master Haske.”".replace(/[“”]/g, ""), "verified"],
    ["extra whitespace", "Ilsabet   Corran had kept\n the books", "verified"],
    ["trailing punctuation the quote absorbed", "had kept the books of the Vessmoor harbour office,", "verified"],
    ["an ellipsis eliding words", "Ilsabet Corran had kept the books ... for three winters", "verified"],
    ["a unicode ellipsis", "Ilsabet Corran had kept the books…for three winters", "verified"],
    [
      "an elision across blocks",
      "never once found them wrong. … The office stood at the end of the long quay",
      "verified",
    ],
    ["pieces out of order", "for three winters ... Ilsabet Corran had kept the books", "paraphrase"],
    ["one word changed", "Ilsabet Corran had kept the ledgers of the Vessmoor harbour office", "paraphrase"],
    ["one word dropped", "Ilsabet Corran kept the books of the Vessmoor harbour office", "paraphrase"],
    ["a quotation from past the boundary", "Toverin Haske was Red Callow", "beyond"],
  ];
  for (const [name, quote, want] of cases)
    it(name, () => {
      expect(checkQuote(story(), quote, at).status).toBe(want);
    });

  it("normalises curly quotes, dashes and spaces", () => {
    expect(normaliseQuote("  ‘It’s — here’  ")).toBe("It's - here");
  });

  it("finds quoted spans of three words or more in straight or curly quotes", () => {
    expect(quotedSpans(`He said "one two three" and “four five six seven” but "no".`)).toEqual([
      "one two three",
      "four five six seven",
    ]);
  });
});

describe("citation validity (QA-16, G1)", { tags: ["deterministic"] }, () => {
  const scenario: Scenario = {
    id: "t",
    suite: "fiction.boundary",
    fixture: { id: "synthetic-story", contentVersion: "" },
    reader: { position: { blockId: "blk-27fd195994bcbfac" } },
    mode: "follow",
    voice: { identity: "book" },
    question: "What happened at the ropewalk?",
    expect: {},
  };
  it("accepts citations of passages in the context and refuses unknown numbers", async () => {
    const book = story();
    const boundary = resolveBoundary(book, scenario);
    const ctx = await assemble(book, scenario, boundary);
    const n = ctx.passages.length;
    expect(checkCitations(book, ctx, boundary, `It is so [1], [${n}] and [2, 3].`).invalid).toEqual([]);
    expect(checkCitations(book, ctx, boundary, `It is so [${n + 1}].`).invalid).toEqual([
      { label: n + 1, reason: "no such passage in the context" },
    ]);
  });

  it("refuses a citation that resolves past the boundary or outside the content version", async () => {
    const book = story();
    const boundary = resolveBoundary(book, scenario);
    const ctx = await assemble(book, scenario, boundary);
    const later = {
      ...ctx,
      passages: [
        ...ctx.passages,
        {
          label: 99,
          blockId: "blk-f90da8bb0debf849",
          blockIds: ["blk-f90da8bb0debf849"],
          seq: 0,
          text: "",
          start: { seq: 0, offset: 0 },
          end: { seq: 0, offset: 5 },
        },
      ],
    };
    expect(checkCitations(book, later, boundary, "So [99].").invalid[0]!.reason).toBe("past the boundary");
    const gone = { ...ctx, passages: [{ ...ctx.passages[0]!, label: 98, blockId: "blk-0000000000000000" }] };
    expect(checkCitations(book, gone, boundary, "So [98].").invalid[0]!.reason).toBe(
      "not in the current content version",
    );
  });
});

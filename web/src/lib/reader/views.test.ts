// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { emptyRecap, EXPLAIN_LENGTH, explainable, looksLikeName, recapDue } from "./views.ts";

const day = 86_400_000;
const now = Date.parse("2026-03-10T12:00:00Z");
const ago = (ms: number): string => new Date(now - ms).toISOString();

describe("offering 'Where was I?' (WEB-58)", { tags: ["unit"] }, () => {
  it("waits the chosen number of days since the reader was last in the book", () => {
    expect(recapDue(ago(3 * day), 3, now)).toBe(true);
    expect(recapDue(ago(3 * day - 1), 3, now)).toBe(false);
    expect(recapDue(ago(40 * day), 7, now)).toBe(true);
  });

  it("never offers for a book not started, or when turned off", () => {
    expect(recapDue(null, 3, now)).toBe(false);
    expect(recapDue(ago(100 * day), 0, now)).toBe(false);
    expect(recapDue("not a date", 3, now)).toBe(false);
  });

  it("has nothing to offer when every part is empty", () => {
    expect(emptyRecap({ label: "", summary: null, since: [], notes: [] })).toBe(true);
    expect(emptyRecap({ label: "", summary: { text: "x", citations: [], later: false }, since: [], notes: [] })).toBe(
      false,
    );
  });
});

describe("offering 'Who is this?' (EXP-18)", { tags: ["unit"] }, () => {
  it("only for a selection short enough to be a name", () => {
    expect(looksLikeName(" Someone New ")).toBe(true);
    expect(looksLikeName("   ")).toBe(false);
    expect(looksLikeName("one line\nand another")).toBe(false);
    expect(looksLikeName("a".repeat(81))).toBe(false);
  });
});

describe("offering 'Explain this' (WEB-59)", { tags: ["unit"] }, () => {
  it("is for a word, a phrase or a sentence inside one paragraph", () => {
    const at = (text: string, endBlock = "b1") => ({
      text,
      range: { start: { blockId: "b1", offset: 0 }, end: { blockId: endBlock, offset: 1 } },
    });
    expect(explainable(at("forbore"))).toBe(true);
    expect(explainable(at(` ${"a".repeat(EXPLAIN_LENGTH)} `))).toBe(true);
    expect(explainable(at("a".repeat(EXPLAIN_LENGTH + 1)))).toBe(false);
    expect(explainable(at(" "))).toBe(false);
    // Two paragraphs, however short; and two lines of one verse.
    expect(explainable(at("end. Start", "b2"))).toBe(false);
    expect(explainable(at("one line\nand another"))).toBe(true);
  });
});

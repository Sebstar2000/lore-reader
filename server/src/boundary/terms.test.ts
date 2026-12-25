// SPDX-License-Identifier: AGPL-3.0-only
// Rare terms in the term index (ING-35): lower-case words rare in the book and absent from the language's
// reference list, matched in any case, and none for a language with no list.
import { describe, expect, it } from "vitest";
import { wordReference } from "./reference.ts";
import { StreamScreen } from "./screen.ts";
import { buildTermIndex, Matcher, matchTerm, rareWords } from "./terms.ts";
import { tinyView } from "./testing.ts";

const view = tinyView([
  { title: "Front", counts: false, paras: ["A note on the quillwort trade."] },
  {
    title: "One",
    paras: [
      "The harbour was quiet and the boats waited for the morning tide.",
      "They walked along the harbour wall and talked of the weather and the boats.",
    ],
  },
  {
    title: "Two",
    paras: [
      "Below deck lay a cask of brinewort, sealed with tar.",
      "Nobody spoke of the brinewort again; the walking and talking went on.",
      "The captain said the morning was quiet.",
    ],
  },
]);

describe("rare terms (ING-35)", { tags: ["unit"] }, () => {
  const en = wordReference("en")!;

  it("finds lower-case words rare in the book and in English, and nothing ordinary", () => {
    expect(en.common("harbour")).toBe(true);
    expect(en.common("brinewort")).toBe(false);
    const rare = rareWords(view, en).map((t) => t.term);
    expect(rare).toEqual(["brinewort"]);
    // Inflections of ordinary words stay ordinary; apparatus does not count.
    expect(rare).not.toContain("walking");
    expect(rare).not.toContain("quillwort");
  });

  it("indexes them with their first point and matches them in any case", () => {
    const entries = buildTermIndex(view, [], en);
    const e = entries.find((x) => x.kind === "rare")!;
    expect(e.normalised).toBe("brinewort");
    expect(e.common).toBe(false);
    expect(e.first!.seq).toBe(view.blocks.find((b) => b.text.startsWith("Below deck"))!.seq);
    const m = new Matcher([matchTerm(e)]);
    expect(m.scanAll("Brinewort, they said.").length).toBe(1);
    expect(m.scanAll("a taste of brinewort").length).toBe(1);
  });

  it("reads through a note marker glued to a word, so a name is introduced where it first stands", () => {
    const noted = tinyView([
      { paras: ["We learned patience from Orrick7 of the ferry.", "Later we met Orrick again, and thanked Orrick."] },
    ]);
    const text = noted.blocks[0]!.text;
    const at = text.indexOf("7");
    noted.blocks[0]!.marks.push({ start: at, end: at + 1, kind: "noteref", value: "n7" });
    const e = buildTermIndex(noted, []).find((x) => x.normalised === "orrick")!;
    expect(e.first).toEqual({ seq: 0, offset: at });
  });

  it("has no reference list, and so no rare terms, for other languages", () => {
    expect(wordReference("fr")).toBeNull();
    expect(buildTermIndex(view, [], wordReference("fr")).some((x) => x.kind === "rare")).toBe(false);
  });

  it("keeps screening a rare word when a facet also contributes it as a name (review 3)", () => {
    const screened = (entries: ReturnType<typeof buildTermIndex>): boolean => {
      const e = entries.find((x) => x.normalised === "brinewort")!;
      const s = new StreamScreen(new Matcher([matchTerm(e)]), [], (t) => new Matcher(t));
      return !!(s.push("They spoke of brinewort at dinner.").hit ?? s.end().hit);
    };
    const before = buildTermIndex(view, [], en);
    expect(screened(before)).toBe(true);
    // A concept named in lower case, contributed by the ideas facet with its entity.
    const after = buildTermIndex(view, [{ term: "brinewort", kind: "name", source: "ideas", entityId: "ent1" }], en);
    const e = after.find((x) => x.normalised === "brinewort")!;
    expect(e).toMatchObject({ kind: "name", entityId: "ent1", common: false });
    expect(e.first!.seq).toBe(before.find((x) => x.normalised === "brinewort")!.first!.seq);
    expect(e.frequency).toBeGreaterThan(0);
    expect(screened(after)).toBe(true);
  });
});

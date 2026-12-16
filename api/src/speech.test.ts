// SPDX-License-Identifier: MPL-2.0
// Speech units and spoken-text normalisation (audio AUD-5 to AUD-11, §10 deterministic checks 1 to 4).
import { describe, expect, it } from "vitest";
import type { Block, BlockType, Mark } from "./canonical.ts";
import {
  cardinal,
  ordinal,
  PAUSES,
  roman,
  sentences,
  type SpeechUnit,
  speechUnits,
  spokenRange,
  spokenWord,
  unitAt,
  utterancePoint,
  utterances,
  year,
} from "./speech.ts";

let seq = 0;
function block(type: BlockType, text: string, extra: Partial<Block> = {}): Block {
  seq += 1;
  return { id: `b${seq}`, sectionId: "s1", seq, type, text, marks: [], attrs: {}, ...extra };
}

/** Every spoken word maps to a source range whose canonical text is the token it came from (check 1). */
function roundTrip(units: SpeechUnit[], blocks: Block[]): void {
  for (const u of units) {
    const b = blocks.find((x) => x.id === u.blockId)!;
    expect(u.text).not.toMatch(/\n/);
    for (const e of u.map) {
      const src = b.text.slice(e.offset, e.offset + e.length);
      expect(src.trim()).toBe(src);
      expect(src.length).toBeGreaterThan(0);
      expect(u.text.slice(e.spokenStart, e.spokenStart + e.spokenLength).length).toBe(e.spokenLength);
    }
  }
}

describe("English number words (AUD-7)", { tags: ["unit", "deterministic"] }, () => {
  it("says cardinals, ordinals, years and roman numerals", () => {
    expect(cardinal(0)).toBe("zero");
    expect(cardinal(42)).toBe("forty-two");
    expect(cardinal(1846)).toBe("one thousand eight hundred and forty-six");
    expect(cardinal(2_000_005)).toBe("two million and five");
    expect(ordinal(1)).toBe("first");
    expect(ordinal(22)).toBe("twenty-second");
    expect(ordinal(40)).toBe("fortieth");
    expect(ordinal(112)).toBe("one hundred and twelfth");
    expect(year(1846)).toBe("eighteen forty-six");
    expect(year(1900)).toBe("nineteen hundred");
    expect(year(1905)).toBe("nineteen oh five");
    expect(year(2005)).toBe("two thousand and five");
    expect(roman("XIV")).toBe(14);
    expect(roman("MCMXIII")).toBe(1913);
    expect(roman("IIII")).toBeNull();
  });
});

describe("speech units (AUD-5, AUD-6, AUD-9)", { tags: ["unit", "deterministic"] }, () => {
  it("expands numbers, money and abbreviations, each mapped to its source token", () => {
    const b = block("paragraph", "In 1846 Mr. Hale paid £5 on the 3rd day, then 1,200 more. He left.");
    const [u] = speechUnits([b], { language: "en" });
    expect(u!.text).toBe(
      "In eighteen forty-six Mister Hale paid five pounds on the third day, then one thousand two hundred more. He left.",
    );
    const year = u!.map.find((e) => b.text.slice(e.offset, e.offset + e.length) === "1846")!;
    expect(u!.text.slice(year.spokenStart, year.spokenStart + year.spokenLength)).toBe("eighteen forty-six");
    // No sentence break after "Mr." (AUD-7).
    expect(u!.sentences.map((s) => u!.text.slice(s.start, s.end))).toEqual([
      "In eighteen forty-six Mister Hale paid five pounds on the third day, then one thousand two hundred more.",
      "He left.",
    ]);
    roundTrip([u!], [b]);
  });

  it("skips note references and reads capitals as words; roman numerals only in headings", () => {
    const marks: Mark[] = [{ kind: "noteref", start: 8, end: 9, value: "n1" }];
    const p = block("paragraph", "The door3 was SHUT and I knocked.", { marks });
    const h = block("heading", "CHAPTER IV. The Door");
    const h2 = block("heading", "XII");
    const units = speechUnits([p, h, h2], { language: "en" });
    expect(units.map((u) => u.text)).toEqual(["The door was Shut and I knocked.", "Chapter four. The Door", "twelve"]);
    expect(units[0]!.map.find((e) => e.offset === 4)!.length).toBe(4);
    roundTrip(units, [p, h, h2]);
  });

  it("speaks other languages as written", () => {
    const [u] = speechUnits([block("paragraph", "Le 3 mai 1846.")], { language: "fr" });
    expect(u!.text).toBe("Le 3 mai 1846.");
  });

  it("pauses verse at line ends, longer at stanza ends, and joins enjambed lines (check 4)", () => {
    const l1 = block("line", "Morning and evening", { attrs: { stanzaId: "a" } });
    const l2 = block("line", "Maids heard the singers cry,", { attrs: { stanzaId: "a" } });
    const l3 = block("line", "Come buy our fruits.", { attrs: { stanzaId: "a" } });
    const l4 = block("line", "A new stanza here.", { attrs: { stanzaId: "b" } });
    const units = speechUnits([l1, l2, l3, l4], { language: "en" });
    expect(units.map((u) => [u.pauseAfterMs, u.joinNext])).toEqual([
      [0, true],
      [PAUSES.short, false],
      [PAUSES.long, false],
      [PAUSES.long, false],
    ]);
    expect(units[2]!.pauseAfterMs).toBeGreaterThan(units[1]!.pauseAfterMs);
    // The enjambed lines are one utterance with no silence inside (AUD-5, AUD-8).
    const utts = utterances(units);
    expect(utts[0]!.text).toBe("Morning and evening Maids heard the singers cry,");
    expect(utts[0]!.parts.map((p) => p.unit)).toEqual([0, 1]);
    expect(utts.map((u) => u.pauseAfterMs)).toEqual([PAUSES.short, PAUSES.long, PAUSES.long]);
  });

  it("follows the block table: headings, tables, notes, separators, stage, speakers and figures", () => {
    const blocks = [
      block("heading", "Act One"),
      block("speaker", "ALGY", { attrs: { speaker: "algy" } }),
      block("paragraph", "Hello."),
      block("speaker", "ALGY", { attrs: { speaker: "algy" } }),
      block("stage", "He sits."),
      block("table", "a b c d"),
      block("note", "A note."),
      block("separator", ""),
      block("figure", "", { attrs: { caption: "A map" } }),
    ];
    const units = speechUnits(blocks, { language: "en", speakers: "change", tableNote: "Table omitted." });
    expect(units.map((u) => [u.text, u.role, u.pauseAfterMs])).toEqual([
      ["Act One", "narrator", PAUSES.medium],
      ["Algy", "narrator", PAUSES.short],
      ["Hello.", "narrator", PAUSES.short],
      ["He sits.", "stage", PAUSES.short],
      ["Table omitted.", "narrator", PAUSES.long],
      ["A map", "narrator", PAUSES.short],
    ]);
    // The table's note and the caption from attributes have no canonical range.
    expect(units[4]!.map).toEqual([]);
    const skipped = speechUnits(blocks, { language: "en", stage: "skip", speakers: "never", captions: false });
    expect(skipped.map((u) => u.text)).toEqual(["Act One", "Hello."]);
  });

  it("applies pronunciations and facet hints", () => {
    const a = block("paragraph", "Utterson met Poole.");
    const b2 = block("paragraph", "Skip me.");
    const c = block("paragraph", "Then quiet.");
    const units = speechUnits([a, b2, c], {
      language: "en",
      pronunciations: { poole: "pool" },
      hints: {
        [a.id]: { announce: "Part one", pauseAfter: "long" },
        [b2.id]: { role: "skip" },
        [c.id]: { pauseAfter: 40 },
      },
    });
    expect(units.map((u) => u.text)).toEqual(["Part one. Utterson met pool.", "Then quiet."]);
    expect(units.map((u) => u.pauseAfterMs)).toEqual([PAUSES.long, 40]);
    const pool = units[0]!.map.at(-1)!;
    expect(a.text.slice(pool.offset, pool.offset + pool.length)).toBe("Poole");
    expect(units[0]!.text.slice(pool.spokenStart, pool.spokenStart + pool.spokenLength)).toBe("pool");
  });
});

describe("mapping spoken positions back to canonical text (AUD-42)", { tags: ["unit", "deterministic"] }, () => {
  it("maps a boundary callback's character index to the word, through utterances", () => {
    const b = block("paragraph", "It was 1846. Dark night.");
    const units = speechUnits([b], { language: "en" });
    const utts = utterances(units);
    expect(utts.map((u) => u.text)).toEqual(["It was eighteen forty-six.", "Dark night."]);
    // "forty-six" sits inside the expansion of "1846".
    const p = utterancePoint(utts[0]!, utts[0]!.text.indexOf("forty"))!;
    expect(spokenWord(units[p.unit]!, p.offset)).toEqual({
      start: { blockId: b.id, offset: 7 },
      end: { blockId: b.id, offset: 11 },
    });
    const second = utterancePoint(utts[1]!, 5)!;
    expect(spokenWord(units[second.unit]!, second.offset)!.start.offset).toBe(18);
    expect(spokenRange(units[0]!, 0, units[0]!.text.length)).toEqual({
      start: { blockId: b.id, offset: 0 },
      end: { blockId: b.id, offset: 23 },
    });
  });

  it("finds the unit to start from at a locator", () => {
    const blocks = [block("paragraph", "One."), block("separator", ""), block("paragraph", "Two.")];
    const units = speechUnits(blocks, { language: "en" });
    const seqOf = (id: string) => blocks.find((x) => x.id === id)?.seq;
    expect(unitAt(units, { blockId: blocks[1]!.id, offset: 0 }, seqOf)).toBe(1);
    expect(units[1]!.blockId).toBe(blocks[2]!.id);
  });

  it("splits sentences only before a capital or other non-lowercase start", () => {
    expect(sentences("Yes. no doubt. Then “Go!” He went")).toEqual([
      { start: 0, end: 14 },
      { start: 15, end: 25 },
      { start: 26, end: 33 },
    ]);
  });
});

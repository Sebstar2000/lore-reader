// SPDX-License-Identifier: MPL-2.0
// Derived numbers, search and preferences without a browser (reading-engine §6.4, ENG-18 to ENG-21,
// ENG-25, ENG-37, ENG-38).
import { caseReaderPoint, eligibleUnitRanges, unitSearchBook, unitSearchCases, type Block } from "@lore/api";
import { describe, expect, it } from "vitest";
import { checkPreferences, DEFAULT_PREFERENCES, mergePreferences, preferenceVars } from "./preferences.ts";
import { BookMetrics, countWords, Pace } from "./progress.ts";
import { fold, matchBlock, runSearch, snippet } from "./search.ts";
import { edgeBlocks, edgeManifest } from "./testing/edge-book.ts";
import { BookText } from "./text.ts";
import { EngineError } from "./types.ts";

const text = new BookText(edgeBlocks());
const sections = edgeManifest.sections;

const block = (id: string, t: string): Block => ({
  id,
  sectionId: "s",
  seq: 1,
  type: "paragraph",
  text: t,
  marks: [],
  attrs: {},
});

async function collect(query: string, opts: object, ctx: object): Promise<string[]> {
  const out: string[] = [];
  for await (const h of runSearch(text, query, opts, ctx)) out.push(`${h.block.id}:${h.start}`);
  return out;
}

describe("search (ENG-37, ENG-38)", { tags: ["unit", "deterministic"] }, () => {
  it("folds case and diacritics, mapping matches back to the original code units", () => {
    const b = block("x", "Café CAFE café Ｃafe");
    const q = fold("cafe", false, false);
    const hits = matchBlock(b, q, {});
    expect(hits.map((h) => b.text.slice(h.start, h.end))).toEqual(["Café", "CAFE", "café"]);
    expect(matchBlock(b, fold("Café", true, true), { caseSensitive: true, diacriticSensitive: true })).toHaveLength(1);
  });

  it("matches whole words only when asked", () => {
    const b = block("x", "the theory of the other");
    expect(matchBlock(b, fold("the", false, false), {})).toHaveLength(4);
    expect(matchBlock(b, fold("the", false, false), { wholeWord: true })).toHaveLength(2);
  });

  it("never searches past the boundary unless the reader reveals later matches; no boundary fails closed", async () => {
    const all = await collect("a", {}, { policy: "open" });
    expect(all.length).toBeGreaterThan(3);
    const mid = edgeBlocks()[Math.floor(edgeBlocks().length / 2)]!;
    const bounded = await collect("a", {}, { policy: "progressive", boundary: { blockId: mid.id, offset: 0 } });
    expect(bounded.length).toBeGreaterThan(0);
    expect(bounded.length).toBeLessThan(all.length);
    expect(
      await collect("a", { includeLater: true }, { policy: "progressive", boundary: { blockId: mid.id, offset: 0 } }),
    ).toEqual(all);
    expect(await collect("a", {}, { policy: "progressive" })).toEqual([]);
    expect(await collect("a", {}, {})).toEqual([]);
    expect(await collect("   ", {}, { policy: "open" })).toEqual([]);
  });

  it("cuts snippets at word edges and never past the boundary", () => {
    const b = block("x", "one two three four five six seven eight nine ten eleven twelve thirteen");
    const at = b.text.indexOf("five");
    const s = snippet(b, at, at + 4, b.text.indexOf("seven"));
    expect(s.match).toBe("five");
    expect(s.after).not.toContain("seven");
  });
});

describe("derived numbers (§6.4)", { tags: ["unit", "deterministic"] }, () => {
  const metrics = new BookMetrics(text, sections, "en");

  it("counts progress through counting sections only; apparatus never moves it (ENG-19, B6)", () => {
    const blocks = text.blocks;
    const front = blocks.find((b) => sections.find((s) => s.id === b.sectionId)!.counts === false)!;
    const p = metrics.progress({ blockId: front.id, offset: 0 }, front.sectionId);
    expect(p.book).toBeGreaterThanOrEqual(0);
    const last = blocks.at(-1)!;
    const end = metrics.progress({ blockId: last.id, offset: last.text.length }, last.sectionId);
    expect(end.book).toBeLessThanOrEqual(1);
    const firstBody = blocks.find((b) => sections.find((s) => s.id === b.sectionId)!.counts)!;
    expect(metrics.progress({ blockId: firstBody.id, offset: 0 }, firstBody.sectionId).book).toBe(0);
  });

  it("gives a progress model with location spans per section (ENG-20)", () => {
    const m = metrics.model(undefined, (s) => s.title ?? null);
    expect(m.locations).toBe(text.locationCount);
    expect(m.sections.map((s) => s.id)).toEqual(sections.filter((s) => metrics.span(s.id)).map((s) => s.id));
    for (const s of m.sections) expect(s.locations.last).toBeGreaterThanOrEqual(s.locations.first);
  });

  it("counts words and the words left once prepared (ENG-21)", async () => {
    expect(countWords("Hello, wide world — again!", null)).toBe(4);
    expect(metrics.wordsLeft({ blockId: text.blocks[0]!.id, offset: 0 }, text.blocks[0]!.sectionId)).toBeNull();
    await metrics.prepareWords(() => true);
    const first = text.blocks[0]!;
    const left = metrics.wordsLeft({ blockId: first.id, offset: 0 }, first.sectionId)!;
    expect(left.book).toBeGreaterThan(10);
    const last = text.blocks.at(-1)!;
    expect(metrics.wordsLeft({ blockId: last.id, offset: last.text.length }, last.sectionId)).toEqual({
      section: 0,
      book: 0,
    });
  });

  it("learns pace as a rolling median, ignoring riffles and long pauses", () => {
    const pace = new Pace(null);
    expect(pace).toMatchObject({ wpm: 250, learning: true });
    pace.add(300, 500); // under a second: ignored
    pace.add(300, 400_000); // over five minutes: ignored
    for (let i = 0; i < 10; i++) pace.add(300, 60_000);
    expect(pace).toMatchObject({ wpm: 300, learning: false });
    expect(new Pace(320)).toMatchObject({ wpm: 320, learning: false });
  });
});

describe("preferences (ENG-25 to ENG-27)", { tags: ["unit", "deterministic"] }, () => {
  it("accepts named steps and refuses anything else", () => {
    expect(() =>
      checkPreferences({ fontSize: 10, lineSpacing: "loose", mode: "scroll", hyphenate: null }),
    ).not.toThrow();
    for (const bad of [
      { fontSize: 11 },
      { fontSize: 2.5 },
      { lineSpacing: "1.8" },
      { colour: "red" },
      { theme: "neon" },
      null,
    ]) {
      expect(() => checkPreferences(bad)).toThrow(EngineError);
    }
  });

  it("hyphenates by default only with justified text", () => {
    const start = preferenceVars(DEFAULT_PREFERENCES, "serif");
    const justified = preferenceVars(mergePreferences(DEFAULT_PREFERENCES, { align: "justify" }), "serif");
    expect(start["--lore-hyphens"]).toBe("manual");
    expect(justified["--lore-hyphens"]).toBe("auto");
    expect(preferenceVars(mergePreferences(DEFAULT_PREFERENCES, { fontSize: 10 }), "x")["--lore-size"]).toBe("37px");
  });
});

describe("per-unit search conformance (ENG-38, BND-3)", { tags: ["unit", "deterministic"] }, () => {
  const blocks: Block[] = unitSearchBook.texts.map((t, seq) => {
    const u = unitSearchBook.units.find((x) => x.startSeq <= seq && seq <= x.endSeq);
    return {
      id: `b${seq}`,
      sectionId: "s",
      seq,
      type: "paragraph",
      text: t,
      marks: [],
      attrs: {},
      ...(u ? { unitId: u.id } : {}),
    };
  });
  const book = new BookText(blocks);
  it.each(unitSearchCases)("$name", async (c) => {
    // The host supplies the reader point and the eligible units (reached, or holding the stored position).
    const p = caseReaderPoint(c);
    const ctx =
      p === null
        ? { policy: c.policy }
        : {
            policy: c.policy,
            boundary: { blockId: `b${p.seq}`, offset: p.offset },
            eligible: eligibleUnitRanges(unitSearchBook.units, c.reachedUnits, c.page?.start.seq ?? null),
          };
    const seen: number[] = [];
    for await (const h of runSearch(book, unitSearchBook.query, {}, ctx)) {
      expect(h.later).toBe(false);
      seen.push(h.block.seq);
      // A snippet outside units never runs past the point; inside an eligible unit it may use the block.
      if (p && h.block.unitId === undefined && h.block.seq === p.seq) expect(h.limitInBlock).toBe(p.offset);
    }
    expect(seen).toEqual(c.shown);
    // Revealing later matches shows every block, the hidden ones marked as later.
    const all: { seq: number; later: boolean }[] = [];
    for await (const h of runSearch(book, unitSearchBook.query, { includeLater: true }, ctx))
      all.push({ seq: h.block.seq, later: h.later });
    expect(all.map((h) => h.seq)).toEqual(blocks.map((b) => b.seq));
    if (p !== null) expect(all.filter((h) => !h.later).map((h) => h.seq)).toEqual(c.shown);
  });
});

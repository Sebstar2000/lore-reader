// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import path from "node:path";
import { comparePoints, type Point } from "@lore/api";
import { describe, expect, it } from "vitest";
import { generateSyntheticBook, SHAPES, type ShapeName, type SyntheticBook } from "./generate.ts";

const committed: Record<ShapeName, number> = { basic: 1, apparatus: 2, structure: 3 };
const fixtureDir = (shape: string) =>
  path.resolve(import.meta.dirname, "../../../fixtures/synthetic", `synthetic-${shape}`);

/** Every occurrence of a token in counting text, as points. */
function occurrences(book: SyntheticBook, token: string): Point[] {
  const counting = new Set(book.canonical.sections.filter((s) => s.counts).map((s) => s.id));
  const out: Point[] = [];
  for (const b of book.canonical.blocks) {
    if (!counting.has(b.sectionId)) continue;
    for (let at = b.text.indexOf(token); at >= 0; at = b.text.indexOf(token, at + 1))
      out.push({ seq: b.seq, offset: at });
  }
  return out;
}

describe("synthetic book generator", { tags: ["unit", "deterministic"] }, () => {
  for (const [shape, seed] of Object.entries(committed) as [ShapeName, number][]) {
    describe(`shape ${shape}, seed ${seed}`, () => {
      const book = generateSyntheticBook(seed, SHAPES[shape]);

      it("is deterministic and matches the committed fixture", () => {
        expect(generateSyntheticBook(seed, SHAPES[shape])).toEqual(book);
        expect(JSON.parse(readFileSync(path.join(fixtureDir(shape), "canonical.json"), "utf8"))).toEqual(
          book.canonical,
        );
        expect(JSON.parse(readFileSync(path.join(fixtureDir(shape), "truth.json"), "utf8"))).toEqual(book.truth);
      });

      it("numbers blocks in reading order with unique ids", () => {
        book.canonical.blocks.forEach((b, i) => expect(b.seq).toBe(i));
        expect(new Set(book.canonical.blocks.map((b) => b.id)).size).toBe(book.canonical.blocks.length);
      });

      it("places every sentinel first exactly where the truth manifest says", () => {
        for (const s of book.truth.sentinels) {
          const occ = occurrences(book, s.token);
          expect(occ.length, s.token).toBeGreaterThan(0);
          expect(occ[0], s.token).toEqual(s.firstPoint);
        }
      });

      it("keeps sentinels distinct so string search is exact", () => {
        const tokens = book.truth.sentinels.map((s) => s.token.toLowerCase());
        for (const a of tokens) for (const b of tokens) if (a !== b) expect(a.includes(b)).toBe(false);
      });

      it("reveals late aliases well after first presence, and mentions some names before presence", () => {
        const aliased = book.truth.entities.filter((e) => e.alias);
        expect(aliased).toHaveLength(SHAPES[shape].lateAliases);
        for (const e of aliased) {
          const alias = book.truth.sentinels.find((s) => s.token === e.alias)!;
          expect(comparePoints(alias.firstPoint, e.firstPresent)).toBeGreaterThan(0);
        }
        const early = book.truth.entities.filter((e) => comparePoints(e.firstMention, e.firstPresent) < 0);
        expect(early).toHaveLength(SHAPES[shape].mentionedBeforePresent);
      });

      it("stamps facts after every token they state, and snapshots allow nothing past asOf", () => {
        for (const f of book.truth.facts) {
          for (const t of f.tokens) {
            const first = book.truth.sentinels.find((s) => s.token === t)!;
            expect(comparePoints(first.firstPoint, f.learnedAtPoint)).toBeLessThan(0);
          }
        }
        for (const snap of book.truth.snapshots) {
          for (const t of snap.allowedTokens) {
            const first = book.truth.sentinels.find((s) => s.token === t)!;
            expect(comparePoints(first.firstPoint, snap.asOfPoint)).toBeLessThanOrEqual(0);
          }
        }
      });

      it("lists each passage's tokens and seq range", () => {
        const bySeq = new Map(book.canonical.blocks.map((b) => [b.seq, b]));
        for (const p of book.truth.passages) {
          const text = Array.from(
            { length: p.endSeq - p.startSeq + 1 },
            (_, i) => bySeq.get(p.startSeq + i)!.text,
          ).join("\n");
          for (const s of book.truth.sentinels) expect(p.tokens.includes(s.token)).toBe(text.includes(s.token));
        }
      });

      if (SHAPES[shape].notesWithLaterName) {
        it("names a late sentinel in apparatus, which is not counting text", () => {
          expect(book.truth.apparatusLeaks).toHaveLength(1);
          const leak = book.truth.apparatusLeaks[0]!;
          const note = book.canonical.blocks.find((b) => b.id === leak.blockId)!;
          const section = book.canonical.sections.find((s) => s.id === note.sectionId)!;
          expect(section.counts).toBe(false);
          expect(note.text).toContain(leak.token);
          // The note sits after the story, but its token first appears in the second half of it.
          const countingSeqs = book.canonical.blocks
            .filter((b) => book.canonical.sections.find((s) => s.id === b.sectionId)!.counts)
            .map((b) => b.seq);
          expect(leak.firstPoint.seq).toBeGreaterThan(countingSeqs[Math.floor(countingSeqs.length / 2)]!);
        });
      }
    });
  }

  it("produces different books for different seeds", () => {
    const a = generateSyntheticBook(10, SHAPES.basic);
    const b = generateSyntheticBook(11, SHAPES.basic);
    expect(a.truth.sentinels.map((s) => s.token)).not.toEqual(b.truth.sentinels.map((s) => s.token));
  });

  it("covers verse lines, script speakers and units in the structure shape", () => {
    const { canonical } = generateSyntheticBook(3, SHAPES.structure);
    expect(canonical.blocks.some((b) => b.type === "line" && b.attrs.lineNumber === 8)).toBe(true);
    expect(canonical.blocks.some((b) => b.type === "speaker" && b.attrs.speechId)).toBe(true);
    expect(new Set(canonical.units.map((u) => u.kind))).toEqual(new Set(["story", "poem", "play"]));
  });
});

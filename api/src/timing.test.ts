// SPDX-License-Identifier: MPL-2.0
// The shared audio <-> locator vectors (audio AUD-30, AUD-I6): every client and the server must agree.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Locator } from "./canonical.ts";
import { audioToLocator, locatorToAudio, nextChangeAfter, spokenAt, type TimingEntry } from "./timing.ts";

const v = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../audio/timing-vectors.json"), "utf8")) as {
  seq: Record<string, number>;
  entries: TimingEntry[];
  audioToLocator: { ms: number; locator: Locator }[];
  locatorToAudio: { locator: Locator; ms: number | null }[];
};
const seqOf = (id: string): number | undefined => v.seq[id];

describe("timing conversion vectors (AUD-30)", { tags: ["unit", "deterministic"] }, () => {
  for (const c of v.audioToLocator) {
    it(`audio ${c.ms} ms is ${c.locator.blockId}:${c.locator.offset}`, () => {
      expect(audioToLocator(v.entries, c.ms)).toEqual(c.locator);
    });
  }
  for (const c of v.locatorToAudio) {
    it(`${c.locator.blockId}:${c.locator.offset} plays from ${c.ms}`, () => {
      expect(locatorToAudio(v.entries, c.locator, seqOf)).toBe(c.ms);
    });
  }

  it("an empty track has no position", () => {
    expect(audioToLocator([], 10)).toBeNull();
  });

  it("read-along finds the word and sentence being spoken, and nothing between blocks", () => {
    expect(spokenAt(v.entries, 500)).toEqual({
      word: { start: { blockId: "b1", offset: 4 }, end: { blockId: "b1", offset: 9 } },
      sentence: { start: { blockId: "b1", offset: 0 }, end: { blockId: "b1", offset: 15 } },
    });
    expect(spokenAt(v.entries, 950).word).toBeNull();
    expect(spokenAt(v.entries, 1700)).toEqual({ word: null, sentence: null });
  });

  it("names the next moment the highlight can change", () => {
    expect(nextChangeAfter(v.entries, 0)).toBe(100);
    expect(nextChangeAfter(v.entries, 1400)).toBe(1500);
    expect(nextChangeAfter(v.entries, 1500)).toBe(2000);
    expect(nextChangeAfter(v.entries, 3000)).toBeNull();
  });
});

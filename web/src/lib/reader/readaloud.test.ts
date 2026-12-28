// SPDX-License-Identifier: AGPL-3.0-only
// Device read-aloud against a fake speech engine (AUD-40 to AUD-44): word callbacks mapped to canonical
// ranges, pauses from speech units, listening spans by sentence or by block, skips as jumps, sections in
// order with notes left out, pause and resume from the last word, speed, and the sleep timer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block, Locator, SectionRole, TextRange } from "@lore/api";
import { PAUSES } from "@lore/api";
import { ReadAloud, type ReadAloudDeps, voicesFor } from "./readaloud.ts";

interface FakeUtterance {
  text: string;
  lang: string;
  rate: number;
  voice: SpeechSynthesisVoice | null;
  onstart: (() => void) | null;
  onboundary: ((e: { name?: string; charIndex: number }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}

const voices = [
  { voiceURI: "en-a", lang: "en-GB", name: "A", default: false, localService: true },
  { voiceURI: "en-b", lang: "en_US", name: "B", default: true, localService: true },
  { voiceURI: "fr-a", lang: "fr-FR", name: "C", default: false, localService: true },
] as unknown as SpeechSynthesisVoice[];

function block(id: string, sectionId: string, seq: number, text: string, type: Block["type"] = "paragraph"): Block {
  return { id, sectionId, seq, type, text, marks: [], attrs: {} };
}

const book: Record<string, Block[]> = {
  s1: [
    block("h", "s1", 1, "Chapter One", "heading"),
    block("p1", "s1", 2, "It was 1846. Dark night."),
    block("p2", "s1", 3, "Then morning."),
  ],
  n: [block("n1", "n", 4, "A note.", "note")],
  s2: [block("q", "s2", 5, "The end.")],
};
const sections: { id: string; role: SectionRole }[] = [
  { id: "s1", role: "body" },
  { id: "n", role: "notes" },
  { id: "s2", role: "body" },
];

function setup(installed = voices): {
  ra: ReadAloud;
  spoken: FakeUtterance[];
  painted: { word: TextRange | null; sentence: TextRange | null }[];
  reports: [string, Locator, Locator][];
  saved: Locator[];
  calls: string[];
  say: (u: FakeUtterance, words: boolean) => void;
} {
  const spoken: FakeUtterance[] = [];
  const painted: { word: TextRange | null; sentence: TextRange | null }[] = [];
  const reports: [string, Locator, Locator][] = [];
  const saved: Locator[] = [];
  const calls: string[] = [];
  const deps: ReadAloudDeps = {
    synth: {
      speak: (u) => spoken.push(u as unknown as FakeUtterance),
      cancel: () => calls.push("cancel"),
      getVoices: () => installed,
    },
    utter: (text) =>
      ({ text, lang: "", rate: 1, voice: null, onstart: null, onboundary: null, onend: null, onerror: null }) as never,
    sections,
    blocks: async (id) => book[id]!,
    language: "en",
    tableNote: "Table omitted.",
    speak: (s) => painted.push(s),
    stopHighlight: () => calls.push("stopHighlight"),
    report: (kind, from, to) => reports.push([kind, from, to]),
    save: (p) => saved.push(p.locator),
    onChange: () => {},
  };
  /** The voice speaks an utterance: start, a boundary at each word (if it gives them), end. */
  const say = (u: FakeUtterance, words: boolean): void => {
    u.onstart?.();
    if (words) for (const m of u.text.matchAll(/\S+/g)) u.onboundary?.({ name: "word", charIndex: m.index });
    u.onend?.();
  };
  return { ra: new ReadAloud(deps), spoken, painted, reports, saved, calls, say };
}

const loc = (blockId: string, offset: number): Locator => ({ blockId, offset });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("device read-aloud (AUD-40 to AUD-44)", { tags: ["unit"] }, () => {
  it("offers the voices for the book's language", () => {
    expect(voicesFor(voices, "en").map((v) => v.voiceURI)).toEqual(["en-a", "en-b"]);
    expect(voicesFor(voices, "fr-CA").map((v) => v.voiceURI)).toEqual(["fr-a"]);
    expect(voicesFor(voices, "de")).toEqual([]);
  });

  it("never uses an online voice, which would send the book's text to the browser's maker (AUD-40)", async () => {
    const online = voices.map((v) => ({ ...v, localService: false }));
    expect(voicesFor(online, "en")).toEqual([]);
    const { ra, spoken } = setup(online);
    await ra.play({ blockId: "p1", offset: 0 }, "s1");
    vi.runAllTimers();
    expect(spoken).toEqual([]);
    expect([ra.status, ra.error]).toEqual(["stopped", "voice-unavailable"]);
  });

  it("speaks sentence by sentence, highlights words through the offset map, and reports what it spoke", async () => {
    const t = setup();
    await t.ra.play(loc("p1", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.map((u) => u.text)).toEqual(["It was eighteen forty-six."]);
    expect(t.spoken[0]).toMatchObject({ lang: "en", rate: 1 });
    expect(t.spoken[0]!.voice).toMatchObject({ voiceURI: "en-b" });
    t.say(t.spoken[0]!, true);
    // "eighteen" and "forty-six" both stand for "1846" (AUD-6).
    const words = t.painted.filter((p) => p.word).map((p) => p.word!.start.offset);
    expect(words).toEqual([0, 3, 7, 7]);
    expect(t.painted[0]).toEqual({
      word: null,
      sentence: { start: loc("p1", 0), end: loc("p1", 11) },
    });
    // With word callbacks, a span per sentence (SYNC-27).
    expect(t.reports).toEqual([["span", loc("p1", 0), loc("p1", 11)]]);
    expect(t.ra.words).toBe(true);
    // No silence between sentences of a block; then the next one.
    expect(t.spoken).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.map((u) => u.text).at(-1)).toBe("Dark night.");
    t.say(t.spoken.at(-1)!, true);
    expect(t.reports.at(-1)).toEqual(["span", loc("p1", 11), loc("p1", 23)]);
    // A block's end waits its pause (AUD-8).
    await vi.advanceTimersByTimeAsync(PAUSES.short - 1);
    expect(t.spoken).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.spoken.at(-1)!.text).toBe("Then morning.");
    expect(t.saved.at(-1)).toEqual(loc("p1", 23));
  });

  it("without word callbacks highlights sentences and moves the frontier by block (AUD-42, AUD-44)", async () => {
    const t = setup();
    await t.ra.play(loc("p1", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    t.say(t.spoken[0]!, false);
    expect(t.ra.words).toBe(false);
    expect(t.reports).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    t.say(t.spoken[1]!, false);
    expect(t.reports).toEqual([["span", loc("p1", 0), loc("p1", 23)]]);
    expect(t.painted.every((p) => p.word === null)).toBe(true);
  });

  it("goes on into the next section, leaves out notes, and stops at the end of the book", async () => {
    const t = setup();
    await t.ra.play(loc("p2", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    t.say(t.spoken[0]!, true);
    await vi.advanceTimersByTimeAsync(PAUSES.short);
    expect(t.ra.sectionId).toBe("s2");
    expect(t.spoken.at(-1)!.text).toBe("The end.");
    t.say(t.spoken.at(-1)!, true);
    await vi.advanceTimersByTimeAsync(PAUSES.short);
    expect(t.ra.status).toBe("stopped");
    expect(t.calls).toContain("stopHighlight");
    expect(t.reports.map((r) => r[0])).toEqual(["span", "span"]);
  });

  it("starts at the word under a locator, and a new starting point is a jump", async () => {
    const t = setup();
    await t.ra.play(loc("p1", 15), "s1", loc("h", 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken[0]!.text).toBe("Dark night.");
    expect(t.reports).toEqual([["jump", loc("h", 0), loc("p1", 13)]]);
  });

  it("skips by sentence and paragraph as jumps (AUD-43)", async () => {
    const t = setup();
    await t.ra.play(loc("h", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    await t.ra.skip("sentence", 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.at(-1)!.text).toBe("It was eighteen forty-six.");
    expect(t.reports.at(-1)).toEqual(["jump", loc("h", 0), loc("p1", 0)]);
    await t.ra.skip("paragraph", 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.at(-1)!.text).toBe("Then morning.");
    await t.ra.skip("paragraph", -1);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.at(-1)!.text).toBe("It was eighteen forty-six.");
    // A late end from a cancelled utterance changes nothing.
    t.spoken[0]!.onend?.();
    expect(t.reports.filter((r) => r[0] === "span")).toEqual([]);
  });

  it("stops when skipping on past the last sentence of the book (AUD-43)", async () => {
    const t = setup();
    await t.ra.play(loc("q", 0), "s2");
    await vi.advanceTimersByTimeAsync(0);
    await t.ra.skip("sentence", 1);
    expect(t.ra.status).toBe("stopped");
    expect(t.calls).toContain("stopHighlight");
    const u = setup();
    await u.ra.play(loc("q", 0), "s2");
    await u.ra.skip("paragraph", 1);
    expect(u.ra.status).toBe("stopped");
  });

  it("starts spans again in a new section, so none covers the notes skipped on the way (SYNC-27)", async () => {
    const t = setup();
    await t.ra.play(loc("p2", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    t.say(t.spoken[0]!, true);
    await vi.advanceTimersByTimeAsync(PAUSES.short);
    t.say(t.spoken.at(-1)!, true);
    expect(t.reports.at(-1)).toEqual(["span", loc("q", 0), loc("q", 7)]);
  });

  it("pauses and resumes from the last word spoken, and changes speed at once", async () => {
    const t = setup();
    await t.ra.play(loc("p1", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    const first = t.spoken[0]!;
    first.onstart?.();
    first.onboundary?.({ name: "word", charIndex: 0 });
    first.onboundary?.({ name: "word", charIndex: 3 });
    t.ra.pause();
    expect(t.ra.status).toBe("paused");
    expect(t.saved.at(-1)).toEqual(loc("p1", 3));
    t.ra.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.at(-1)!.text).toBe("was eighteen forty-six.");
    t.spoken.at(-1)!.onboundary?.({ name: "word", charIndex: 4 });
    expect(t.painted.at(-1)!.word!.start).toEqual(loc("p1", 7));
    t.ra.configure({ rate: 1.5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.spoken.at(-1)).toMatchObject({ text: "eighteen forty-six.", rate: 1.5 });
    t.ra.configure({ rate: 9 });
    expect(t.ra.rate).toBe(3);
  });

  it("sleeps at the end of a sentence after the minutes chosen, or at the end of the section", async () => {
    const t = setup();
    await t.ra.play(loc("p1", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    t.ra.setSleep(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.ra.status).toBe("playing");
    t.say(t.spoken.at(-1)!, true);
    expect(t.ra.status).toBe("stopped");
    const u = setup();
    await u.ra.play(loc("p2", 0), "s1");
    await vi.advanceTimersByTimeAsync(0);
    u.ra.setSleep("section");
    u.say(u.spoken[0]!, true);
    await vi.advanceTimersByTimeAsync(PAUSES.short);
    expect(u.ra.status).toBe("stopped");
  });
});

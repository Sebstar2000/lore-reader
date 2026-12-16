// SPDX-License-Identifier: MPL-2.0
// Timing tracks and the one conversion between audio position and locator (audio §6, AUD-30, AUD-I6). The
// web, Swift and server versions pass the same vectors (api/audio/timing-vectors.json). The engine uses the
// same lookups for read-along (ENG-33), so what is highlighted and where playback resumes never disagree.
import type { Locator, TextRange } from "./canonical.ts";

export interface TimingWord {
  offset: number;
  length: number;
  startMs: number;
  endMs: number;
  status: "aligned" | "estimated";
}

export interface TimingSentence {
  offset: number;
  length: number;
  startMs: number;
  endMs: number;
}

/** One block's timings (audio §6). Every word resolves to canonical text of the block (AUD-I1). */
export interface TimingEntry {
  blockId: string;
  startMs: number;
  endMs: number;
  method?: "native" | "forced" | "estimated";
  coverage?: number;
  sentences?: TimingSentence[];
  words: TimingWord[];
}

/** The entry whose interval contains the time, else the last one started; null before the first. */
function entryAt(entries: readonly TimingEntry[], ms: number): TimingEntry | null {
  let hit: TimingEntry | null = null;
  for (const e of entries) {
    if (e.startMs > ms) break;
    hit = e;
    if (ms < e.endMs) break;
  }
  return hit;
}

function lastStarted<T extends { startMs: number; endMs: number }>(
  items: readonly T[] | undefined,
  ms: number,
): T | null {
  let hit: T | null = null;
  for (const x of items ?? []) {
    if (x.startMs > ms) break;
    hit = x;
    if (ms < x.endMs) break;
  }
  return hit;
}

/**
 * Audio → locator (AUD-30): the word whose interval contains the time, else the last word started, else the
 * start of the block. Before the first entry: the start of the first block. Null for an empty track.
 */
export function audioToLocator(entries: readonly TimingEntry[], ms: number): Locator | null {
  const first = entries[0];
  if (!first) return null;
  const e = entryAt(entries, ms);
  if (!e) return { blockId: first.blockId, offset: 0 };
  const w = lastStarted(e.words, ms);
  return { blockId: e.blockId, offset: w ? w.offset : 0 };
}

/**
 * Locator → audio (AUD-30): the start of the word at or before the offset, else the start of the next
 * narrated block. `seqOf` orders blocks the track does not cover. Null past the last narrated block.
 */
export function locatorToAudio(
  entries: readonly TimingEntry[],
  at: Locator,
  seqOf: (blockId: string) => number | undefined,
): number | null {
  const own = entries.find((e) => e.blockId === at.blockId);
  if (own) {
    let hit: TimingWord | undefined;
    for (const w of own.words) {
      if (w.offset > at.offset) break;
      hit = w;
    }
    if (hit) return hit.startMs;
    // Before the block's first word: the block's own start is the next narrated start.
    return own.startMs;
  }
  const seq = seqOf(at.blockId);
  if (seq === undefined) return null;
  const next = entries.find((e) => (seqOf(e.blockId) ?? -Infinity) > seq);
  return next ? next.startMs : null;
}

/** What read-along highlights at a time (ENG-33): the word and sentence being spoken, as ranges. */
export function spokenAt(
  entries: readonly TimingEntry[],
  ms: number,
): { word: TextRange | null; sentence: TextRange | null } {
  const e = entryAt(entries, ms);
  if (!e || ms >= e.endMs) return { word: null, sentence: null };
  const w = e.words.find((x) => x.startMs <= ms && ms < x.endMs) ?? null;
  const s = e.sentences?.find((x) => x.startMs <= ms && ms < x.endMs) ?? null;
  const range = (offset: number, length: number): TextRange => ({
    start: { blockId: e.blockId, offset },
    end: { blockId: e.blockId, offset: offset + length },
  });
  return { word: w && range(w.offset, w.length), sentence: s && range(s.offset, s.length) };
}

/** The next time after `ms` at which `spokenAt` can change, or null when nothing more changes. */
export function nextChangeAfter(entries: readonly TimingEntry[], ms: number): number | null {
  let best: number | null = null;
  const consider = (t: number): void => {
    if (t > ms && (best === null || t < best)) best = t;
  };
  for (const e of entries) {
    if (e.endMs <= ms) continue;
    consider(e.startMs);
    consider(e.endMs);
    for (const w of e.words) {
      consider(w.startMs);
      consider(w.endMs);
    }
    for (const s of e.sentences ?? []) {
      consider(s.startMs);
      consider(s.endMs);
    }
    if (best !== null && e.startMs > best) break;
  }
  return best;
}

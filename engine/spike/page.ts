// SPDX-License-Identifier: MPL-2.0
// The spike page: opens one base on one book and measures it. Driven by measure.ts.
import { type Book, pageQuality, type SpikeAdapter, twoFrames } from "./common.ts";
import { openFoliate } from "./foliate.ts";
import { openOwn } from "./own.ts";
import { openReadium } from "./readium.ts";

const bases: Record<string, (c: HTMLElement, b: Book) => Promise<SpikeAdapter>> = {
  readium: openReadium,
  foliate: openFoliate,
  own: openOwn,
};

const within = <T>(ms: number, p: Promise<T>, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms))]);

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

(window as unknown as { runSpike: unknown }).runSpike = async (base: string, book: Book, turns: number) => {
  const container = document.getElementById("reader")!;
  const heap = (): number =>
    Math.round(
      ((performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6,
    );
  const t0 = performance.now();
  const a = await within(20000, bases[base]!(container, book), "open");
  await twoFrames();
  const openMs = Math.round(performance.now() - t0);
  const heapOpen = heap();
  const turnMs: number[] = [];
  const quality = { pages: 0, lines: 0, clipped: 0, stranded: 0, empty: 0, stuck: 0 };
  let moved = 0;
  for (let i = 0; i < turns; i++) {
    const t = performance.now();
    let ok = false;
    try {
      ok = await within(5000, a.next(), "page turn");
    } catch {
      quality.stuck++;
    }
    turnMs.push(performance.now() - t);
    if (!ok) break;
    moved++;
    const q = pageQuality(a);
    quality.pages++;
    quality.lines += q.lines;
    quality.clipped += q.clipped;
    quality.stranded += q.stranded;
    if (q.visibleText === 0) quality.empty++;
  }
  const heapTurns = heap();
  const th = performance.now();
  let highlightMs = -1;
  try {
    await within(10000, a.highlight(500), "highlight");
    highlightMs = Math.round(performance.now() - th);
  } catch (e) {
    console.error(e);
  }
  return {
    base: a.name,
    openMs,
    turns: moved,
    turnMedian: pct(turnMs, 50),
    turnP95: pct(turnMs, 95),
    ...quality,
    highlight500Ms: highlightMs,
    heapOpenMb: heapOpen,
    heapAfterTurnsMb: heapTurns,
  };
};

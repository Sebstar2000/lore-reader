// SPDX-License-Identifier: AGPL-3.0-only
// Performance targets (BND-45) on a generated 300,000-word book: p95 of `resolve`'s computation, a bounded
// knowledge query, the future-terms set for a new boundary key, and screening overhead per 1,000 output
// tokens. The book and its knowledge are generated in memory (invented words only), so the numbers measure
// the boundary code, not the database; the service adds one indexed reading-state read per book.
import { describe, expect, it } from "vitest";
import type { Point } from "@lore/api";
import { computeBoundary, type BookInput } from "./core.ts";
import type { EntityItem, FactItem, KnowledgeSource } from "./knowledge.ts";
import { BoundedData } from "./layer.ts";
import { buildTermIndex } from "./terms.ts";
import { tinyView } from "./testing.ts";
import { Assembler } from "../context/assemble.ts";
import { recipes } from "../context/recipes.ts";

const syllables = ["ka", "lo", "ve", "ri", "son", "dal", "mer", "tu", "ga", "fen", "or", "wis"];
function word(n: number): string {
  let s = "";
  for (let i = 0; i < 3; i++) s += syllables[(n * (7 + i * 5) + i) % syllables.length];
  return s;
}
const names = Array.from({ length: 1500 }, (_, i) => {
  const w = `${word(i * 13 + 5)}${syllables[i % 12]}${i}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)]!);
  return w[0]!.toUpperCase() + w.slice(1);
});

// 120 chapters x 50 paragraphs x 50 words = 300,000 words. Names are introduced steadily through the book.
const chapters = Array.from({ length: 120 }, (_, c) => ({
  title: `Chapter ${c + 1}`,
  paras: Array.from({ length: 50 }, (_, p) => {
    const words = Array.from({ length: 48 }, (_, k) => word(c * 997 + p * 31 + k));
    const n = (c * 50 + p) % names.length;
    return `${words.slice(0, 20).join(" ")} with ${names[n]} and ${names[(n * 7) % names.length]} ${words.slice(20).join(" ")}.`;
  }),
}));
const view = tinyView(chapters, "big", "cv-big");

/**
 * `BND_PERF=1 pnpm test server/src/boundary/performance` is the gate: it runs alone (its own step in CI) and
 * holds one batch to the exact targets. Beside the other test files this is only a smoke test, with three times
 * the target.
 */
const headroom = process.env["BND_PERF"] ? 1 : 3;
const target = (ms: number): number => ms * headroom;

/**
 * On shared cores two pauses by the scheduler in one batch of 25 are enough to lift its p95 past any limit,
 * however fast the code is, so the smoke test takes the best of three batches and prints all of them. It can miss
 * a slowdown that comes and goes; the gate above does not take a best.
 */
const batches = process.env["BND_PERF"] ? 1 : 3;

async function p95(f: () => unknown, runs = 25): Promise<number> {
  // Warm up first: the targets are for a running server, not a cold start.
  for (let i = 0; i < 3; i++) await f();
  const all: number[] = [];
  for (let b = 0; b < batches; b++) {
    const t: number[] = [];
    for (let i = 0; i < runs; i++) {
      const s = performance.now();
      await f();
      t.push(performance.now() - s);
    }
    t.sort((x, y) => x - y);
    all.push(t[Math.floor(runs * 0.95)]!);
  }
  process.stderr.write(`p95 by batch: ${all.map((x) => x.toFixed(2)).join(", ")} ms\n`);
  return Math.min(...all);
}

describe("performance targets (BND-45)", { tags: ["unit"] }, () => {
  const built = performance.now();
  const terms = buildTermIndex(view, []);
  const buildMs = performance.now() - built;
  const entities: EntityItem[] = names.map((n, i) => ({
    id: `e${i}`,
    kind: "narrative.character",
    name: n,
    firstSeen: { seq: i * 3, offset: 10 },
    citations: [{ start: { seq: i * 3, offset: 0 }, end: { seq: i * 3, offset: 10 } }],
  }));
  const facts: FactItem[] = Array.from({ length: 30_000 }, (_, i) => ({
    id: `f${i}`,
    facet: "narrative",
    type: "narrative.event",
    entities: [`e${i % names.length}`],
    learnedAt: { seq: i % view.blocks.length, offset: 5 },
    citations: [{ start: { seq: i % view.blocks.length, offset: 0 }, end: { seq: i % view.blocks.length, offset: 5 } }],
    scope: "bounded",
    provenance: "text",
    payload: {},
  }));
  const knowledge: KnowledgeSource = {
    entities: () => entities,
    aliases: () => [],
    facts: () => facts,
    snapshots: () => [],
  };
  const d = new BoundedData({
    view: () => view,
    knowledge,
    terms: () => terms,
    exemptions: () => new Set(),
    reveals: () => [],
  });
  const input = (frontier: Point): BookInput => ({
    view,
    policy: "progressive",
    frontier,
    position: frontier,
    storedRange: { start: frontier, end: { seq: frontier.seq + 2, offset: 0 } },
    hint: null,
    reachedUnits: [],
    toleranceChars: 1500,
  });
  let n = 0;
  const boundary = () => {
    n++;
    return computeBoundary({
      userId: "u",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [input({ seq: 1000 + (n % 3000), offset: 3 })],
    });
  };

  it("has a 300,000-word book with a realistic term index", () => {
    const words = view.blocks.reduce((k, b) => k + b.text.split(" ").length, 0);
    expect(words).toBeGreaterThanOrEqual(300_000);
    expect(terms.length).toBeGreaterThanOrEqual(names.length);
    // Not a BND-45 target: building the index runs once per content version, off the request path.
    if (process.env["BND_PERF"])
      process.stderr.write(`term index build ${buildMs.toFixed(0)} ms, ${terms.length} terms\n`);
    expect(buildMs).toBeLessThan(10_000);
  });

  it("resolves within 20 ms at p95", async () => {
    expect(await p95(() => void boundary())).toBeLessThan(target(20));
  });

  it("answers a bounded query within 30 ms at p95", async () => {
    expect(await p95(() => void d.facts(boundary(), { entityIds: ["e7", "e8"] }))).toBeLessThan(target(30));
    expect(await p95(() => void d.entities(boundary()))).toBeLessThan(target(30));
  });

  it("builds the future-terms set for a new boundary key within 50 ms at p95", async () => {
    expect(await p95(() => void d.futureTerms(boundary()))).toBeLessThan(target(50));
  });

  it("screens with under 5 ms of overhead per 1,000 output tokens", async () => {
    const b = boundary();
    const make = d.screen(b)!;
    // About 1,000 tokens of ordinary answer text, streamed in small chunks, with no future term.
    const answer = Array.from({ length: 750 }, (_, i) => (i % 9 === 0 ? `${word(i)}.` : word(i))).join(" ");
    const chunks = answer.match(/.{1,12}/gs)!;
    const t = await p95(() => {
      const s = make();
      for (const c of chunks) if (s.push(c).hit) throw new Error("unexpected hit");
      s.end();
    });
    expect(t).toBeLessThan(target(5));
  });

  it("assembles a context for one book within 300 ms at p95, excluding provider calls (M13)", async () => {
    const engine = new Assembler({ bounded: d });
    let q = 0;
    const t = await p95(() =>
      engine.assemble({
        voice: { id: "book:big", identity: "book", stance: "default", persona: { snapshots: [], facts: [] } },
        rules: { text: "Answer from the passages.", templates: [] },
        boundary: boundary(),
        question: `What happened with ${names[q++ % 50]} and ${word(q)}?`,
        recipe: recipes.chat,
      }),
    );
    expect(t).toBeLessThan(target(300));
  });
});

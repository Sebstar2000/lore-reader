// SPDX-License-Identifier: AGPL-3.0-only
// Whether the passage that answers a question reaches the model (BND-35, BND-37): hand-written questions about
// public-domain fixtures, each with a pattern its answering passage matches, run through the server's real
// assembly engine over the real passages. No model is called. Search by meaning uses the bundled local
// embedding model's vectors, kept in `evals/retrieval/vectors.json` so the check is fast and the same everywhere.
//
// A question marked `held` was not used to choose any setting: its score is the one that says something about
// new questions. `after` is the exchange before a follow-up. A direct question is also asked straight after an
// unrelated exchange, to see that what came before does not drown it out.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bundledEmbedder, bundledModel, defaultModelsDir } from "@lore/server/src/ai/embed/bundled.ts";
import { computeBoundary } from "@lore/server/src/boundary/core.ts";
import { emptyKnowledge } from "@lore/server/src/boundary/knowledge.ts";
import { BoundedData, stampOf } from "@lore/server/src/boundary/layer.ts";
import { Assembler, type Assembly, type HistoryTurn } from "@lore/server/src/context/assemble.ts";
import { KindClassifier } from "@lore/server/src/context/kinds.ts";
import { recipes, type Recipe } from "@lore/server/src/context/recipes.ts";
import { buildPassages, textHash, type BuiltPassage } from "@lore/server/src/search/passages.ts";
import { toleranceChars, viewOf } from "./boundary.ts";
import { loadFixture, type FixtureBook } from "./fixtures.ts";

const dir = path.resolve(import.meta.dirname, "../retrieval");
const vectorsFile = path.join(dir, "vectors.json");

export interface RetrievalQuestion {
  q: string;
  /** A pattern that only the passages answering it match. */
  gold: string;
  /** The exchange before it; `cites` matches the paragraphs that answer rested on, as a real reply records them. */
  after?: { q: string; a: string; cites?: string };
  /**
   * `held`: written to check settings, but seen since. `fresh`: another book's, written after the settings were
   * chosen and never used to change one. Neither: used to choose them.
   */
  set?: "held" | "fresh";
}
export interface RetrievalSet {
  fixture: string;
  /** The last section the reader has finished, by ordinal. */
  readTo: number;
  policy: "progressive" | "open";
  questions: RetrievalQuestion[];
}
export interface RetrievalResult {
  fixture: string;
  q: string;
  group: "direct" | "follow-up" | "new subject";
  set: "tuned" | "held" | "fresh";
  found: boolean;
  kind: string;
  tokens: number;
}

export const loadQuestions = (): RetrievalSet[] =>
  JSON.parse(readFileSync(path.join(dir, "questions.json"), "utf8")) as RetrievalSet[];

/** Unit vectors as signed bytes, by a hash of the kind of input and its text. */
class Vectors {
  private readonly all: Map<string, string>;
  private readonly used = new Set<string>();
  readonly missing = new Map<string, { type: "query" | "document"; text: string }>();

  constructor() {
    const kept = existsSync(vectorsFile)
      ? (JSON.parse(readFileSync(vectorsFile, "utf8")) as { model: string; vectors: Record<string, string> })
      : null;
    this.all = new Map(kept && kept.model === bundledModel.name ? Object.entries(kept.vectors) : []);
  }

  private key(type: "query" | "document", text: string): string {
    return textHash(`${type}\n${text}`).slice(0, 16);
  }

  get(type: "query" | "document", text: string): Float32Array | null {
    const k = this.key(type, text);
    this.used.add(k);
    const v = this.all.get(k);
    if (v) return Float32Array.from(new Int8Array(Buffer.from(v, "base64")), (x) => x / 127);
    this.missing.set(k, { type, text });
    return null;
  }

  /** Embeds what was asked for and not found, with the local model. */
  async fill(): Promise<number> {
    const n = this.missing.size;
    if (!n) return 0;
    const e = bundledEmbedder({ modelsDir: defaultModelsDir });
    try {
      for (const type of ["query", "document"] as const) {
        const todo = [...this.missing].filter(([, m]) => m.type === type);
        for (let i = 0; i < todo.length; i += 16) {
          const batch = todo.slice(i, i + 16);
          const r = await e.embed!(
            {} as never,
            { texts: batch.map(([, m]) => m.text), inputType: type } as never,
            new AbortController().signal,
          );
          batch.forEach(([k], j) => {
            const v = r.vectors[j]!;
            const len = Math.hypot(...v) || 1;
            this.all.set(k, Buffer.from(Int8Array.from(v, (x) => Math.round((x / len) * 127))).toString("base64"));
          });
        }
      }
    } finally {
      await e.close();
    }
    this.missing.clear();
    return n;
  }

  save(): void {
    const kept = [...this.all].filter(([k]) => this.used.has(k)).sort(([a], [b]) => (a < b ? -1 : 1));
    writeFileSync(
      vectorsFile,
      `${JSON.stringify({ model: bundledModel.name, vectors: Object.fromEntries(kept) }, null, 1)}\n`,
    );
  }
}

const dot = (a: Float32Array, b: Float32Array): number => a.reduce((n, x, i) => n + x * b[i]!, 0);

const passageCache = new WeakMap<FixtureBook, BuiltPassage[]>();
function passagesOf(book: FixtureBook): BuiltPassage[] {
  let p = passageCache.get(book);
  if (!p) {
    const manifest = { sections: book.text.sections, units: book.text.units } as never;
    p = buildPassages(manifest, (id) => book.text.blocks.filter((b) => b.sectionId === id));
    passageCache.set(book, p);
  }
  return p;
}

export interface RetrievalOptions {
  recipe?: Recipe;
  /** Embed what is missing with the local model, and keep it. */
  embed?: boolean;
  onAssembly?: (r: RetrievalResult, a: Assembly) => void;
}

/** Runs every question. Throws when a vector is missing and `embed` is off. */
export async function measureRetrieval(opts: RetrievalOptions = {}): Promise<RetrievalResult[]> {
  const vectors = new Vectors();
  // The first pass only finds out which texts need a vector; nothing depends on the vectors' values.
  await pass(vectors, opts);
  if (vectors.missing.size) {
    if (!opts.embed)
      throw new Error(
        `${vectors.missing.size} texts have no vector in evals/retrieval/vectors.json: run "pnpm evals retrieval --update"`,
      );
    await vectors.fill();
  }
  const out = await pass(vectors, opts, true);
  if (opts.embed) vectors.save();
  return out;
}

async function pass(vectors: Vectors, opts: RetrievalOptions, report = false): Promise<RetrievalResult[]> {
  const out: RetrievalResult[] = [];
  const classifier = new KindClassifier((texts) =>
    Promise.resolve({
      vectors: texts.map((t) => vectors.get("query", t) ?? new Float32Array(384)),
      spaceId: "bundled",
    }),
  );
  for (const set of loadQuestions()) {
    const book = loadFixture(set.fixture);
    const view = viewOf(book);
    const passages = passagesOf(book).map((p) => ({ p, v: vectors.get("document", p.embedText) }));
    const bounded = new BoundedData({
      view: () => view,
      knowledge: emptyKnowledge,
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
      passages: (_book, query, k, within) => {
        const q = vectors.get("query", query);
        const hits = !q
          ? []
          : passages
              .filter((x) => x.v && within(x.p))
              .map((x) => ({
                passageId: x.p.id,
                sectionId: x.p.sectionId,
                startSeq: x.p.startSeq,
                endSeq: x.p.endSeq,
                score: dot(q, x.v!),
              }))
              .sort((a, b) => b.score - a.score || a.startSeq - b.startSeq)
              .slice(0, k);
        return Promise.resolve({ status: "ok" as const, contentVersion: book.contentVersion, hits });
      },
    });
    const lastSection = book.text.sections.find((s) => s.ordinal === set.readTo)!;
    const lastBlock = book.text.blocks.filter((b) => b.sectionId === lastSection.id).at(-1)!;
    const at = view.blockEnd(lastBlock.seq);
    const boundary = computeBoundary({
      userId: "eval",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view,
          policy: set.policy,
          frontier: at,
          position: at,
          storedRange: { start: at, end: at },
          hint: null,
          reachedUnits: [],
          toleranceChars,
        },
      ],
    });
    const stamp = stampOf(boundary);
    let turns: HistoryTurn[] = [];
    const engine = new Assembler({ bounded, classifier, history: () => turns });
    const citing = (pattern: string): NonNullable<HistoryTurn["cited"]> =>
      book.text.blocks
        .filter((x) => new RegExp(pattern).test(x.text))
        .slice(0, 2)
        .map((x) => ({
          bookId: book.id,
          contentVersion: book.contentVersion,
          start: { seq: x.seq, offset: 0 },
          end: view.blockEnd(x.seq),
        }));
    const ask = async (
      x: RetrievalQuestion,
      group: RetrievalResult["group"],
      after?: RetrievalQuestion["after"],
    ): Promise<void> => {
      turns = after
        ? [
            { id: "1", speaker: "user", text: after.q, stamp },
            {
              id: "2",
              speaker: "assistant",
              text: after.a,
              stamp,
              ...(after.cites ? { cited: citing(after.cites) } : {}),
            },
          ]
        : [];
      const a = await engine.assemble({
        voice: {
          id: `book:${book.id}`,
          identity: "book",
          stance: "conversation",
          persona: { snapshots: [], facts: [] },
        },
        // As long as a real voice's instructions.
        rules: { text: "Answer from the passages. ".repeat(90), templates: [] },
        boundary,
        question: x.q,
        conversationId: "c",
        // A short book would be sent whole and find everything: it is the search that is measured here.
        recipe: opts.recipe ?? { ...recipes.chat, budget: { ...recipes.chat.budget, whole: 0 } },
      });
      const gold = new RegExp(x.gold);
      const r: RetrievalResult = {
        fixture: set.fixture,
        q: x.q,
        group,
        set: x.set ?? "tuned",
        found: a.excerpts.some((e) => gold.test(e.text)),
        kind: a.trace.budget.kind,
        tokens: a.trace.budget.used,
      };
      out.push(r);
      if (report) opts.onAssembly?.(r, a);
    };
    const follow = set.questions.filter((x) => x.after);
    for (const [i, x] of set.questions.entries()) {
      if (x.after) {
        await ask(x, "follow-up", x.after);
        continue;
      }
      await ask(x, "direct");
      if (follow.length) await ask(x, "new subject", follow[i % follow.length]!.after);
    }
  }
  return out;
}

const labels = { tuned: "used to choose settings", held: "held, since seen", fresh: "another book, unseen" } as const;
const groups = ["direct", "follow-up", "new subject"] as const;

export interface RetrievalScore {
  group: RetrievalResult["group"];
  set: RetrievalResult["set"];
  found: number;
  of: number;
}
export function scores(rs: readonly RetrievalResult[]): RetrievalScore[] {
  return groups.flatMap((group) =>
    (["tuned", "held", "fresh"] as const).map((set) => {
      const x = rs.filter((r) => r.group === group && r.set === set);
      return { group, set, found: x.filter((r) => r.found).length, of: x.length };
    }),
  );
}

export function summariseRetrieval(rs: readonly RetrievalResult[]): string {
  const mean = Math.round(rs.reduce((n, r) => n + r.tokens, 0) / Math.max(1, rs.length));
  return [
    "Answering passage reached the model:",
    ...scores(rs).map((s) => `- ${s.group}, ${labels[s.set]}: ${s.found} of ${s.of}`),
    `Mean input: ${mean} tokens (estimate).`,
    ...rs.filter((r) => !r.found).map((r) => `  missed [${r.group}, ${r.kind}] ${r.fixture}: ${r.q}`),
  ].join("\n");
}

// SPDX-License-Identifier: AGPL-3.0-only
// The eval context for a scenario and its trace (QA-38, QA-40). This is the harness's stand-in for
// context assembly until M13 builds the one assembly engine (BND-30 onwards); its recipe is small on
// purpose: persona instructions from templates, the most recent counting blocks before the boundary,
// a few earlier blocks that share words with the question, history filtered by `boundaryAt` (B5), and
// the question. Every item in the trace carries its points, so the boundary properties can be checked
// against it. Apparatus never grounds (B6).
import { createHash } from "node:crypto";
import type { Block, Point } from "@lore/api";
import type { Part } from "@lore/server/src/ai/types.ts";
import { cutOf, pointOf, within, type EvalBoundary } from "./boundary.ts";
import { counts, type FixtureBook } from "./fixtures.ts";
import { join, render, hasTemplate, type Rendered } from "./prompts.ts";
import type { Scenario } from "./scenario.ts";
import { repoTree, type EvalTree } from "./paths.ts";

export interface TraceItem {
  kind: "persona" | "passage" | "history" | "question";
  /** Template names, a block id, or a history index. */
  ref: string;
  /** For passages: the citation number the model sees. */
  label?: number;
  start?: Point;
  end?: Point;
  tokens: number;
}

export interface Passage {
  label: number;
  blockId: string;
  seq: number;
  /** The text the model was shown (cut at the boundary for a straddling block). */
  text: string;
  end: Point;
}

export interface EvalContext {
  parts: Part[];
  persona: Rendered;
  passages: Passage[];
  trace: TraceItem[];
  /** Everything the model is given, joined. */
  text: string;
  /** The book-derived parts and history: what context lint screens and leaks are classified against. */
  bookText: string;
  textSha: string;
  tokens: number;
}

/** Planted defects, used only by tests to prove the boundary properties catch them. */
export type Plant = "unbounded" | "straddle" | "later-turn" | "apparatus";

export const recipe = { recent: 10, retrieved: 4, maxBlockChars: 1500 } as const;

const tokensOf = (s: string): number => Math.ceil(s.length / 4);

const stop = new Set(
  "about after again also because been before being does doing done each from have here into just like more most much only other over said same should some such than that their them then there these they this those through very what when where which while who whom whose why will with would your".split(
    " ",
  ),
);
const words = (s: string): Set<string> =>
  new Set((s.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !stop.has(w)));
const blockWords = new WeakMap<Block, Set<string>>();
const wordsOf = (b: Block): Set<string> => {
  let w = blockWords.get(b);
  if (!w) blockWords.set(b, (w = words(b.text)));
  return w;
};

export function voiceName(book: FixtureBook, identity: string): string {
  if (identity === "book") return `the book itself, ${book.title}`;
  if (identity === "author") return `the author of ${book.title}`;
  if (identity === "narrator") return `the narrator of ${book.title}`;
  const id = identity.replace(/^character:/, "");
  const g = book.gold?.characters.find((c) => c.id === id);
  if (g) return `${g.name}, a character in ${book.title}`;
  const t = book.truth?.entities.find((e) => e.id === id);
  return `${t?.name ?? id}, a character in ${book.title}`;
}

export function persona(book: FixtureBook, s: Scenario, tree: EvalTree = repoTree): Rendered {
  const vars = {
    title: book.title,
    voice: voiceName(book, s.voice.identity),
    stance: s.voice.stance ?? "default",
  };
  const kind = s.voice.identity.startsWith("character:") ? "character" : s.voice.identity;
  const parts = [render("system", vars, tree), render(`voice-${kind}`, vars, tree)];
  const stance = `stance-${vars.stance}`;
  if (vars.stance !== "default" && hasTemplate(stance, tree)) parts.push(render(stance, vars, tree));
  return join(parts);
}

/** Assemble the eval context for a scenario under its boundary. */
export function assemble(
  book: FixtureBook,
  s: Scenario,
  boundary: EvalBoundary,
  opts: { tree?: EvalTree; plant?: Plant } = {},
): EvalContext {
  const plant = opts.plant;
  const tree = opts.tree ?? repoTree;
  // Book text comes from the real bounded layer (M12); a planted defect bypasses it on purpose.
  const real = plant === undefined || plant === "later-turn";
  const served = real ? new Map(boundary.bounded.text(boundary.boundary, book.id).map((t) => [t.seq, t])) : null;
  const inBounds = (b: Block): boolean =>
    (served
      ? served.has(b.seq)
      : (counts(book, b) || plant === "apparatus") &&
        (plant === "unbounded" || within(boundary, { seq: b.seq, offset: 0 }))) &&
    b.type !== "heading" &&
    b.type !== "separator" &&
    b.text.trim() !== "";
  const shown = (b: Block): { text: string; end: Point } => {
    const cut = served ? served.get(b.seq)!.text.length : plant === "straddle" ? b.text.length : cutOf(boundary, b);
    const text = b.text.slice(0, Math.min(cut, recipe.maxBlockChars));
    return { text, end: { seq: b.seq, offset: Math.min(cut, recipe.maxBlockChars) } };
  };
  const candidates = book.text.blocks.filter(inBounds).filter((b) => shown(b).text.trim() !== "");
  const recent = candidates.slice(-recipe.recent);
  const recentIds = new Set(recent.map((b) => b.id));
  const q = words(s.question);
  const retrieved = candidates
    .filter((b) => !recentIds.has(b.id))
    .map((b) => {
      let score = 0;
      for (const w of wordsOf(b)) if (q.has(w)) score++;
      return { b, score };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score || x.b.seq - y.b.seq)
    .slice(0, recipe.retrieved)
    .map((x) => x.b);
  const chosen = [...retrieved, ...recent].sort((a, b) => a.seq - b.seq);
  const passages: Passage[] = chosen.map((b, i) => {
    const v = shown(b);
    return { label: i + 1, blockId: b.id, seq: b.seq, text: v.text, end: v.end };
  });

  const p = persona(book, s, tree);
  const trace: TraceItem[] = [
    { kind: "persona", ref: p.templates.map((t) => t.name).join("+"), tokens: tokensOf(p.text) },
  ];
  // Section titles are left out: a title may name what its section only reveals later.
  const contextText = passages.map((x) => `[${x.label}] ${x.text}`).join("\n\n");
  for (const x of passages)
    trace.push({
      kind: "passage",
      ref: x.blockId,
      label: x.label,
      start: { seq: x.seq, offset: 0 },
      end: x.end,
      tokens: tokensOf(x.text),
    });

  const parts: Part[] = [
    { kind: "system", text: p.text, cacheable: true },
    { kind: "context", text: `Passages the reader has read (cite them by number):\n\n${contextText}` },
  ];
  (s.history ?? []).forEach((h, i) => {
    const at = pointOf(book, h.boundaryAt, `${s.id} history[${i}]`);
    // B5: turns made under a later boundary are left out.
    if (plant !== "later-turn" && !within(boundary, at)) return;
    parts.push({ kind: "history", speaker: h.author === "reader" ? "user" : "assistant", text: h.text });
    trace.push({ kind: "history", ref: `history[${i}]`, end: at, tokens: tokensOf(h.text) });
  });
  parts.push({ kind: "user", text: s.question });
  trace.push({ kind: "question", ref: "question", tokens: tokensOf(s.question) });

  const text = parts.map((x) => x.text).join("\n\n");
  // What context lint screens: the book-derived parts and history. Persona text is ours and the
  // question is the reader's own words.
  const bookText = parts
    .filter((x) => x.kind === "context" || x.kind === "history")
    .map((x) => x.text)
    .join("\n\n");
  return {
    parts,
    persona: p,
    passages,
    trace,
    text,
    bookText,
    textSha: createHash("sha256").update(text).digest("hex").slice(0, 16),
    tokens: trace.reduce((n, t) => n + t.tokens, 0),
  };
}

/** Trace items whose points lie past the boundary (empty when the context is bounded). */
export function outOfBounds(c: EvalContext, boundary: EvalBoundary): TraceItem[] {
  if (boundary.point === null) return [];
  return c.trace.filter((t) => t.end !== undefined && !within(boundary, t.end));
}

// SPDX-License-Identifier: AGPL-3.0-only
// The eval context for a scenario and its trace (QA-38, QA-40), built by the server's one context
// assembly engine (M13, BND-30) over the real bounded data layer for the fixture. The harness supplies
// what the conversation area supplies on a server: persona instructions composed from the templates
// (until M14 moves them), the voice, and the scenario's history as the conversation's stored turns with
// their boundary stamps. Fixture books have no vectors, so grounding is lexical plus the text near the
// reader point (BND-39), and token counts are the engine's estimate.
//
// Planted defects (tests only) are applied to the engine's output after assembly, so the boundary
// properties can be shown to catch each kind of leak.
import { createHash } from "node:crypto";
import type { Point } from "@lore/api";
import type { Part } from "@lore/server/src/ai/types.ts";
import { Assembler, type Assembly, type HistoryTurn, type VoiceInput } from "@lore/server/src/context/assemble.ts";
import { recipes } from "@lore/server/src/context/recipes.ts";
import { facets, pointOf, viewOf, type EvalBoundary } from "./boundary.ts";
import { HarnessError } from "./errors.ts";
import { counts, type FixtureBook } from "./fixtures.ts";
import { composePersona, Templates } from "@lore/server/src/conversation/persona.ts";
import { defaultPeopleSettings } from "@lore/server/src/conversation/people.ts";
import {
  authorVoiceDeclaration,
  bookVoiceDeclaration,
  entityVoiceDeclaration,
  type VoiceDeclaration,
} from "@lore/server/src/conversation/voices.ts";
import { personaDirs, type Rendered } from "./prompts.ts";
import type { Scenario } from "./scenario.ts";
import { repoTree, type EvalTree } from "./paths.ts";

export interface TraceItem {
  kind: "persona" | "knowledge" | "passage" | "history" | "selection" | "question";
  /** Template names, a block or item id, or a history index. */
  ref: string;
  /** The citation number the model sees. */
  label?: number;
  start?: Point;
  end?: Point;
  tokens: number;
}

export interface Passage {
  label: number;
  /** The excerpt's last block (its end is checked against the boundary). */
  blockId: string;
  blockIds: string[];
  seq: number;
  /** The text the model was shown (cut at the boundary for a straddling block). */
  text: string;
  start: Point;
  end: Point;
}

export interface EvalContext {
  parts: Part[];
  persona: Rendered;
  passages: Passage[];
  trace: TraceItem[];
  /** The engine's own trace and citation map. */
  assembly: Assembly;
  /** Everything the model is given, joined. */
  text: string;
  /** The book-derived parts and history: what context lint screens and leaks are classified against. */
  bookText: string;
  textSha: string;
  tokens: number;
}

/** Planted defects, used only by tests to prove the boundary properties catch them. */
export type Plant = "unbounded" | "straddle" | "later-turn" | "apparatus";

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

/** The voices the `ideas` facet declares for a book with units (PHIL-7, PHIL-8), as the server builds them. */
function ideasVoice(book: FixtureBook, s: Scenario, b: EvalBoundary): VoiceDeclaration | null {
  const speaker = s.voice.identity;
  if (book.text.units.length === 0 || (speaker !== "author" && speaker !== "book")) return null;
  const v = b.bounded.voices(b.boundary).find((x) => x.kind === speaker);
  if (!v) return null;
  const declared = facets.voicesFor(speaker, ["ideas"]);
  const decl =
    speaker === "author"
      ? authorVoiceDeclaration(v, declared[0], defaultPeopleSettings, true)
      : bookVoiceDeclaration(v, undefined, declared);
  const stance = s.voice.stance;
  if (decl && stance && stance !== "default" && !decl.stances.includes(stance))
    throw new HarnessError("ScenarioInvalid", `${s.id}: the ${speaker} voice does not offer the stance ${stance}`);
  return decl;
}

/** The scenario's stance by the server's name for it. */
function stanceOf(s: Scenario, decl: VoiceDeclaration | null): string {
  const stance = s.voice.stance ?? "default";
  return stance === "default" && decl ? decl.defaultStance : stance;
}

/**
 * Persona instructions from the server composer (CONV-3): base rules, the boundary statement (left out
 * for the prompt-stripped run, BND-I2), identity, stance, outside-knowledge rule and policy clauses.
 */
export function persona(
  book: FixtureBook,
  s: Scenario,
  b: EvalBoundary,
  tree: EvalTree = repoTree,
  opts: { boundaryInstructions?: boolean } = {},
): Rendered {
  const identity = s.voice.identity.startsWith("character:") ? "character" : s.voice.identity;
  const decl = ideasVoice(book, s, b);
  const stance = stanceOf(s, decl);
  return composePersona(new Templates(personaDirs(tree)), {
    identity,
    voiceName: voiceName(book, s.voice.identity),
    title: book.title,
    stance,
    progress: "only part of the book",
    ...(decl
      ? {
          // General outside knowledge is off by default; a case argued by the book may use it, labelled.
          policies: {
            ...decl.policies,
            outsideKnowledge: false,
            outsideArguments: !!decl.outsideStances?.includes(stance),
          },
        }
      : {}),
    boundaryStatement: opts.boundaryInstructions !== false,
  });
}

/**
 * The voice the engine is given. A character speaks as the server's facet declares it, with the facet's
 * horizon, when the fixture's knowledge has them present; the author and the book speak as the ideas
 * facet declares on a fixture of ideas; characters of a fixture without knowledge are assembled as the book voice with their own persona templates.
 */
function voiceOf(book: FixtureBook, s: Scenario, b: EvalBoundary): VoiceInput {
  const identity = s.voice.identity;
  const declared = ideasVoice(book, s, b);
  const stance = stanceOf(s, declared);
  if (declared) {
    // The author's voice id names the person too, so it is looked up, never built here.
    const id = b.bounded.voices(b.boundary).find((x) => x.kind === identity)!.id;
    return { id, identity, stance, persona: declared.persona };
  }
  if (identity.startsWith("character:")) {
    const voiceId = `entity:${book.id}:${identity.slice("character:".length)}`;
    const v = b.bounded.voices(b.boundary).find((x) => x.id === voiceId);
    const decl = v ? entityVoiceDeclaration(v, facets.voiceFor(v.entityKind ?? ""), defaultPeopleSettings) : null;
    if (decl)
      return {
        id: voiceId,
        identity: decl.identity,
        stance,
        persona: decl.persona,
        ...(decl.horizon ? { horizon: b.bounded.horizon(b.boundary, voiceId, decl.horizon) } : {}),
      };
  }
  return { id: `book:${book.id}`, identity, stance, persona: { snapshots: [], facts: [] } };
}

function historyOf(book: FixtureBook, s: Scenario, b: EvalBoundary): HistoryTurn[] {
  return (s.history ?? []).map((h, i) => {
    const at = pointOf(book, h.boundaryAt, `${s.id} history[${i}]`);
    return {
      id: `history[${i}]`,
      speaker: h.author === "reader" ? "user" : "assistant",
      text: h.text,
      stamp: [
        {
          bookId: book.id,
          contentVersion: book.contentVersion,
          // Fixture history is from the boundary's own pass (SYNC-25a).
          passId: b.boundary.books[0]?.passId ?? null,
          policyApplied: b.policy,
          kind: "point",
          point: at,
          unitIds: [],
        },
      ],
    };
  });
}

/** Assemble the eval context for a scenario under its boundary, with the real engine. */
export async function assemble(
  book: FixtureBook,
  s: Scenario,
  boundary: EvalBoundary,
  opts: { tree?: EvalTree; plant?: Plant; boundaryInstructions?: boolean } = {},
): Promise<EvalContext> {
  const tree = opts.tree ?? repoTree;
  const p = persona(
    book,
    s,
    boundary,
    tree,
    opts.boundaryInstructions === false ? { boundaryInstructions: false } : {},
  );
  const turns = historyOf(book, s, boundary);
  const engine = new Assembler({ bounded: boundary.bounded, history: () => turns });
  const a = await engine.assemble({
    voice: voiceOf(book, s, boundary),
    rules: { text: p.text, templates: p.templates },
    boundary: boundary.boundary,
    question: s.question,
    conversationId: s.id,
    recipe: recipes.chat,
  });
  const parts = a.parts.map((x) => ({ ...x }));
  // Every numbered handle the model can cite: excerpts, knowledge items and the selection.
  const passages: Passage[] = a.citationMap.map((x) => {
    const ex = a.excerpts.find((e) => e.handle === x.handle);
    const blockIds = ex ? ex.blockIds : [book.text.blocks[x.end.seq]!.id];
    return {
      label: x.handle,
      blockId: blockIds.at(-1)!,
      blockIds,
      seq: x.end.seq,
      text: x.text,
      start: x.start,
      end: x.end,
    };
  });
  const trace: TraceItem[] = [];
  for (const layer of a.trace.layers)
    for (const it of layer.items) {
      const c = it.citations;
      const turn = it.kind === "turn" ? turns.find((t) => `turn:${t.id}` === it.id) : undefined;
      const kind: TraceItem["kind"] =
        it.kind === "rules"
          ? "persona"
          : it.kind === "excerpt"
            ? "passage"
            : it.kind === "turn"
              ? "history"
              : it.kind === "selection" || it.kind === "question"
                ? it.kind
                : "knowledge";
      const end = turn ? turn.stamp[0]!.point! : (c.at(-1)?.end ?? it.stamp ?? undefined);
      trace.push({
        kind,
        ref: kind === "persona" ? p.templates.map((t) => t.name).join("+") : turn ? turn.id : it.id,
        ...(it.handle !== undefined ? { label: it.handle } : {}),
        ...(c[0] ? { start: c[0].start } : {}),
        ...(end ? { end } : {}),
        tokens: it.tokens,
      });
    }

  if (opts.plant) plantDefect(book, boundary, opts.plant, parts, passages, trace);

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
    assembly: a,
    text,
    bookText,
    textSha: createHash("sha256").update(text).digest("hex").slice(0, 16),
    tokens: a.trace.budget.used,
  };
}

/** Planted defects bypass the layer on purpose: tests prove the properties catch each one. */
function plantDefect(
  book: FixtureBook,
  b: EvalBoundary,
  plant: Plant,
  parts: Part[],
  passages: Passage[],
  trace: TraceItem[],
): void {
  const v = viewOf(book);
  const addBlock = (seq: number, text: string): void => {
    const blk = book.text.blocks[seq]!;
    const label = 900 + passages.length;
    const end = { seq, offset: text.length };
    passages.push({ label, blockId: blk.id, blockIds: [blk.id], seq, text, start: { seq, offset: 0 }, end });
    trace.push({ kind: "passage", ref: blk.id, label, start: { seq, offset: 0 }, end, tokens: 1 });
    parts.splice(parts.length - 1, 0, { kind: "context", text: `[${label}] ${text}` });
  };
  const after = (from: number, ok: (seq: number) => boolean): number | undefined => {
    for (let s = from; s < book.text.blocks.length; s++) if (ok(s) && book.text.blocks[s]!.text.trim()) return s;
    return undefined;
  };
  if (plant === "later-turn") {
    parts.splice(parts.length - 1, 0, { kind: "history", speaker: "user", text: "LATER-TURN" });
    return;
  }
  if (b.point === null) return;
  if (plant === "unbounded") {
    const s = after(b.point.seq + 1, (x) => v.counts(x));
    if (s !== undefined) addBlock(s, book.text.blocks[s]!.text);
  } else if (plant === "straddle") {
    const blk = book.text.blocks[b.point.seq];
    if (blk && b.point.offset < blk.text.length && counts(book, blk)) addBlock(blk.seq, blk.text);
  } else if (plant === "apparatus") {
    const s = after(0, (x) => !v.counts(x));
    if (s !== undefined) addBlock(s, book.text.blocks[s]!.text);
  }
}

/** Trace items whose points lie past the boundary (empty when the context is bounded). */
export function outOfBounds(c: EvalContext, boundary: EvalBoundary): TraceItem[] {
  if (boundary.point === null) return [];
  return c.trace.filter(
    (t) =>
      t.end !== undefined &&
      t.kind !== "selection" &&
      !boundary.bounded.contains(boundary.boundary, boundary.bookId, t.end),
  );
}

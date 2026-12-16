// SPDX-License-Identifier: AGPL-3.0-only
// Quotations (ING-32, ING-33). Spans come from a deterministic detector over blocks, so quotes are
// verbatim by construction: curly and straight double quotes, single quotes where a book uses them as
// primary marks, guillemets, nesting (inner quotes stay inside the outer span), quotes running over
// several paragraphs (an unclosed quote continues when the next paragraph opens with a quote mark), and
// dash dialogue. Script blocks take the speaker from their attributes.
//
// A model then assigns speakers from the registry view with the whole section in view; each assignment
// is verified here: the speaker exists by that point, is plausibly present (named in the section by
// then, or already speaking), and does not break the turn-taking of adjacent quotes. Conflicting or
// low-confidence quotes are asked once more, then kept without a speaker.
import type { Point } from "@lore/api";
import type { StepBlock } from "./text.ts";
import { normaliseName } from "./entities.ts";
import { tokenize } from "../boundary/terms.ts";

export interface QuotePart {
  h: string;
  blockId: string;
  seq: number;
  start: number;
  end: number;
}

export interface DetectedQuote {
  q: string;
  parts: QuotePart[];
  text: string;
  /** Script blocks: the speaker label in the text. */
  label: string | null;
}

const proseTypes = new Set(["paragraph", "line"]);
const letter = /\p{L}/u;

interface Marks {
  open: string;
  close: string;
  inner: [string, string] | null;
}

function marksFor(blocks: readonly StepBlock[]): Marks[] {
  const all = blocks.map((b) => b.text).join("\n");
  const out: Marks[] = [];
  if (all.includes("“")) out.push({ open: "“", close: "”", inner: ["‘", "’"] });
  if (all.includes('"')) out.push({ open: '"', close: '"', inner: ["'", "'"] });
  if (all.includes("«")) out.push({ open: "«", close: "»", inner: ["“", "”"] });
  if (out.length === 0 && all.includes("‘")) out.push({ open: "‘", close: "’", inner: ["“", "”"] });
  return out;
}

/** Whether position i in s is a straight or single mark acting as an opener (after a space or start). */
function opensAt(s: string, i: number): boolean {
  const prev = i === 0 ? " " : s[i - 1]!;
  const next = s[i + 1] ?? " ";
  return /[\s([{—–-]/u.test(prev) && !/\s/u.test(next);
}

/** Whether a closing apostrophe-like mark at i closes a quote rather than being an apostrophe (don’t). */
function closesAt(s: string, i: number): boolean {
  const next = s[i + 1] ?? " ";
  return !letter.test(next);
}

/** Detects every top-level quotation in a section's blocks, in reading order. */
export function detectQuotes(blocks: readonly StepBlock[]): DetectedQuote[] {
  const out: DetectedQuote[] = [];
  const marks = marksFor(blocks);
  let open: { m: Marks; parts: QuotePart[]; start: number; depth: number } | null = null;
  const emit = (parts: QuotePart[], label: string | null): void => {
    const text = parts
      .map((p) => blocks.find((b) => b.h === p.h)!.text.slice(p.start, p.end))
      .join("\n")
      .trim();
    if (text) out.push({ q: `q${out.length + 1}`, parts, text, label });
  };
  for (const b of blocks) {
    if (b.speaker && b.type !== "speaker") {
      open = null;
      if (b.text.trim()) emit([{ h: b.h, blockId: b.blockId, seq: b.seq, start: 0, end: b.text.length }], b.speaker);
      continue;
    }
    if (!proseTypes.has(b.type)) {
      open = null;
      continue;
    }
    const s = b.text;
    let i = 0;
    if (open) {
      // A quote left open at the end of a paragraph continues only if this one opens with a quote mark.
      const lead = s.trimStart();
      if (lead.startsWith(open.m.open)) {
        i = s.indexOf(open.m.open) + 1;
        open.start = i;
      } else {
        emit(open.parts, null);
        open = null;
      }
    }
    if (!open && marks.length === 0) {
      // Dash dialogue: a paragraph opening with a dash is speech up to the next spaced dash or the end.
      const m = /^\s*[—―]\s*/u.exec(s);
      if (m) {
        const from = m[0].length;
        const stop = s.slice(from).search(/\s[—–]\s/u);
        const end = stop < 0 ? s.length : from + stop;
        emit([{ h: b.h, blockId: b.blockId, seq: b.seq, start: from, end }], null);
      }
      continue;
    }
    for (; i < s.length; i++) {
      const c = s[i]!;
      if (!open) {
        const m = marks.find((x) => x.open === c);
        if (!m) continue;
        const symmetric = m.open === m.close;
        if ((symmetric || m.open === "‘") && !opensAt(s, i)) continue;
        open = { m, parts: [], start: i + 1, depth: 0 };
        continue;
      }
      const m = open.m;
      if (m.inner && open.depth > 0 && c === m.inner[1] && closesAt(s, i)) {
        open.depth--;
        continue;
      }
      const closes = m.open === m.close ? !opensAt(s, i) : m.close !== "’" || closesAt(s, i);
      if (c === m.close && closes) {
        open.parts.push({ h: b.h, blockId: b.blockId, seq: b.seq, start: open.start, end: i });
        emit(open.parts, null);
        open = null;
        continue;
      }
      if (m.inner && c === m.inner[0] && opensAt(s, i)) open.depth++;
    }
    if (open) open.parts.push({ h: b.h, blockId: b.blockId, seq: b.seq, start: open.start, end: s.length });
  }
  if (open) emit(open.parts, null);
  return out;
}

export interface SpeakerAssignment {
  q: string;
  entityId: string | null;
  confidence: number;
  /** Where the text establishes the speaker, if after the quote. */
  evidence: Point | null;
}

export interface SpeakerEntity {
  id: string;
  names: string[];
  firstSeen: Point;
}

const pointLe = (a: Point, b: Point): boolean => a.seq < b.seq || (a.seq === b.seq && a.offset <= b.offset);

/**
 * Checks speaker assignments (ING-33). Returns the quote ids whose assignment fails: unknown speaker, not
 * yet met, not named in the section by then, low confidence, or the same speaker answering itself in
 * adjacent speech-only paragraphs.
 */
export function checkSpeakers(
  blocks: readonly StepBlock[],
  quotes: readonly DetectedQuote[],
  assigned: readonly SpeakerAssignment[],
  entities: readonly SpeakerEntity[],
  minConfidence = 0.5,
): Set<string> {
  const bad = new Set<string>();
  const byId = new Map(entities.map((e) => [e.id, e]));
  const spoke = new Set<string>();
  const endOf = (q: DetectedQuote): Point => {
    const p = q.parts[q.parts.length - 1]!;
    return { seq: p.seq, offset: p.end };
  };
  const namedBy = (e: SpeakerEntity, at: Point): boolean => {
    const names = e.names.map((n) => normaliseName(n)).filter(Boolean);
    for (const b of blocks) {
      if (b.seq > at.seq) break;
      const text = b.seq === at.seq ? b.text.slice(0, at.offset) : b.text;
      const toks = tokenize(text).map((t) => t.norm);
      const joined = ` ${toks.join(" ")} `;
      if (names.some((n) => joined.includes(` ${n} `) || n.split(" ").some((w) => w.length > 2 && toks.includes(w))))
        return true;
    }
    return false;
  };
  const speechOnly = (q: DetectedQuote): boolean =>
    q.parts.length === 1 &&
    (() => {
      const b = blocks.find((x) => x.h === q.parts[0]!.h)!;
      return q.parts[0]!.end - q.parts[0]!.start >= b.text.trim().length * 0.8;
    })();
  let prev: { q: DetectedQuote; speaker: string | null } | null = null;
  for (const q of quotes) {
    const a = assigned.find((x) => x.q === q.q);
    if (!a || !a.entityId) {
      prev = { q, speaker: null };
      continue;
    }
    const e = byId.get(a.entityId);
    const at = a.evidence && !pointLe(a.evidence, endOf(q)) ? a.evidence : endOf(q);
    let ok = !!e && a.confidence >= minConfidence && pointLe(e.firstSeen, at);
    if (ok && e && !spoke.has(e.id) && !namedBy(e, at)) ok = false;
    if (
      ok &&
      prev?.speaker === a.entityId &&
      speechOnly(q) &&
      speechOnly(prev.q) &&
      q.parts[0]!.seq === prev.q.parts[prev.q.parts.length - 1]!.seq + 1
    )
      ok = false;
    if (!ok) bad.add(q.q);
    else spoke.add(a.entityId);
    prev = { q, speaker: ok ? a.entityId : null };
  }
  return bad;
}

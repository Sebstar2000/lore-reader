// SPDX-License-Identifier: AGPL-3.0-only
// Step input text and citations (ING-18, ING-22). The model never sees or produces locators: each block
// in a step's input gets a short handle (`b1`, `b2`...), and the model cites a handle plus an exact quote
// from that block. Code resolves the quote to a range; a citation that does not resolve is invalid.
// Handles count from the step's first block, so a section whose text is unchanged gets the same handles,
// the same inputs hash and the cached result in a later content version (ING-44).
import type { Block, Locator, Point } from "@lore/api";

export interface StepBlock {
  h: string;
  blockId: string;
  seq: number;
  type: string;
  text: string;
  unitId?: string;
  /** Script blocks: the speaker label from the text (ING-32). */
  speaker?: string;
}

export interface ResolvedRange {
  start: Locator;
  end: Locator;
  startPoint: Point;
  endPoint: Point;
}

export function toStepBlocks(blocks: readonly Block[], first = 1): StepBlock[] {
  return blocks.map((b, i) => ({
    h: `b${first + i}`,
    blockId: b.id,
    seq: b.seq,
    type: b.type,
    text: b.text,
    ...(b.unitId ? { unitId: b.unitId } : {}),
    ...(b.attrs.speaker ? { speaker: b.attrs.speaker } : {}),
  }));
}

/**
 * Splits a section's blocks into ordered windows of at most `maxChars` characters, overlapping by
 * `overlap` blocks, so an oversized section fits the bound model's context (ING-22). A single block
 * longer than the limit is a window of its own.
 */
export function windows<T extends { text: string }>(blocks: readonly T[], maxChars: number, overlap = 2): T[][] {
  const out: T[][] = [];
  let start = 0;
  while (start < blocks.length) {
    let end = start;
    let chars = 0;
    while (end < blocks.length && (end === start || chars + blocks[end]!.text.length <= maxChars)) {
      chars += blocks[end]!.text.length + 1;
      end++;
    }
    out.push(blocks.slice(start, end));
    if (end >= blocks.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return out;
}

/**
 * Windows that respect units (philosophy-and-essays §4.2 part 3): one or more whole units per window,
 * packed while they fit; a unit longer than the limit is windowed on its own, overlapping only inside
 * itself. Text outside units is grouped the same way, so no window holds part of a unit and anything
 * else.
 */
export function unitWindows<T extends { text: string; unitId?: string }>(
  blocks: readonly T[],
  maxChars: number,
  overlap = 2,
): T[][] {
  const groups: T[][] = [];
  for (const b of blocks) {
    const g = groups[groups.length - 1];
    if (g && g[0]!.unitId === b.unitId) g.push(b);
    else groups.push([b]);
  }
  const size = (g: readonly T[]): number => g.reduce((n, b) => n + b.text.length + 1, 0);
  const out: T[][] = [];
  let cur: T[] = [];
  for (const g of groups) {
    if (size(g) > maxChars) {
      if (cur.length) out.push(cur);
      cur = [];
      out.push(...windows(g, maxChars, overlap));
      continue;
    }
    if (cur.length && size(cur) + size(g) > maxChars) {
      out.push(cur);
      cur = [];
    }
    cur = [...cur, ...g];
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Quote comparison: whitespace collapsed to one kind, curly quotes and apostrophes straightened. */
function normChar(c: string): string {
  if (/\s/u.test(c)) return " ";
  if (c === "’" || c === "‘" || c === "`") return "'";
  if (c === "“" || c === "”" || c === "«" || c === "»") return '"';
  if (c === "—" || c === "–") return "-";
  return c;
}

const norm = (s: string): string => [...s].map(normChar).join("");

/**
 * Resolves a citation (handle plus exact quote) against the step's blocks. The quote is matched after
 * straightening quotes and collapsing whitespace, which keep lengths, so offsets carry over. When the
 * quote occurs more than once in the block, the last occurrence is used: a later stamp is the safe
 * direction (serve later, never earlier).
 */
export function resolveCitation(
  blocks: readonly StepBlock[],
  c: { h: string; quote: string },
): ResolvedRange | { error: string } {
  const b = blocks.find((x) => x.h === c.h);
  if (!b) return { error: `no block ${c.h} in this step's input` };
  const q = norm(c.quote.trim());
  if (!q) return { error: "empty quote" };
  const at = norm(b.text).lastIndexOf(q);
  if (at < 0) return { error: `the quote is not in block ${c.h}` };
  const end = at + c.quote.trim().length;
  return {
    start: { blockId: b.blockId, offset: at },
    end: { blockId: b.blockId, offset: end },
    startPoint: { seq: b.seq, offset: at },
    endPoint: { seq: b.seq, offset: end },
  };
}

/** Every string inside a payload, for the terms check and lint (ING-25, ING-34). */
export function payloadStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) payloadStrings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) payloadStrings(x, out);
  return out;
}

/**
 * Whether a string is valid EDTF (ISO 8601-2 levels 0 and 1): a date of year, month or day precision
 * (negative and Y-prefixed long years, unspecified digits with X, seasons 21 to 24, qualifiers ? ~ %),
 * or an interval of two such dates where either end may be open (`..`) or unknown (empty).
 */
export function isEdtf(s: string): boolean {
  const date = /^(?:Y-?\d{5,}|-?[\dX]{4}(?:-(?:0[1-9]|1[0-2]|2[1-4]|XX)(?:-(?:0[1-9]|[12]\d|3[01]|XX))?)?)[?~%]?$/;
  const valid = (d: string): boolean => {
    if (!date.test(d)) return false;
    const m = /^(-?\d{4})-(\d{2})-(\d{2})/.exec(d);
    if (!m) return true;
    const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return new Date(Date.UTC(y, mo - 1, da)).getUTCDate() === da;
  };
  if (!s.includes("/")) return valid(s);
  const parts = s.split("/");
  if (parts.length !== 2) return false;
  const [a, b] = parts as [string, string];
  const end = (x: string): boolean => x === "" || x === ".." || valid(x);
  return end(a) && end(b) && !(a === "" && b === "") && !(a === ".." && b === "..");
}

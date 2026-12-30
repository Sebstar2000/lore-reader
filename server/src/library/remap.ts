// SPDX-License-Identifier: AGPL-3.0-only
// The anchor remap contract (LIB §6.4, LIB-44, LIB-45, LIB-I5).
//
// A remap table records, for every block of the old content version in reading order, whether a block
// with the same id exists in the new one (same id means same section and same text). Tables are kept
// forever, so a point or locator from a pruned version can still be carried forward, step by step.
//
// Anchors (user ranges with a quote selector) are classified exact, moved, fuzzy or orphaned, and never
// attached to an ambiguous match. Points move in a stated direction: reader points `down` (the last
// surviving text at or before them, so a reader is never treated as having read more), knowledge and
// turn stamps `up` (the first surviving text at or after them, or unresolved), so nothing is ever
// available earlier than before.
import type { Locator, Point, TextRange } from "@lore/api";

export interface VersionBlock {
  id: string;
  seq: number;
  sectionId: string;
  text: string;
}

/** One content version's blocks in reading order (index = seq). */
export interface VersionText {
  version: string;
  blocks: VersionBlock[];
}

export interface RemapTable {
  from: string;
  to: string;
  /** The old version's blocks in reading order: id, section id, and whether the block survives. */
  blocks: [string, string, 0 | 1][];
  sections: { unchanged: string[]; changed: string[]; added: string[]; removed: string[] };
  summary: {
    blocks: { unchanged: number; added: number; removed: number };
    sections: { unchanged: number; changed: number; added: number; removed: number };
  };
}

export function buildRemapTable(from: VersionText, to: VersionText): RemapTable {
  const newIds = new Set(to.blocks.map((b) => b.id));
  const oldIds = new Set(from.blocks.map((b) => b.id));
  const blocks = from.blocks.map((b): [string, string, 0 | 1] => [b.id, b.sectionId, newIds.has(b.id) ? 1 : 0]);
  const listOf = (v: VersionText): Map<string, string[]> => {
    const m = new Map<string, string[]>();
    for (const b of v.blocks) {
      const list = m.get(b.sectionId);
      if (list) list.push(b.id);
      else m.set(b.sectionId, [b.id]);
    }
    return m;
  };
  const oldS = listOf(from);
  const newS = listOf(to);
  const sections: RemapTable["sections"] = { unchanged: [], changed: [], added: [], removed: [] };
  for (const [id, list] of oldS) {
    const n = newS.get(id);
    if (!n) sections.removed.push(id);
    else if (n.length === list.length && n.every((x, i) => x === list[i])) sections.unchanged.push(id);
    else sections.changed.push(id);
  }
  for (const id of newS.keys()) if (!oldS.has(id)) sections.added.push(id);
  const unchanged = blocks.filter((b) => b[2] === 1).length;
  return {
    from: from.version,
    to: to.version,
    blocks,
    sections,
    summary: {
      blocks: {
        unchanged,
        removed: blocks.length - unchanged,
        added: to.blocks.filter((b) => !oldIds.has(b.id)).length,
      },
      sections: {
        unchanged: sections.unchanged.length,
        changed: sections.changed.length,
        added: sections.added.length,
        removed: sections.removed.length,
      },
    },
  };
}

// ---- Locators and points ----

const END = Number.POSITIVE_INFINITY;

/** Carry a locator across one table. `undefined` means unresolved (no surviving block in that direction). */
function stepLocator(
  table: RemapTable,
  index: Map<string, number>,
  loc: Locator,
  dir: "down" | "up",
): Locator | undefined {
  const i = index.get(loc.blockId);
  if (i === undefined) return undefined;
  if (table.blocks[i]![2] === 1) return loc;
  if (dir === "down") {
    for (let j = i - 1; j >= 0; j--)
      if (table.blocks[j]![2] === 1) return { blockId: table.blocks[j]![0], offset: END };
    return undefined;
  }
  for (let j = i + 1; j < table.blocks.length; j++)
    if (table.blocks[j]![2] === 1) return { blockId: table.blocks[j]![0], offset: 0 };
  return undefined;
}

const survivalCache = new WeakMap<RemapTable, Set<string>>();
function survivesIn(table: RemapTable, id: string): boolean {
  let set = survivalCache.get(table);
  if (!set) {
    set = new Set(table.blocks.filter((b) => b[2] === 1).map((b) => b[0]));
    survivalCache.set(table, set);
  }
  // Blocks the old version did not have are not this table's concern.
  return set.has(id) || !table.blocks.some((b) => b[0] === id);
}

function indexOf(table: RemapTable): Map<string, number> {
  return new Map(table.blocks.map((b, i) => [b[0], i]));
}

/** Old reading order (index in the first table) of every old block that still exists in `target`. */
function survivors(
  chain: RemapTable[],
  target: VersionText,
): { oldIndex: Map<string, number>; seq: Map<string, number> } {
  const seq = new Map(target.blocks.map((b) => [b.id, b.seq]));
  const oldIndex = new Map<string, number>();
  chain[0]?.blocks.forEach((b, i) => {
    if (seq.has(b[0])) oldIndex.set(b[0], i);
  });
  return { oldIndex, seq };
}

/**
 * Carry a locator through a chain of tables into `target`.
 *
 * `down` (reader points): the last surviving text at or before it, then held back so that no text the
 * reader had not reached comes before it (when sections were reordered); the start of the book when
 * nothing before it survives. `up` (stamps): an unchanged block needs no rounding; otherwise the first
 * surviving text at or after it, pushed past every surviving text that came before it, or `undefined`
 * (unresolved: the item is not served, LIB-45).
 */
export function remapLocator(
  chain: RemapTable[],
  target: VersionText,
  loc: Locator,
  dir: "down" | "up",
): Locator | undefined {
  let cur: Locator | undefined = loc;
  for (const t of chain) {
    cur = stepLocator(t, indexOf(t), cur, dir);
    if (!cur) break;
  }
  const first = target.blocks[0];
  if (!cur) {
    if (dir === "up" || !first) return undefined;
    return { blockId: first.id, offset: 0 };
  }
  const block = target.blocks.find((b) => b.id === cur.blockId);
  if (!block) return undefined;
  let out: Locator = { blockId: block.id, offset: Math.min(cur.offset, block.text.length) };
  if (chain.length === 0) return out;
  const { oldIndex } = survivors(chain, target);
  const origin = indexOf(chain[0]!).get(loc.blockId);
  if (origin === undefined) return out;
  if (dir === "down") {
    // Hold back before the first surviving block that the reader had not reached in the old version.
    for (const b of target.blocks) {
      if (b.seq > block.seq) break;
      const oi = oldIndex.get(b.id);
      if (oi !== undefined && oi > origin) {
        const prev = target.blocks[b.seq - 1];
        out = prev ? { blockId: prev.id, offset: prev.text.length } : { blockId: b.id, offset: 0 };
        break;
      }
    }
    return out;
  }
  if (cur.blockId === loc.blockId && cur === loc) return out;
  // Rounded: never before any surviving text that came before the stamp in the old version.
  let latest = -1;
  for (const [id, oi] of oldIndex) {
    if (oi < origin) latest = Math.max(latest, target.blocks.find((b) => b.id === id)!.seq);
  }
  if (latest >= block.seq) {
    const after = target.blocks[latest + 1];
    if (!after) return undefined;
    out = { blockId: after.id, offset: 0 };
  }
  return out;
}

/** Carry a point (seq, offset) of the first table's old version into the target version. */
export function remapPoint(
  chain: RemapTable[],
  target: VersionText,
  point: Point,
  dir: "down" | "up",
): Point | undefined {
  if (chain.length === 0) return point;
  const first = chain[0]!;
  const row = first.blocks[point.seq];
  if (!row) return undefined;
  const loc = remapLocator(chain, target, { blockId: row[0], offset: point.offset }, dir);
  if (!loc) return undefined;
  const b = target.blocks.find((x) => x.id === loc.blockId)!;
  return { seq: b.seq, offset: loc.offset };
}

// ---- Anchors ----

export interface Selector {
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface Anchor {
  range: TextRange;
  selector: Selector;
}

export type AnchorStatus = "exact" | "moved" | "fuzzy" | "orphaned";

export interface AnchorResult {
  status: AnchorStatus;
  range?: TextRange;
  score: number;
}

export interface RemapOptions {
  /** Fuzzy matches must reach this similarity (default 0.85) ... */
  threshold?: number;
  /** ... and beat the runner-up by this much (default 0.05). */
  margin?: number;
  /**
   * What the fuzzy step may still spend, in character comparisons (about 80 million a second), shared by
   * the anchors of a call or of several. An anchor that would take more is orphaned: shown to the reader to
   * place again, never guessed.
   */
  work?: { left: number };
}

export const defaultFuzzyWork = 1_000_000_000;

interface SectionText {
  id: string;
  text: string;
  /** Start offset in `text` of each block, in order. */
  starts: number[];
  blocks: VersionBlock[];
}

/**
 * Section texts are the blocks joined with "\n", so a range may cross blocks. `book` joins every block
 * the same way, so a quote that crosses a section boundary can be found and given context.
 */
export class TextIndex {
  readonly sections: SectionText[];
  readonly book: SectionText;
  private readonly byId: Map<string, VersionBlock>;
  private readonly bookStart = new Map<string, number>();

  constructor(v: VersionText) {
    const map = new Map<string, SectionText>();
    const order: SectionText[] = [];
    for (const b of v.blocks) {
      let s = map.get(b.sectionId);
      if (!s) {
        s = { id: b.sectionId, text: "", starts: [], blocks: [] };
        map.set(b.sectionId, s);
        order.push(s);
      }
      if (s.blocks.length) s.text += "\n";
      s.starts.push(s.text.length);
      s.text += b.text;
      s.blocks.push(b);
    }
    this.sections = order;
    const book: SectionText = { id: "", text: "", starts: [], blocks: [] };
    for (const sec of order) {
      if (book.blocks.length) book.text += "\n";
      const base = book.text.length;
      for (const start of sec.starts) book.starts.push(base + start);
      book.text += sec.text;
      book.blocks.push(...sec.blocks);
    }
    this.book = book;
    book.blocks.forEach((b, i) => this.bookStart.set(b.id, book.starts[i]!));
    this.byId = new Map(v.blocks.map((b) => [b.id, b]));
  }

  /** Where a section's text starts and ends in the whole book's joined text. */
  sectionStart(id: string): number {
    const s = this.sections.find((x) => x.id === id);
    return s ? this.bookStart.get(s.blocks[0]!.id)! : 0;
  }

  sectionEnd(id: string): number {
    const s = this.sections.find((x) => x.id === id);
    return s ? this.sectionStart(id) + s.text.length : this.book.text.length;
  }

  /** A locator as an offset into the whole book's joined text. */
  bookOffset(loc: Locator): number | undefined {
    const start = this.bookStart.get(loc.blockId);
    return start === undefined ? undefined : start + loc.offset;
  }

  block(id: string): VersionBlock | undefined {
    return this.byId.get(id);
  }

  /** The text of a range, blocks joined with "\n" (across sections too); undefined if it does not resolve. */
  textOf(r: TextRange): string | undefined {
    const a = this.byId.get(r.start.blockId);
    const b = this.byId.get(r.end.blockId);
    if (!a || !b) return undefined;
    if (r.start.offset < 0 || r.start.offset > a.text.length || r.end.offset < 0 || r.end.offset > b.text.length)
      return undefined;
    const from = this.bookOffset(r.start)!;
    const to = this.bookOffset(r.end)!;
    return from <= to ? this.book.text.slice(from, to) : undefined;
  }

  /** A section offset back to a locator. */
  locate(s: SectionText, offset: number, preferEnd: boolean): Locator {
    let i = 0;
    while (i + 1 < s.starts.length && s.starts[i + 1]! <= offset - (preferEnd ? 1 : 0)) i++;
    return { blockId: s.blocks[i]!.id, offset: Math.min(offset - s.starts[i]!, s.blocks[i]!.text.length) };
  }

  rangeIn(s: SectionText, start: number, end: number): TextRange {
    return { start: this.locate(s, start, false), end: this.locate(s, end, true) };
  }
}

function contextScore(s: SectionText, start: number, end: number, sel: Selector): number {
  let score = 0;
  const pre = sel.prefix ?? "";
  for (let i = 1; i <= pre.length && start - i >= 0 && s.text[start - i] === pre[pre.length - i]; i++) score++;
  const suf = sel.suffix ?? "";
  for (let i = 0; i < suf.length && end + i < s.text.length && s.text[end + i] === suf[i]; i++) score++;
  return score;
}

function exactCandidates(sections: SectionText[], exact: string): { s: SectionText; start: number }[] {
  const out: { s: SectionText; start: number }[] = [];
  if (!exact) return out;
  for (const s of sections) {
    for (let i = s.text.indexOf(exact); i >= 0; i = s.text.indexOf(exact, i + 1)) {
      out.push({ s, start: i });
      // A long quote found this often (a book of one repeated letter) is ambiguous already.
      if (out.length * exact.length > 5_000_000) return out;
    }
  }
  return out;
}

/**
 * Approximate substring search (Sellers): for each end position, the least edit distance of `pattern`
 * to a substring of `text` ending there, with that substring's start.
 */
function approximate(pattern: string, text: string, maxDist: number): { start: number; end: number; dist: number }[] {
  const m = pattern.length;
  let prev = new Int32Array(m + 1);
  let cur = new Int32Array(m + 1);
  let prevStart = new Int32Array(m + 1);
  let curStart = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) {
    prev[i] = i;
    prevStart[i] = 0;
  }
  const hits: { start: number; end: number; dist: number }[] = [];
  for (let j = 1; j <= text.length; j++) {
    cur[0] = 0;
    curStart[0] = j;
    const c = text.charCodeAt(j - 1);
    for (let i = 1; i <= m; i++) {
      const sub = prev[i - 1]! + (pattern.charCodeAt(i - 1) === c ? 0 : 1);
      const del = prev[i]! + 1;
      const ins = cur[i - 1]! + 1;
      if (sub <= del && sub <= ins) {
        cur[i] = sub;
        curStart[i] = prevStart[i - 1]!;
      } else if (del <= ins) {
        cur[i] = del;
        curStart[i] = prevStart[i]!;
      } else {
        cur[i] = ins;
        curStart[i] = curStart[i - 1]!;
      }
    }
    if (cur[m]! <= maxDist) hits.push({ start: curStart[m]!, end: j, dist: cur[m]! });
    [prev, cur] = [cur, prev];
    [prevStart, curStart] = [curStart, prevStart];
  }
  return hits;
}

const words = (t: string): Set<string> =>
  new Set(
    t
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4),
  );

/**
 * Remap anchors made against the first table's old version into `target`. Search order: the block-id
 * map, then the anchor's own section, then the whole book.
 */
export function remapAnchors(
  chain: RemapTable[],
  target: VersionText,
  anchors: Anchor[],
  opts: RemapOptions = {},
): AnchorResult[] {
  const threshold = opts.threshold ?? 0.85;
  const margin = opts.margin ?? 0.05;
  const work = opts.work ?? { left: defaultFuzzyWork };
  const index = new TextIndex(target);
  const firstIndex = chain[0] ? indexOf(chain[0]) : undefined;
  const sectionWords = new Map(index.sections.map((s) => [s.id, words(s.text)]));

  return anchors.map((a): AnchorResult => {
    const exact = a.selector.exact;
    // 1. The block-id map: the anchor's blocks still exist (same id: same section and text), the text
    // between them is unchanged, and so is the context around it.
    const r = { start: a.range.start, end: a.range.end };
    const kept = (id: string): boolean => !!index.block(id) && chain.every((t) => survivesIn(t, id));
    if (kept(r.start.blockId) && kept(r.end.blockId)) {
      // The context must still match within the anchor's sections: an identical block inserted earlier
      // in the same section can take over an id. Text in neighbouring sections may change freely.
      const at = index.bookOffset(r.start);
      const first = index.block(r.start.blockId);
      const last = index.block(r.end.blockId);
      let inContext = false;
      if (at !== undefined && first && last) {
        const text = index.book.text;
        const from = Math.max(at - (a.selector.prefix ?? "").length, index.sectionStart(first.sectionId));
        const to = Math.min(at + exact.length + (a.selector.suffix ?? "").length, index.sectionEnd(last.sectionId));
        const pre = text.slice(from, at);
        const suf = text.slice(at + exact.length, to);
        inContext = (a.selector.prefix ?? "").endsWith(pre) && (a.selector.suffix ?? "").startsWith(suf);
      }
      if (index.textOf(r) === exact && inContext) return { status: "exact", range: r, score: 1 };
    }
    if (!exact) return { status: "orphaned", score: 0 };

    // The anchor's section: the old section id, if the target still has it.
    const oldSection =
      firstIndex !== undefined
        ? chain[0]!.blocks[firstIndex.get(a.range.start.blockId) ?? -1]?.[1]
        : a.range.start.blockId && index.block(a.range.start.blockId)?.sectionId;
    const near = index.sections.filter((s) => s.id === oldSection);
    const scopes = near.length ? [near, index.sections] : [index.sections];

    // 2. Exact text: in the anchor's section, then the whole book (where it may cross sections).
    // A short quote is only trusted when its stored context agrees; a long one found once stands alone.
    // Exact text found without that agreement is orphaned: never handed on to the fuzzy step.
    const context = (a.selector.prefix?.length ?? 0) + (a.selector.suffix?.length ?? 0);
    let foundExact = false;
    for (const scope of near.length ? [near, [index.book]] : [[index.book]]) {
      const found = exactCandidates(scope, exact);
      if (found.length === 0) continue;
      foundExact = true;
      const scored = found
        .map((f) => ({ ...f, c: contextScore(f.s, f.start, f.start + exact.length, a.selector) }))
        .sort((x, y) => y.c - x.c);
      const agrees = context > 0 && scored[0]!.c >= context / 2;
      const unique = scored.length === 1 || scored[0]!.c > scored[1]!.c;
      if (unique && (agrees || (scored.length === 1 && exact.length >= 32))) {
        const f = scored[0]!;
        return { status: "moved", range: index.rangeIn(f.s, f.start, f.start + exact.length), score: 1 };
      }
      if (scored.length > 1) return { status: "orphaned", score: 0 };
    }
    if (foundExact) return { status: "orphaned", score: 0 };

    // 3. Fuzzy: one best match above the threshold, clearly ahead of the runner-up.
    const maxDist = Math.floor(exact.length * (1 - threshold));
    const want = words(exact);
    for (const scope of scopes) {
      const hits: { s: SectionText; start: number; end: number; score: number }[] = [];
      for (const s of scope) {
        if (s.text.length < exact.length - maxDist) continue;
        if (want.size > 0) {
          const have = sectionWords.get(s.id)!;
          let shared = 0;
          for (const w of want) if (have.has(w)) shared++;
          if (shared / want.size < 0.3) continue;
        }
        const cost = exact.length * s.text.length;
        if (cost > work.left) return { status: "orphaned", score: 0 };
        work.left -= cost;
        for (const h of approximate(exact, s.text, maxDist))
          hits.push({ s, start: h.start, end: h.end, score: 1 - h.dist / exact.length });
      }
      if (hits.length === 0) continue;
      hits.sort((x, y) => y.score - x.score || x.start - y.start);
      const best = hits[0]!;
      const rival = hits.find((h) => h.s !== best.s || h.end <= best.start || h.start >= best.end);
      if (best.score >= threshold && (!rival || best.score - rival.score >= margin)) {
        return { status: "fuzzy", range: index.rangeIn(best.s, best.start, best.end), score: best.score };
      }
      return { status: "orphaned", score: best.score };
    }
    return { status: "orphaned", score: 0 };
  });
}

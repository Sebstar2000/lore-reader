// SPDX-License-Identifier: AGPL-3.0-only
// The Canonical Text API (LIB §6.3) and the remap contract over stored content versions (LIB §6.4).
//
// Every read names a book and a content version (default: current) and fails with
// `unknown-content-version` rather than falling back (B12). This API serves reading, offline download,
// ingestion and remap. It is not a reader-facing knowledge path: conversation, explorer, recaps and
// notebook drafts read text only through the bounded data layer, which uses this underneath (B3).
// Access (P2) is checked by the HTTP pipeline for every `{bookId}` route; in-process callers are other
// server areas that have already checked it.
import type { Block, Locator, Mark, Point, SectionRole, TextRange } from "@lore/api";
import { comparePoints } from "@lore/api";
import type { DatabaseSync } from "node:sqlite";
import {
  type Anchor,
  type AnchorResult,
  type RemapOptions,
  type RemapTable,
  remapAnchors,
  remapLocator,
  remapPoint,
  type Selector,
  TextIndex,
  type VersionText,
} from "./remap.ts";
import { TextView } from "../boundary/view.ts";

export class TextError extends Error {
  readonly code:
    "unknown-content-version" | "unknown-block" | "offset-out-of-range" | "unknown-section" | "no-remap-path";

  constructor(code: TextError["code"], message: string) {
    super(message);
    this.name = "TextError";
    this.code = code;
  }
}

export interface ManifestSection {
  id: string;
  ordinal: number;
  role: SectionRole;
  counts: boolean;
  title: string | null;
  level: number | null;
  firstSeq: number;
  lastSeq: number;
  unitIds: string[];
}

export interface Manifest {
  bookId: string;
  contentVersion: string;
  currentVersion: string;
  converter: { id: string; version: string };
  normalisationVersion: number;
  sections: ManifestSection[];
  /** A unit that is a whole section (an essay, a discourse) carries the section's title (units export, §4.1). */
  units: { id: string; kind: string; label: string | null; title: string | null; startSeq: number; endSeq: number }[];
  assets: { id: string; mediaType: string; size: number; width: number | null; height: number | null }[];
  stats: { sections: number; blocks: number; words: number; countingLength: number };
}

interface Loaded {
  version: string;
  sections: ManifestSection[];
  blocks: Block[];
  byId: Map<string, Block>;
  sectionOf: Map<string, ManifestSection>;
  /** Point of the earliest reference, per note block id. */
  noteRefPoint: Map<string, Point>;
  /** Counting UTF-16 length before each block (for percentages). */
  countingBefore: number[];
  countingLength: number;
  index?: TextIndex;
  view?: TextView;
}

const CACHE = 8;

export class CanonicalText {
  private readonly db: DatabaseSync;
  /** Content versions are immutable (LIB-I4), so a loaded version never goes stale. */
  private readonly cache = new Map<string, Loaded>();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  currentVersion(bookId: string): string {
    const row = this.db.prepare(`SELECT current_content_version AS v FROM books WHERE id = ?`).get(bookId) as
      { v: string | null } | undefined;
    if (!row?.v) throw new TextError("unknown-content-version", "The book has no text.");
    return row.v;
  }

  /** The named version, or the current one; fails on an unknown version, never falls back (B12). */
  version(bookId: string, version?: string): string {
    if (version === undefined) return this.currentVersion(bookId);
    const row = this.db
      .prepare(`SELECT status FROM content_versions WHERE book_id = ? AND id = ?`)
      .get(bookId, version) as { status: string } | undefined;
    if (!row || row.status === "pruned")
      throw new TextError("unknown-content-version", `Unknown content version ${version}.`);
    return version;
  }

  private load(bookId: string, version?: string): Loaded {
    const v = this.version(bookId, version);
    const key = `${bookId}\u0000${v}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const sections = (
      this.db
        .prepare(
          `SELECT id, ordinal, role, counts, title, level, first_seq, last_seq FROM sections
           WHERE book_id = ? AND content_version = ? ORDER BY ordinal`,
        )
        .all(bookId, v) as {
        id: string;
        ordinal: number;
        role: SectionRole;
        counts: number;
        title: string | null;
        level: number | null;
        first_seq: number;
        last_seq: number;
      }[]
    ).map((s): ManifestSection => ({
      id: s.id,
      ordinal: s.ordinal,
      role: s.role,
      counts: s.counts === 1,
      title: s.title,
      level: s.level,
      firstSeq: s.first_seq,
      lastSeq: s.last_seq,
      unitIds: [],
    }));
    const blocks = (
      this.db
        .prepare(
          `SELECT seq, id, section_id, type, text, marks, attrs, unit_id FROM blocks
           WHERE book_id = ? AND content_version = ? ORDER BY seq`,
        )
        .all(bookId, v) as {
        seq: number;
        id: string;
        section_id: string;
        type: Block["type"];
        text: string;
        marks: string;
        attrs: string;
        unit_id: string | null;
      }[]
    ).map((r): Block => {
      const b: Block = {
        id: r.id,
        sectionId: r.section_id,
        seq: r.seq,
        type: r.type,
        text: r.text,
        marks: JSON.parse(r.marks) as Mark[],
        attrs: JSON.parse(r.attrs) as Block["attrs"],
      };
      if (r.unit_id) b.unitId = r.unit_id;
      return b;
    });
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    const sectionOf = new Map(blocks.map((b) => [b.id, sectionById.get(b.sectionId)!]));
    const noteRefPoint = new Map<string, Point>();
    for (const b of blocks) {
      for (const m of b.marks) {
        if (m.kind !== "noteref" || !m.value || noteRefPoint.has(m.value)) continue;
        noteRefPoint.set(m.value, { seq: b.seq, offset: m.start });
      }
    }
    const countingBefore: number[] = [];
    let counting = 0;
    for (const b of blocks) {
      countingBefore.push(counting);
      if (sectionOf.get(b.id)!.counts) counting += b.text.length;
    }
    const loaded: Loaded = {
      version: v,
      sections,
      blocks,
      byId: new Map(blocks.map((b) => [b.id, b])),
      sectionOf,
      noteRefPoint,
      countingBefore,
      countingLength: counting,
    };
    this.cache.set(key, loaded);
    while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value!);
    return loaded;
  }

  getManifest(bookId: string, version?: string): Manifest {
    const l = this.load(bookId, version);
    const cv = this.db
      .prepare(
        `SELECT converter_id, converter_version, normalisation_version, stats FROM content_versions WHERE book_id = ? AND id = ?`,
      )
      .get(bookId, l.version) as {
      converter_id: string;
      converter_version: string;
      normalisation_version: number;
      stats: string;
    };
    const units = (
      this.db
        .prepare(
          `SELECT id, kind, label, start_seq, end_seq FROM units WHERE book_id = ? AND content_version = ? ORDER BY ordinal`,
        )
        .all(bookId, l.version) as {
        id: string;
        kind: string;
        label: string | null;
        start_seq: number;
        end_seq: number;
      }[]
    ).map((u) => ({ id: u.id, kind: u.kind, label: u.label, startSeq: u.start_seq, endSeq: u.end_seq }));
    const figureIds = new Set(l.blocks.map((b) => b.attrs.figure).filter((x): x is string => !!x));
    const assets = (
      this.db
        .prepare(`SELECT id, media_type, size, width, height FROM assets WHERE book_id = ? ORDER BY id`)
        .all(bookId) as { id: string; media_type: string; size: number; width: number | null; height: number | null }[]
    )
      .filter((a) => figureIds.has(a.id))
      .map((a) => ({ id: a.id, mediaType: a.media_type, size: a.size, width: a.width, height: a.height }));
    const withTitles = units.map((u) => {
      const s = l.sections.find((x) => x.firstSeq === u.startSeq && x.lastSeq === u.endSeq);
      return { ...u, title: s?.title ?? null };
    });
    const sections = l.sections.map((s) => ({
      ...s,
      unitIds: units.filter((u) => u.startSeq <= s.lastSeq && u.endSeq >= s.firstSeq).map((u) => u.id),
    }));
    return {
      bookId,
      contentVersion: l.version,
      currentVersion: this.currentVersion(bookId),
      converter: { id: cv.converter_id, version: cv.converter_version },
      normalisationVersion: cv.normalisation_version,
      sections,
      units: withTitles,
      assets,
      stats: JSON.parse(cv.stats) as Manifest["stats"],
    };
  }

  /** The boundary's view of a version (boundary/view.ts); cached with the loaded version. */
  view(bookId: string, version?: string): TextView {
    const l = this.load(bookId, version);
    if (l.view) return l.view;
    const units = (
      this.db
        .prepare(
          `SELECT id, kind, label, start_seq, end_seq FROM units WHERE book_id = ? AND content_version = ? ORDER BY ordinal`,
        )
        .all(bookId, l.version) as {
        id: string;
        kind: string;
        label: string | null;
        start_seq: number;
        end_seq: number;
      }[]
    ).map((u) => ({ id: u.id, kind: u.kind, label: u.label, startSeq: u.start_seq, endSeq: u.end_seq }));
    l.view = new TextView({
      bookId,
      contentVersion: l.version,
      blocks: l.blocks,
      sections: l.sections.map((s) => ({ id: s.id, ordinal: s.ordinal, counts: s.counts, title: s.title })),
      units,
    });
    return l.view;
  }

  getSection(bookId: string, sectionId: string, version?: string): { section: ManifestSection; blocks: Block[] } {
    const l = this.load(bookId, version);
    const section = l.sections.find((s) => s.id === sectionId);
    if (!section) throw new TextError("unknown-section", "No such section in this content version.");
    return { section, blocks: l.blocks.slice(section.firstSeq, section.lastSeq + 1) };
  }

  getBlocks(bookId: string, sel: { fromSeq: number; toSeq: number } | { ids: string[] }, version?: string): Block[] {
    const l = this.load(bookId, version);
    if ("ids" in sel) return sel.ids.map((id) => l.byId.get(id)).filter((b): b is Block => !!b);
    return l.blocks.slice(Math.max(0, sel.fromSeq), Math.max(0, sel.toSeq + 1));
  }

  /** The whole version's blocks, for remap and ingestion. */
  versionText(bookId: string, version?: string): VersionText {
    const l = this.load(bookId, version);
    return {
      version: l.version,
      blocks: l.blocks.map((b) => ({ id: b.id, seq: b.seq, sectionId: b.sectionId, text: b.text })),
    };
  }

  resolveLocator(
    bookId: string,
    loc: Locator,
    version?: string,
  ): { sectionId: string; unitId: string | undefined; point: Point; counts: boolean } {
    const l = this.load(bookId, version);
    const b = this.block(l, loc);
    const s = l.sectionOf.get(b.id)!;
    return { sectionId: s.id, unitId: b.unitId, point: this.pointOf(l, loc), counts: s.counts };
  }

  /**
   * The comparable point of a locator (B6, LD2). In counting text: (seq, offset). A note maps to the
   * point of its earliest reference; anything else in apparatus maps to the end of the last counting
   * block before it, or the start of the first counting block when there is none.
   */
  toPoint(bookId: string, loc: Locator, version?: string): Point {
    const l = this.load(bookId, version);
    return this.pointOf(l, loc);
  }

  private block(l: Loaded, loc: Locator): Block {
    const b = l.byId.get(loc.blockId);
    if (!b) throw new TextError("unknown-block", "No such block in this content version.");
    if (!Number.isInteger(loc.offset) || loc.offset < 0 || loc.offset > b.text.length) {
      throw new TextError("offset-out-of-range", "The offset is outside the block's text.");
    }
    return b;
  }

  private pointOf(l: Loaded, loc: Locator, depth = 0): Point {
    const b = this.block(l, loc);
    if (l.sectionOf.get(b.id)!.counts) return { seq: b.seq, offset: loc.offset };
    if (b.type === "note" && depth < 4) {
      const ref = l.noteRefPoint.get(b.id);
      if (ref) {
        const refBlock = l.blocks[ref.seq]!;
        return this.pointOf(l, { blockId: refBlock.id, offset: ref.offset }, depth + 1);
      }
    }
    for (let i = b.seq - 1; i >= 0; i--) {
      const prev = l.blocks[i]!;
      if (l.sectionOf.get(prev.id)!.counts) return { seq: prev.seq, offset: prev.text.length };
    }
    const first = l.blocks.find((x) => l.sectionOf.get(x.id)!.counts) ?? l.blocks[0]!;
    return { seq: first.seq, offset: 0 };
  }

  /** Counting characters before a point (for tolerances and percentages; apparatus counts nothing, B6). */
  countingAt(bookId: string, point: Point, version?: string): number {
    const l = this.load(bookId, version);
    const b = l.blocks[point.seq];
    if (!b) throw new TextError("offset-out-of-range", "The point is outside the text.");
    return l.countingBefore[point.seq]! + (l.sectionOf.get(b.id)!.counts ? point.offset : 0);
  }

  /** Percentage of the book's counting text before a point. */
  percentAt(bookId: string, point: Point, version?: string): number {
    const l = this.load(bookId, version);
    if (l.countingLength === 0) return 0;
    return Math.round((this.countingAt(bookId, point, version) / l.countingLength) * 10000) / 100;
  }

  /** The locator of a point. */
  locatorOf(bookId: string, point: Point, version?: string): Locator {
    const l = this.load(bookId, version);
    const b = l.blocks[point.seq];
    if (!b) throw new TextError("offset-out-of-range", "The point is outside the text.");
    return { blockId: b.id, offset: Math.min(point.offset, b.text.length) };
  }

  /** The first point of counting text: where a reader who has read nothing stands (B6). */
  startPoint(bookId: string, version?: string): Point {
    const l = this.load(bookId, version);
    const first = l.blocks.find((x) => l.sectionOf.get(x.id)!.counts) ?? l.blocks[0];
    return { seq: first?.seq ?? 0, offset: 0 };
  }

  compare(a: Point, b: Point): number {
    return Math.sign(comparePoints(a, b));
  }

  textOf(bookId: string, range: TextRange, version?: string): string {
    const l = this.load(bookId, version);
    this.block(l, range.start);
    this.block(l, range.end);
    const t = this.indexOf(l).textOf(range);
    if (t === undefined) throw new TextError("offset-out-of-range", "The range does not resolve.");
    return t;
  }

  /** A text-quote selector built the same way everywhere: exact, plus 32 UTF-16 units of context. */
  makeSelector(bookId: string, range: TextRange, version?: string): Selector {
    const l = this.load(bookId, version);
    const exact = this.textOf(bookId, range, l.version);
    const idx = this.indexOf(l);
    // Context comes from the whole book's joined text, the same text textOf uses, so a quote that
    // crosses a section boundary still gets a suffix.
    const book = idx.book.text;
    const start = idx.bookOffset(range.start)!;
    const end = start + exact.length;
    return { exact, prefix: book.slice(Math.max(0, start - 32), start), suffix: book.slice(end, end + 32) };
  }

  /**
   * A bookmark's quote (NOTE-7): a short run of text from a point, up to 32 UTF-16 units within its
   * section, as the selector of the range that run covers, so the run can be found again after a change.
   */
  runAt(bookId: string, loc: Locator, version?: string): { range: TextRange; selector: Selector } {
    const l = this.load(bookId, version);
    this.block(l, loc);
    const idx = this.indexOf(l);
    const sec = idx.sections.find((s) => s.blocks.some((b) => b.id === loc.blockId))!;
    const at = idx.bookOffset(loc)! - idx.sectionStart(sec.id);
    const end = Math.min(at + 32, sec.text.length);
    const range = { start: loc, end: idx.locate(sec, end, true) };
    return { range, selector: this.makeSelector(bookId, range, l.version) };
  }

  /** Whether the book has (or had, before pruning) this content version. */
  hasVersion(bookId: string, version: string): "stored" | "pruned" | "unknown" {
    const row = this.db
      .prepare(`SELECT status FROM content_versions WHERE book_id = ? AND id = ?`)
      .get(bookId, version) as { status: string } | undefined;
    return !row ? "unknown" : row.status === "pruned" ? "pruned" : "stored";
  }

  /** Candidate ranges for a selector, scored by context match (1 = exact text and full context). */
  findQuote(
    bookId: string,
    selector: Selector,
    scope?: { sectionId: string },
    version?: string,
  ): { range: TextRange; score: number }[] {
    const l = this.load(bookId, version);
    const idx = this.indexOf(l);
    const out: { range: TextRange; score: number }[] = [];
    const ctx = (selector.prefix?.length ?? 0) + (selector.suffix?.length ?? 0);
    for (const s of scope ? idx.sections.filter((x) => x.id === scope.sectionId) : [idx.book]) {
      for (
        let i = s.text.indexOf(selector.exact);
        i >= 0 && selector.exact;
        i = s.text.indexOf(selector.exact, i + 1)
      ) {
        let c = 0;
        const pre = selector.prefix ?? "";
        for (let k = 1; k <= pre.length && i - k >= 0 && s.text[i - k] === pre[pre.length - k]; k++) c++;
        const suf = selector.suffix ?? "";
        const e = i + selector.exact.length;
        for (let k = 0; k < suf.length && e + k < s.text.length && s.text[e + k] === suf[k]; k++) c++;
        out.push({ range: idx.rangeIn(s, i, e), score: ctx === 0 ? 1 : c / ctx });
      }
    }
    return out.sort((a, b) => b.score - a.score);
  }

  /** Display numbering (D06): never stored as coordinates. */
  display(
    bookId: string,
    loc: Locator,
    version?: string,
  ): {
    sectionTitle: string | null;
    chapter: number | null;
    part: number | null;
    percentage: number;
    sourcePage: string | null;
  } {
    const l = this.load(bookId, version);
    const b = this.block(l, loc);
    const sec = l.sectionOf.get(b.id)!;
    const top = Math.min(...l.sections.filter((s) => s.role === "body").map((s) => s.level ?? 1));
    let chapter: number | null = null;
    let part: number | null = null;
    let c = 0;
    let p = 0;
    for (const s of l.sections) {
      if (s.role === "body" && (s.level ?? 1) === top) c++;
      if (s.role === "part") p++;
      if (s.id === sec.id) {
        chapter = sec.role === "body" ? c : null;
        part = p > 0 ? p : null;
        break;
      }
    }
    const point = this.pointOf(l, loc);
    const before = l.countingBefore[point.seq]! + (l.sectionOf.get(l.blocks[point.seq]!.id)!.counts ? point.offset : 0);
    let sourcePage: string | null = null;
    outer: for (let i = b.seq; i >= 0; i--) {
      const x = l.blocks[i]!;
      const marks = x.marks.filter((m) => m.kind === "pagebreak" && (i < b.seq || m.start <= loc.offset));
      if (marks.length) {
        sourcePage = marks.at(-1)!.value ?? null;
        break outer;
      }
      if (x.attrs.sourcePage) {
        sourcePage = x.attrs.sourcePage;
        break;
      }
    }
    return {
      sectionTitle: sec.title,
      chapter,
      part,
      percentage: l.countingLength === 0 ? 0 : Math.round((before / l.countingLength) * 10000) / 100,
      sourcePage,
    };
  }

  private indexOf(l: Loaded): TextIndex {
    l.index ??= new TextIndex({
      version: l.version,
      blocks: l.blocks.map((b) => ({ id: b.id, seq: b.seq, sectionId: b.sectionId, text: b.text })),
    });
    return l.index;
  }

  // ---- Remap (LIB §6.4) ----

  /** The tables from one version to a later one, composed by following each version's predecessor. */
  remapChain(bookId: string, from: string, to: string): RemapTable[] {
    if (from === to) return [];
    const rows = this.db
      .prepare(`SELECT from_version, to_version, blocks, sections, summary FROM remap_tables WHERE book_id = ?`)
      .all(bookId) as { from_version: string; to_version: string; blocks: string; sections: string; summary: string }[];
    const byFrom = new Map(rows.map((r) => [r.from_version, r]));
    const chain: RemapTable[] = [];
    let cur = from;
    const seen = new Set<string>();
    while (cur !== to) {
      const r = byFrom.get(cur);
      if (!r || seen.has(cur)) throw new TextError("no-remap-path", `No remap path from ${from} to ${to}.`);
      seen.add(cur);
      chain.push({
        from: r.from_version,
        to: r.to_version,
        blocks: JSON.parse(r.blocks) as RemapTable["blocks"],
        sections: JSON.parse(r.sections) as RemapTable["sections"],
        summary: JSON.parse(r.summary) as RemapTable["summary"],
      });
      cur = r.to_version;
    }
    return chain;
  }

  remap(bookId: string, from: string, to: string, anchors: Anchor[], opts?: RemapOptions): AnchorResult[] {
    const chain = this.remapChain(bookId, from, to);
    return remapAnchors(chain, this.versionText(bookId, to), anchors, opts);
  }

  /** Reader points round `down`; knowledge and turn stamps round `up` (LIB-45). Undefined: unresolved. */
  remapPoint(bookId: string, from: string, to: string, point: Point, direction: "down" | "up"): Point | undefined {
    const chain = this.remapChain(bookId, from, to);
    const p = remapPoint(chain, this.versionText(bookId, to), point, direction);
    if (!p) return undefined;
    // A point that lands in apparatus rounds as any apparatus locator does (B6).
    const l = this.load(bookId, to);
    const b = l.blocks[p.seq]!;
    return l.sectionOf.get(b.id)!.counts ? p : this.pointOf(l, { blockId: b.id, offset: p.offset });
  }

  remapLocator(bookId: string, from: string, to: string, loc: Locator, direction: "down" | "up"): Locator | undefined {
    const chain = this.remapChain(bookId, from, to);
    return remapLocator(chain, this.versionText(bookId, to), loc, direction);
  }

  getAsset(bookId: string, assetId: string): { file: string; mediaType: string; size: number } | undefined {
    const row = this.db
      .prepare(`SELECT file, media_type, size FROM assets WHERE book_id = ? AND id = ?`)
      .get(bookId, assetId) as { file: string; media_type: string; size: number } | undefined;
    return row ? { file: row.file, mediaType: row.media_type, size: row.size } : undefined;
  }
}

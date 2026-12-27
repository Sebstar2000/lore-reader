// SPDX-License-Identifier: AGPL-3.0-only
// From a RawBook and the confirmed preflight choices to canonical text with ids (LIB-9, LIB-16, LD1).
//
// Section ids: on first import, a hash of the source identity (strongest standard identifier plus the
// source file hash) and the section's source reference, never the instance's book id, so the same file
// gives the same ids on any instance. On re-import, a new section matched to an old one (source
// reference, then title, then block overlap) keeps the old id, so unchanged blocks keep theirs.
// Block ids: a hash of the section id, the block's normalised text and its occurrence index among
// identical texts in the section. The content version is a hash of the canonical text and the
// normalisation version; metadata and covers are not part of it (LIB-33).
import { createHash } from "node:crypto";
import type { Block, Mark, Section, SectionRole, Unit } from "@lore/api";
import { NORMALISATION_VERSION } from "./normalise.ts";
import { detectStructure } from "./profiles.ts";
import type { PreflightChoices, RawAsset, RawBlock, RawBook, RawSection } from "./types.ts";
import { unitsFromStarts, sectionsOf, type UnitProposal } from "./units.ts";

export interface CanonicalSection extends Section {
  sourceRef: string;
  /** The raw section key it came from (preflight edits use keys). */
  key: string;
}

export interface CanonicalBook {
  contentVersion: string;
  normalisationVersion: number;
  sections: CanonicalSection[];
  blocks: Block[];
  units: Unit[];
  /** Raw block key per block id: what preflight edits (splits, unit starts) refer to. */
  rawKeys: [string, string][];
  assets: RawAsset[];
  stats: { sections: number; blocks: number; words: number; countingLength: number };
}

/** What a re-import matches against: the current version's sections. */
export interface PreviousSections {
  sections: { id: string; sourceRef: string; title?: string; texts: string[] }[];
}

export class InvalidChoiceError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(message);
    this.name = "InvalidChoiceError";
    this.path = path;
  }
}

export function hashId(prefix: string, ...parts: (string | number)[]): string {
  return `${prefix}-${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16)}`;
}

const ROLES: readonly SectionRole[] = ["front", "body", "part", "back", "notes"];

/** Apply preflight choices: splits at headings, merges, exclusions and role overrides. */
export function applyChoices(raw: RawBook, choices: PreflightChoices): (RawSection & { role: SectionRole })[] {
  const splits = new Set(choices.splits);
  const keys = new Set(raw.sections.map((s) => s.key));
  const blockSection = new Map<string, RawSection>();
  for (const s of raw.sections) for (const b of s.blocks) blockSection.set(b.key, s);
  for (const k of splits) {
    const s = blockSection.get(k);
    const b = s?.blocks.find((x) => x.key === k);
    if (!s || !b) throw new InvalidChoiceError(`splits`, `no block ${k}`);
    if (b.type !== "heading") throw new InvalidChoiceError(`splits`, `block ${k} is not a heading`);
  }

  const split = splitSections(raw, splits);
  const splitKeys = new Set(split.map((s) => s.key));
  for (const k of Object.keys(choices.sections)) {
    const c = choices.sections[k]!;
    // A role written down by the AI check goes with its section; a newer converter may have none of that key.
    const onlySettled = c.settled && c.exclude === undefined && c.mergeWithPrevious === undefined;
    if (!keys.has(k) && !splitKeys.has(k) && onlySettled) continue;
    if (!keys.has(k) && !splitKeys.has(k)) throw new InvalidChoiceError(`sections.${k}`, `no section ${k}`);
    const role = choices.sections[k]!.role;
    if (role !== undefined && !ROLES.includes(role)) throw new InvalidChoiceError(`sections.${k}.role`, "unknown role");
  }

  // Merges, exclusions, roles.
  const out: (RawSection & { role: SectionRole })[] = [];
  for (const s of split) {
    const c = choices.sections[s.key] ?? {};
    const excluded = c.exclude ?? s.preselectExclude !== undefined;
    if (c.mergeWithPrevious) {
      const prev = out.at(-1);
      if (!prev)
        throw new InvalidChoiceError(
          `sections.${s.key}.mergeWithPrevious`,
          "the first section has nothing to merge into",
        );
      if (!excluded) prev.blocks = [...prev.blocks, ...s.blocks];
      continue;
    }
    if (excluded) continue;
    out.push({ ...s, blocks: [...s.blocks], role: c.role ?? s.proposal.role });
  }
  if (out.length === 0 || out.every((s) => s.blocks.length === 0)) {
    throw new InvalidChoiceError("sections", "every section is excluded");
  }
  return out;
}

/**
 * The sections after splits at headings, before merges and exclusions: what the preflight report lists.
 * A section split off at a heading has the key `<section key>@<block key>` and `splitAt` set.
 */
export function splitSections(raw: RawBook, splits: ReadonlySet<string>): (RawSection & { splitAt?: string })[] {
  const split: (RawSection & { splitAt?: string })[] = [];
  for (const s of raw.sections) {
    let cur: RawSection & { splitAt?: string } = { ...s, blocks: [] };
    split.push(cur);
    s.blocks.forEach((b, i) => {
      if (i > 0 && splits.has(b.key)) {
        const key = `${s.key}@${b.key}`;
        cur = {
          key,
          sourceRef: key,
          title: b.text.slice(0, 200),
          level: s.level,
          proposal: s.proposal,
          blocks: [],
          splitAt: b.key,
        };
        split.push(cur);
      }
      cur.blocks.push(b);
    });
  }
  return split;
}

/** Match new sections to the previous version's (LD1): source reference, then title, then block overlap. */
function matchSections(
  sections: { sourceRef: string; title?: string; blocks: RawBlock[] }[],
  prev: PreviousSections | undefined,
): (string | undefined)[] {
  const result: (string | undefined)[] = sections.map(() => undefined);
  if (!prev) return result;
  const free = new Set(prev.sections.map((p) => p.id));
  const take = (i: number, id: string): void => {
    result[i] = id;
    free.delete(id);
  };
  const bySource = new Map(prev.sections.map((p) => [p.sourceRef, p]));
  sections.forEach((s, i) => {
    const p = bySource.get(s.sourceRef);
    if (p && free.has(p.id)) take(i, p.id);
  });
  const uniqueTitle = (list: { title?: string }[], t: string): boolean =>
    list.filter((x) => x.title === t).length === 1;
  sections.forEach((s, i) => {
    if (result[i] || !s.title) return;
    const candidates = prev.sections.filter((p) => free.has(p.id) && p.title === s.title);
    const unmatched = sections.filter((x, j) => !result[j]);
    if (candidates.length === 1 && uniqueTitle(unmatched, s.title)) take(i, candidates[0]!.id);
  });
  sections.forEach((s, i) => {
    if (result[i] || s.blocks.length === 0) return;
    const texts = new Set(s.blocks.map((b) => b.text));
    let best: { id: string; score: number } | undefined;
    let second = 0;
    for (const p of prev.sections) {
      if (!free.has(p.id)) continue;
      const shared = p.texts.filter((t) => texts.has(t)).length;
      const score = shared / Math.max(texts.size, p.texts.length, 1);
      if (!best || score > best.score) {
        second = best?.score ?? 0;
        best = { id: p.id, score };
      } else if (score > second) second = score;
    }
    if (best && best.score >= 0.5 && best.score > second) take(i, best.id);
  });
  return result;
}

export function buildCanonical(opts: {
  raw: RawBook;
  choices: PreflightChoices;
  sourceIdentity: string;
  previous?: PreviousSections;
}): CanonicalBook {
  const chosen = applyChoices(opts.raw, opts.choices);
  const matched = matchSections(chosen, opts.previous);
  const used = new Set(matched.filter((x): x is string => !!x));
  const sections: CanonicalSection[] = [];
  const blocks: Block[] = [];
  const keyToId = new Map<string, string>();
  const rawByBlockId = new Map<string, RawBlock>();
  chosen.forEach((s, i) => {
    let id = matched[i];
    if (!id) {
      id = hashId("sec", opts.sourceIdentity, s.sourceRef);
      for (let n = 2; used.has(id); n++) id = hashId("sec", opts.sourceIdentity, s.sourceRef, n);
      used.add(id);
    }
    const counts = s.role === "body" || s.role === "part";
    const sec: CanonicalSection = {
      id,
      ordinal: i,
      role: s.role,
      counts,
      level: s.level,
      sourceRef: s.sourceRef,
      key: s.key,
    };
    if (s.title !== undefined) sec.title = s.title;
    sections.push(sec);
    const occurrences = new Map<string, number>();
    for (const b of s.blocks) {
      const n = occurrences.get(b.text) ?? 0;
      occurrences.set(b.text, n + 1);
      const blockId = hashId("blk", id, b.text, n);
      keyToId.set(b.key, blockId);
      rawByBlockId.set(blockId, b);
      blocks.push({
        id: blockId,
        sectionId: id,
        seq: blocks.length,
        type: b.type,
        text: b.text,
        marks: [],
        attrs: { ...b.attrs },
      });
    }
  });

  // Marks, with internal targets resolved to block ids; targets left out by the choices are dropped.
  const refs = new Map<string, string[]>();
  for (const block of blocks) {
    const raw = rawByBlockId.get(block.id)!;
    const marks: Mark[] = [];
    for (const m of raw.marks) {
      let value = m.value;
      if (m.internal && value !== undefined) {
        value = keyToId.get(value);
        if (value === undefined) continue;
        if (m.kind === "noteref") {
          const list = refs.get(value) ?? [];
          if (!list.includes(block.id)) list.push(block.id);
          refs.set(value, list);
        }
      }
      marks.push(
        value === undefined
          ? { kind: m.kind, start: m.start, end: m.end }
          : { kind: m.kind, start: m.start, end: m.end, value },
      );
    }
    block.marks = marks;
  }
  for (const block of blocks) {
    if (block.type !== "note") continue;
    const note = block.attrs.note ?? { refs: [] };
    block.attrs.note = { ...note, refs: refs.get(block.id) ?? [] };
  }

  const usedAssets = new Set(blocks.map((b) => b.attrs.figure).filter((x): x is string => !!x));
  const assets = opts.raw.assets.filter((a) => usedAssets.has(a.id));
  const units = buildUnits(opts.raw, chosen, opts.choices, keyToId, blocks);
  const contentVersion = contentVersionOf(sections, blocks, units, assets);
  let words = 0;
  let countingLength = 0;
  const counting = new Set(sections.filter((s) => s.counts).map((s) => s.id));
  for (const b of blocks) {
    words += b.text.split(/\s+/).filter(Boolean).length;
    if (counting.has(b.sectionId)) countingLength += b.text.length;
  }
  return {
    contentVersion,
    normalisationVersion: NORMALISATION_VERSION,
    sections,
    blocks,
    units,
    rawKeys: [...keyToId].map(([k, id]) => [id, k]),
    assets,
    stats: { sections: sections.length, blocks: blocks.length, words, countingLength },
  };
}

export function contentVersionOf(
  sections: Section[],
  blocks: Block[],
  units: Unit[],
  assets: { id: string }[],
): string {
  const h = createHash("sha256");
  h.update(JSON.stringify({ normalisation: NORMALISATION_VERSION }));
  for (const s of sections) h.update(JSON.stringify(["s", s.id, s.role, s.title ?? null, s.level ?? null]));
  for (const b of blocks) h.update(JSON.stringify(["b", b.id, b.seq, b.type, b.text, b.marks, sortKeys(b.attrs)]));
  for (const u of units) h.update(JSON.stringify(["u", u]));
  for (const a of [...assets].map((x) => x.id).sort()) h.update(JSON.stringify(["a", a]));
  return `cv-${h.digest("hex").slice(0, 32)}`;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  }
  return v;
}

/**
 * Units from the structure facets, run on the chosen sections so merges, splits and exclusions are
 * respected (LIB-18); the reader may reject them or replace their starts (LIB-23). Each unit's blocks
 * carry its id. A unit id hashes its first and last block ids, so an unchanged unit keeps its id on
 * re-import and a moved boundary gives a new one.
 */
function buildUnits(
  raw: RawBook,
  chosen: (RawSection & { role: SectionRole })[],
  choices: PreflightChoices,
  keyToId: Map<string, string>,
  blocks: Block[],
): Unit[] {
  if (choices.units?.accept === false) return [];
  const detected = detectStructure({ ...raw, sections: chosen })
    .filter((r) => r.applied)
    .flatMap((r) => r.units ?? []);
  let proposals: UnitProposal[] = detected;
  if (choices.units?.starts) {
    // A unit starts only in the book's body: never in front matter, notes or back matter (apparatus is not
    // the author's units, and per-unit would grant it as if it were).
    const bodyKeys = new Set(chosen.filter((s) => s.role === "body").flatMap((s) => s.blocks.map((b) => b.key)));
    for (const k of choices.units.starts) {
      if (!keyToId.has(k)) throw new InvalidChoiceError("units.starts", `no block ${k} in the chosen sections`);
      if (!bodyKeys.has(k)) throw new InvalidChoiceError("units.starts", `block ${k} is not in the book's body`);
    }
    proposals = unitsFromStarts(sectionsOf({ sections: chosen }), choices.units.starts, detected);
  }
  const seqOf = new Map(blocks.map((b) => [b.id, b]));
  const out: Unit[] = [];
  let lastEnd = -1;
  for (const p of proposals) {
    const start = seqOf.get(keyToId.get(p.startKey) ?? "");
    const end = seqOf.get(keyToId.get(p.endKey) ?? "");
    // Units are contiguous, in order, and never overlap (PD-1).
    if (!start || !end || end.seq < start.seq || start.seq <= lastEnd) continue;
    // The id names the unit's membership (first and last block, so every block between): a revision that
    // moves a boundary gives a new id, so nothing keyed by the old one (reach, unit summaries) carries over
    // to a unit with different text.
    const u: Unit = { id: hashId("unt", start.id, end.id), kind: p.kind, startBlockId: start.id, endBlockId: end.id };
    if (p.label) u.label = p.label;
    out.push(u);
    for (let i = start.seq; i <= end.seq; i++) blocks[i]!.unitId = u.id;
    lastEnd = end.seq;
  }
  return out;
}

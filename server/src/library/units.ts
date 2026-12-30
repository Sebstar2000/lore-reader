// SPDX-License-Identifier: AGPL-3.0-only
// The `units` structure facet (genres/philosophy-and-essays §4.1, LIB-18, PHIL-1): a book made of
// independent pieces (numbered meditations, essays, discourses, letters, poems), each a contiguous range
// of blocks that can be read, cited and bounded on its own. Units do not nest (PD-1); sections carry the
// grouping ("Book IV"), units are the finest self-contained piece.
//
// Detection runs at import in the contract's order. Explicit semantics first (EPUB 3 structural types
// for letters, poems, essays and dialogues). Then markup heuristics, each with a confidence:
//   1. sibling sections that look like pieces: titled or numbered, distinct, short, in a book without
//      the dialogue density of a novel;
//   2. paragraphs that open with a running sequence of numbers restarting in each section;
//   3. unnumbered entries: sections titled only by an ordinal ("Book IV") holding many short,
//      self-contained paragraphs, where a paragraph that opens by pointing back ("And", "Second,",
//      "This then") continues the entry before it.
// The optional model tie-break on a sample (LIB-22) is not built yet; until it is, a book below the
// threshold stays plain prose and the report says so.
//
// Detection is pure and deterministic: the same sections give the same units. The preflight choices can
// reject units or replace their starts (LIB-23), so the build runs the facet on the chosen sections.
import { registerStructureFacet } from "./profiles.ts";
import type { RawBlock, RawMetadata, RawSection } from "./types.ts";

export interface UnitProposal {
  /** Raw block keys of the unit's first and last block. */
  startKey: string;
  endKey: string;
  kind: string;
  /** Display label from the source numbering ("IV.3"), for citation chips and the contents. */
  label?: string;
  /** A section unit's title (an essay's or a discourse's). */
  title?: string;
}

/** A section as detection sees it: after the choices, with its role. */
export interface UnitSection {
  key: string;
  title?: string;
  level: number;
  role: string;
  semantics?: string[];
  blocks: RawBlock[];
}

export interface UnitDetection {
  units: UnitProposal[];
  confidence: number;
  evidence: "semantic" | "heuristic" | "default";
  note: string;
  /** Section keys that hold units. */
  sections: string[];
}

/** Below this the book stays plain prose (LIB-18). */
export const UNITS_THRESHOLD = 0.6;

/** Unit kinds: the library's list plus this facet's `entry`, `dialogue` and `discourse` (§4.1). */
export const UNIT_KINDS = ["poem", "essay", "story", "letter", "play", "case", "entry", "dialogue", "discourse"];

/** EPUB structural semantics as the reader keeps them: lower-cased, vocabulary prefix removed (xml.ts). */
const SEMANTIC_KINDS: Record<string, string> = {
  letter: "letter",
  poem: "poem",
  essay: "essay",
  dialogue: "dialogue",
  "short-story": "story",
  drama: "play",
};
const semanticKind = (t: string): string | undefined => SEMANTIC_KINDS[t.slice(t.lastIndexOf(":") + 1).toLowerCase()];

const KIND_WORDS: [RegExp, string][] = [
  [/\bdiscourses?\b/i, "discourse"],
  [/\b(letters|epistles?)\b/i, "letter"],
  [/\bdialogues?\b/i, "dialogue"],
  [/\bessays?\b/i, "essay"],
  [/\bpoems?\b/i, "poem"],
  [/\b(stories|tales)\b/i, "story"],
];

/** Titles that name apparatus, never a piece. */
const NOT_A_PIECE =
  /^(glossary|index|appendix|notes?|endnotes|bibliography|introduction|preface|foreword|contents|acknowledg|afterword|colophon|imprint|dedication)\b|\bglossary\b/i;
const CONTAINER_TITLE = /^(book|part|volume)\s+[\divxlc]+\.?$/i;
const CHAPTER_TITLE = /^(chapter|ch\.)\s+[\divxlc]+\b/i;
const ROMAN = /^[ivxlcdm]+$/i;
/** A title that is only an ordinal: "IV", "12.", "Book IV", "Part 2". */
const ORDINAL_TITLE = /^(?:(?:book|part|section|letter|essay|discourse)\s+)?([\divxlc]+)\.?$/i;
/** A paragraph that opens a numbered entry: "12. ", "IV. ". */
const NUMBERED = /^\s*(\d{1,3}|[IVXLC]{1,7})\.\s+\S/;
/** Paragraph openings that point back to the entry before (heuristic 3). */
const CONTINUES =
  /^\W*(and|but|or|nor|for|so|then|thus|hence|therefore|again|also|besides|moreover|further|furthermore|second|secondly|third|thirdly|fourth|fifth|sixth|seventh|eighth|ninth|tenth|lastly|finally|like this|like these|in the same way|in like manner)\b/i;
const POINTS_BACK = /^\W*(\S+\s+){0,3}(then|also|these)\b/i;
/** The opening those two are tried on: leading marks and four words fit, and a wall of marks costs nothing. */
const OPENING = 200;
const QUOTE_SPAN = /[“"‘][^“”"‘’]{2,}[”"’]/;

const words = (blocks: readonly RawBlock[]): number =>
  blocks.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);

function romanValue(s: string): number | null {
  if (!ROMAN.test(s)) return null;
  const v: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  let n = 0;
  const t = s.toLowerCase();
  for (let i = 0; i < t.length; i++) {
    const a = v[t[i]!]!;
    const b = i + 1 < t.length ? v[t[i + 1]!]! : 0;
    n += a < b ? -a : a;
  }
  return n;
}

function numberOf(s: string): number | null {
  return /^\d+$/.test(s) ? Number(s) : romanValue(s);
}

/** The ordinal a title carries, as written ("IV" in "Book IV"), or null. */
function ordinalOf(title: string | undefined): string | null {
  const m = ORDINAL_TITLE.exec((title ?? "").trim());
  return m ? m[1]! : null;
}

/** The number a piece's title opens with ("IV" in "IV: Of Providence"), or the whole ordinal title. */
function leadingNumber(title: string | undefined): string | null {
  return ordinalOf(title) ?? /^([\divxlc]+)[.:]\s+\S/i.exec((title ?? "").trim())?.[1] ?? null;
}

function kindWord(text: string | undefined): string | null {
  for (const [re, kind] of KIND_WORDS) if (text && re.test(text)) return kind;
  return null;
}

/** Share of a book's body paragraphs that hold dialogue: a novel's chapters are not pieces. */
function dialogueShare(sections: readonly UnitSection[]): number {
  let paras = 0;
  let dialogue = 0;
  for (const s of sections)
    if (s.role === "body")
      for (const b of s.blocks)
        if (b.type === "paragraph") {
          paras++;
          if (QUOTE_SPAN.test(b.text)) dialogue++;
        }
  return paras ? dialogue / paras : 0;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
};

/** Whether a paragraph continues the entry before it (heuristic 3). */
export function continuesEntry(b: RawBlock): boolean {
  if (b.type !== "paragraph") return true;
  const t = b.text.trim();
  if (!t || /^\p{Ll}/u.test(t)) return true;
  const opening = t.slice(0, OPENING);
  if (CONTINUES.test(opening) || POINTS_BACK.test(opening)) return true;
  return t.split(/\s+/).length <= 6;
}

interface Found {
  section: UnitSection;
  units: UnitProposal[];
  confidence: number;
  evidence: "semantic" | "heuristic";
  how: string;
}

export function detectUnits(input: { sections: readonly UnitSection[]; metadata: RawMetadata }): UnitDetection {
  const { sections, metadata } = input;
  const parentOf = new Map<string, UnitSection | null>();
  sections.forEach((s, i) => {
    let p: UnitSection | null = null;
    for (let j = i - 1; j >= 0; j--)
      if (sections[j]!.level < s.level) {
        p = sections[j]!;
        break;
      }
    parentOf.set(s.key, p);
  });
  const dialogue = dialogueShare(sections);
  const found = new Map<string, Found>();
  const bodyBlocks = (s: UnitSection): RawBlock[] => s.blocks.filter((b) => b.text.trim().length > 0);
  const sectionUnit = (s: UnitSection, kind: string, label?: string): UnitProposal => {
    const bs = bodyBlocks(s);
    const u: UnitProposal = { startKey: bs[0]!.key, endKey: bs[bs.length - 1]!.key, kind };
    if (label) u.label = label;
    if (s.title) u.title = s.title;
    return u;
  };

  // 0. Explicit semantics.
  for (const s of sections) {
    if (s.role !== "body" || !bodyBlocks(s).length) continue;
    const kind = (s.semantics ?? []).map(semanticKind).find((k) => k);
    if (kind)
      found.set(s.key, {
        section: s,
        units: [sectionUnit(s, kind)],
        confidence: 0.95,
        evidence: "semantic",
        how: `marked as ${kind}s in the source`,
      });
  }

  // 1. Sibling sections that look like pieces.
  const groups = new Map<string, UnitSection[]>();
  for (const s of sections) {
    if (s.role !== "body" || found.has(s.key) || !bodyBlocks(s).length) continue;
    const p = parentOf.get(s.key);
    const g = `${p?.key ?? ""}\u0000${s.level}`;
    const group = groups.get(g);
    if (group) group.push(s);
    else groups.set(g, [s]);
  }
  for (const group of groups.values()) {
    const pieces = group.filter((s) => !NOT_A_PIECE.test((s.title ?? "").trim()));
    if (pieces.length < 4) continue;
    const titles = pieces.map((s) => (s.title ?? "").trim());
    const titled = titles.filter(Boolean).length / pieces.length;
    const distinct = new Set(titles.filter(Boolean).map((t) => t.toLowerCase())).size / pieces.length;
    const chapters = titles.filter((t) => CHAPTER_TITLE.test(t)).length / pieces.length;
    const sizes = pieces.map((s) => words(s.blocks));
    // Each piece must hold its own text: a run of near-empty dividers is not a collection.
    if (titled < 0.8 || distinct < 0.8 || chapters >= 0.5 || median(sizes) > 6000 || median(sizes) < 15) continue;
    const parent = parentOf.get(pieces[0]!.key) ?? null;
    const named = kindWord(parent?.title) ?? kindWord(metadata.title);
    // "Book IV", "Part 2": containers that group pieces, not pieces themselves. The named-kind exception
    // applies here too ("Letters" with sections "Book I" to "Book IV" that hold no sections of their own),
    // but never to a container that holds sections: its children are the pieces.
    const parents = new Set([...parentOf.values()].map((p) => p?.key));
    const holdsSections = pieces.some((p) => parents.has(p.key));
    if (titles.filter((t) => CONTAINER_TITLE.test(t)).length / pieces.length >= 0.5 && (!named || holdsSections))
      continue;
    // A novel's titled chapters are not pieces: dialogue density rules them out unless the book or the
    // part names its pieces (discourses quote their interlocutors as much as a novel does).
    if (dialogue >= 0.15 && !named) continue;
    const numerals = titles.filter((t) => ordinalOf(t) !== null).length / pieces.length;
    const verse = pieces.every((s) => s.blocks.filter((b) => b.type === "line").length > s.blocks.length / 3);
    const kind = named ?? (verse ? "poem" : numerals >= 0.8 && median(sizes) < 500 ? "entry" : "essay");
    const partNumber = ordinalOf(parent?.title);
    // A set whose largest piece dwarfs the rest (three short texts and a long one) is less likely a set of
    // like pieces: lower the confidence and say so, so the reader checks the starts in preflight.
    const uneven = Math.max(...sizes) > 20 * median(sizes);
    for (const s of pieces) {
      const own = leadingNumber(s.title);
      const n = own !== null ? numberOf(own) : null;
      const label = n !== null ? (partNumber ? `${partNumber}.${n}` : String(n)) : undefined;
      found.set(s.key, {
        section: s,
        units: [sectionUnit(s, kind, label)],
        confidence: (named || numerals >= 0.8 ? 0.8 : 0.7) - (uneven ? 0.1 : 0),
        evidence: "heuristic",
        how: `${pieces.length} sibling ${kind === "entry" ? "entries" : `${kind}s`} with their own titles${uneven ? ", of very uneven length" : ""}`,
      });
    }
  }

  // 2. Numbered paragraphs, restarting in each section. A short numbered list inside one section is a
  // list, not a collection: entries need a numbering that restarts in a second section, or a long run.
  const numberedRuns = new Map<string, number>();
  for (const s of sections) {
    if (s.role !== "body" || found.has(s.key)) continue;
    const n = s.blocks.filter((b) => b.type === "paragraph" && NUMBERED.test(b.text)).length;
    if (n >= 3) numberedRuns.set(s.key, n);
  }
  for (const s of sections) {
    if (!numberedRuns.has(s.key)) continue;
    if (numberedRuns.size < 2 && numberedRuns.get(s.key)! < 8) continue;
    if (s.role !== "body" || found.has(s.key)) continue;
    const paras = s.blocks.filter((b) => b.type === "paragraph" && b.text.trim());
    const numbered = paras
      .map((b) => ({ b, n: NUMBERED.exec(b.text) }))
      .filter((x) => x.n)
      .map((x) => ({ b: x.b, n: numberOf(x.n![1]!) ?? -1 }));
    if (numbered.length < 3) continue;
    const running = numbered.filter((x, i) => i === 0 || x.n === numbered[i - 1]!.n + 1).length / numbered.length;
    const first = numbered[0]!.n;
    if (running < 0.9 || first > 2) continue;
    const starts: { b: RawBlock; n: number }[] = [...numbered];
    // An unnumbered first paragraph before "2." is entry 1.
    if (first === 2 && paras[0] !== numbered[0]!.b) starts.unshift({ b: paras[0]!, n: 1 });
    const part = ordinalOf(s.title);
    found.set(s.key, {
      section: s,
      units: entryUnits(
        s,
        starts.map((x) => x.b.key),
        starts.map((x) => (part ? `${part}.${x.n}` : String(x.n))),
      ),
      confidence: 0.85,
      evidence: "heuristic",
      how: "numbered entries",
    });
  }

  // 3. Unnumbered entries in ordinal-titled sections.
  if (dialogue < 0.1) {
    const shaped = sections.filter((s) => {
      if (s.role !== "body" || found.has(s.key) || ordinalOf(s.title) === null) return false;
      const inner = s.blocks.slice(1).some((b) => b.type === "heading");
      const paras = s.blocks.filter((b) => b.type === "paragraph" && b.text.trim());
      return !inner && paras.length >= 12 && median(paras.map((b) => words([b]))) <= 250;
    });
    // Most of the collection's paragraphs must stand alone; then every section of that shape is read as
    // entries, including one whose entries happen to run over several paragraphs.
    const paras = shaped.flatMap((s) => s.blocks.filter((b) => b.type === "paragraph" && b.text.trim()));
    const cont = paras.length ? paras.filter((b) => continuesEntry(b)).length / paras.length : 1;
    const candidates = cont <= 0.2 ? shaped : [];
    if (candidates.length >= 3)
      for (const s of candidates) {
        const starts: string[] = [];
        let first = true;
        for (const b of s.blocks) {
          if (!b.text.trim() || (first && b.type === "heading")) continue;
          if (first || !continuesEntry(b)) starts.push(b.key);
          first = false;
        }
        const part = ordinalOf(s.title)!;
        found.set(s.key, {
          section: s,
          units: entryUnits(
            s,
            starts,
            starts.map((_, i) => `${part}.${i + 1}`),
          ),
          confidence: 0.65,
          evidence: "heuristic",
          how: "unnumbered entries, one per self-contained paragraph",
        });
      }
  }

  const list = sections.filter((s) => found.has(s.key)).map((s) => found.get(s.key)!);
  if (!list.length)
    return {
      units: [],
      confidence: 0,
      evidence: "default",
      note: "No independent pieces found: no numbered entries, and no run of short titled sections.",
      sections: [],
    };
  const units = list.flatMap((f) => f.units);
  const confidence = Math.min(...list.map((f) => f.confidence));
  const how = [...new Set(list.map((f) => f.how))].join("; ");
  return {
    units,
    confidence,
    evidence: list.some((f) => f.evidence === "semantic") ? "semantic" : "heuristic",
    note: `${units.length} units: ${how}.`,
    sections: list.map((f) => f.section.key),
  };
}

/** Entries from their start keys: each runs to the block before the next start, within its section. */
function entryUnits(s: UnitSection, starts: string[], labels: string[]): UnitProposal[] {
  const keys = s.blocks.filter((b) => b.text.trim()).map((b) => b.key);
  const at = new Map(keys.map((k, i) => [k, i]));
  return starts.map((k, i) => {
    const from = at.get(k) ?? -1;
    const to = i + 1 < starts.length ? (at.get(starts[i + 1]!) ?? -1) - 1 : keys.length - 1;
    return { startKey: k, endKey: keys[Math.max(from, to)]!, kind: "entry", label: labels[i]! };
  });
}

/**
 * Units from starts the reader chose (LIB-23), in body sections only: each start keeps the kind and label
 * of the detected unit starting there, else the kind of the detected unit it falls in, else `entry`. A unit ends at the next start or at its section's end, so units never
 * cross a section boundary.
 */
export function unitsFromStarts(
  sections: readonly UnitSection[],
  starts: readonly string[],
  detected: readonly UnitProposal[],
): UnitProposal[] {
  const want = new Set(starts);
  const byStart = new Map(detected.map((u) => [u.startKey, u]));
  const out: UnitProposal[] = [];
  for (const s of sections) {
    if (s.role !== "body") continue;
    const keys = s.blocks.filter((b) => b.text.trim()).map((b) => b.key);
    const at = new Map(keys.map((k, i) => [k, i]));
    // The detected unit a moved start falls in: a moved essay start stays an essay (and keeps its unit
    // summary's kind), it does not silently become an entry.
    const inSection = detected.flatMap((d) => {
      const a = at.get(d.startKey);
      const b = at.get(d.endKey);
      return a !== undefined && b !== undefined ? [{ d, a, b }] : [];
    });
    const around = (k: string): UnitProposal | undefined => {
      const i = at.get(k)!;
      return inSection.find((x) => x.a <= i && i <= x.b)?.d;
    };
    const here = keys.filter((k) => want.has(k));
    here.forEach((k, i) => {
      const end = i + 1 < here.length ? keys[at.get(here[i + 1]!)! - 1]! : keys[keys.length - 1]!;
      const d = byStart.get(k);
      const u: UnitProposal = { startKey: k, endKey: end, kind: d?.kind ?? around(k)?.kind ?? "entry" };
      if (d?.label) u.label = d.label;
      if (d?.title) u.title = d.title;
      out.push(u);
    });
  }
  return out;
}

/** Sections as detection sees them; a section the choices gave a role carries it as `role`. */
export function sectionsOf(raw: { sections: readonly (RawSection & { role?: string })[] }): UnitSection[] {
  return raw.sections.map((s) => {
    const u: UnitSection = { key: s.key, level: s.level, role: s.role ?? s.proposal.role, blocks: s.blocks };
    if (s.title !== undefined) u.title = s.title;
    if (s.semantics) u.semantics = s.semantics;
    return u;
  });
}

registerStructureFacet({
  id: "units",
  version: "1",
  threshold: UNITS_THRESHOLD,
  detect: (raw) => {
    const d = detectUnits({ sections: sectionsOf(raw), metadata: raw.metadata });
    return { confidence: d.confidence, evidence: d.evidence, note: d.note, sections: d.sections, units: d.units };
  },
});

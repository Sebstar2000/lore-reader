// SPDX-License-Identifier: AGPL-3.0-only
// Section role proposals (LIB-12): explicit semantics first (epub:type and ARIA roles on the section and
// its ancestors, landmarks, `linear="no"`), then title and position heuristics. Every proposal carries a
// confidence and a reason for the preflight report. Also the high-confidence boilerplate that is
// preselected for exclusion, visibly (LIB-24): the source's own table of contents and its licence text.
import type { SectionRole } from "@lore/api";
import type { RawBlock, RoleProposal } from "./types.ts";

export interface SectionSignals {
  title?: string;
  /** Semantic types of the section's start element and its ancestors, innermost first. */
  types: string[][];
  /** The section's own semantic types, innermost first, below the document body (unit kinds read these). */
  ownTypes?: string[];
  /** Landmarks say this section is before (`front`) or at/after (`body`) the start of the body. */
  landmark?: "front" | "body" | "back";
  /** From a spine item marked `linear="no"`. */
  nonLinear?: boolean;
  /** Text before the first table of contents entry of a book that has one. */
  beforeToc?: boolean;
  /** Has deeper entries under it in the source's table of contents. */
  hasChildren?: boolean;
  /** A notes section the importer generated (LIB-13), or a role the converter already knows. */
  fixed?: RoleProposal;
  blocks: RawBlock[];
}

const FRONT_TYPES = new Set([
  "frontmatter",
  "titlepage",
  "halftitlepage",
  "preface",
  "foreword",
  "dedication",
  "epigraph",
  "acknowledgments",
  "toc",
  "copyright-page",
  "imprint",
  "introduction",
  "preamble",
  "contributors",
  "errata",
  "abstract",
  "loi",
  "lot",
  "seriespage",
  "cover",
]);
const BACK_TYPES = new Set([
  "backmatter",
  "appendix",
  "afterword",
  "colophon",
  "index",
  "glossary",
  "bibliography",
  "credits",
]);
const NOTES_TYPES = new Set(["endnotes", "footnotes", "rearnotes"]);
const BODY_TYPES = new Set(["bodymatter", "chapter", "division", "subchapter", "prologue", "epilogue", "conclusion"]);
const PART_TYPES = new Set(["part", "volume"]);

const FRONT_TITLE =
  /^(preface|foreword|introduction|contents|table of contents|dedication|acknowledg(e)?ments?|prefatory note|note on the text|translator'?’?s? (preface|note|introduction)|editor'?’?s? (preface|note|introduction)|advertisement|epigraph|title page|list of illustrations|illustrations|half[- ]title|copyright)\b/i;
const NOTES_TITLE = /^(notes|footnotes|endnotes)$/i;
const BACK_TITLE = /^(appendix|afterword|index|glossary|bibliography|transcriber'?’?s? notes?|colophon)\b/i;
const PART_TITLE =
  /^(part|book|volume)\s+([0-9]+|[ivxlcdm]+|the\s+\w+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i;
const LICENCE = /project gutenberg(™|-tm)? licen[cs]e|full project gutenberg|start of (the|this) project gutenberg/i;

export function wordCount(blocks: RawBlock[]): number {
  let n = 0;
  for (const b of blocks) n += b.text.split(/\s+/).filter(Boolean).length;
  return n;
}

/** Share of the section's text that sits inside internal links (a contents page is nearly all links). */
function linkShare(blocks: RawBlock[]): number {
  let total = 0;
  let linked = 0;
  for (const b of blocks) {
    if (b.type === "heading") continue;
    total += b.text.length;
    for (const m of b.marks) if (m.kind === "link" && m.internal) linked += m.end - m.start;
  }
  return total === 0 ? 0 : linked / total;
}

function fromTypes(types: string[][]): RoleProposal | undefined {
  for (const level of types) {
    for (const t of level) {
      if (NOTES_TYPES.has(t)) return { role: "notes", confidence: 0.95, reason: `marked as ${t} in the source` };
      if (PART_TYPES.has(t)) return { role: "part", confidence: 0.9, reason: `marked as ${t} in the source` };
      if (FRONT_TYPES.has(t)) return { role: "front", confidence: 0.95, reason: `marked as ${t} in the source` };
      if (BACK_TYPES.has(t)) return { role: "back", confidence: 0.95, reason: `marked as ${t} in the source` };
      if (BODY_TYPES.has(t)) return { role: "body", confidence: 0.9, reason: `marked as ${t} in the source` };
    }
  }
  return undefined;
}

export interface Proposal {
  proposal: RoleProposal;
  preselectExclude?: string;
}

/**
 * A section is the source's licence text only when that is what it mostly is: it names the licence,
 * and at least half its words are in paragraphs about the source (a quoted licence line is not enough).
 */
function isLicenceText(blocks: SectionSignals["blocks"], words: number): boolean {
  if (!blocks.some((b) => LICENCE.test(b.text))) return false;
  const about = wordCount(blocks.filter((b) => /project gutenberg/i.test(b.text)));
  return words > 0 && about / words >= 0.5;
}

export function proposeRoles(sections: SectionSignals[]): Proposal[] {
  const out: Proposal[] = sections.map((s) => {
    const words = wordCount(s.blocks);
    const title = (s.title ?? "").trim();
    let proposal = s.fixed ?? fromTypes(s.types);
    if (!proposal && s.landmark) {
      proposal = { role: s.landmark, confidence: 0.85, reason: "placed by the source's landmarks" };
    }
    if (!proposal && NOTES_TITLE.test(title)) proposal = { role: "notes", confidence: 0.75, reason: "titled as notes" };
    if (!proposal && PART_TITLE.test(title) && words <= 60) {
      proposal = { role: "part", confidence: 0.75, reason: "a part title with little text" };
    }
    if (proposal?.role === "body" && s.hasChildren && words <= 60) {
      proposal = { role: "part", confidence: 0.8, reason: "a heading over sections of its own, with little text" };
    }
    const p: Proposal = proposal ? { proposal } : { proposal: { role: "body", confidence: 0.5, reason: "default" } };
    const contents = s.types.some((l) => l.includes("toc")) || (linkShare(s.blocks) >= 0.8 && s.blocks.length >= 3);
    if (contents || /^(table of )?contents$/i.test(title)) p.preselectExclude = "the source's own table of contents";
    else if (LICENCE.test(title) || isLicenceText(s.blocks, words)) {
      p.preselectExclude = "the source's licence text";
    }
    (p as Proposal & { words: number; heuristic: boolean }).words = words;
    (p as Proposal & { heuristic: boolean }).heuristic = !proposal;
    return p;
  });

  // Position heuristics for sections without semantics. The body starts at the first section that is
  // neither tiny, nor titled as front matter, nor a contents list; what comes before it is front matter.
  const info = out as (Proposal & { words: number; heuristic: boolean })[];
  const candidate =
    (tinyCounts: boolean) =>
    (p: (typeof info)[number], i: number): boolean =>
      p.proposal.role === "body" &&
      !sections[i]!.beforeToc &&
      !(
        p.heuristic &&
        ((tinyCounts && p.words < 60) || FRONT_TITLE.test(sections[i]!.title ?? "") || p.preselectExclude)
      ) &&
      !(p.heuristic && linkShare(sections[i]!.blocks) >= 0.3);
  // In a book of short sections, size says nothing: fall back to titles alone.
  let firstBody = info.findIndex(candidate(true));
  if (firstBody < 0) firstBody = info.findIndex(candidate(false));
  info.forEach((p, i) => {
    if (!p.heuristic) return;
    const title = sections[i]!.title ?? "";
    if (sections[i]!.beforeToc) {
      p.proposal = { role: "front", confidence: 0.6, reason: "before the first table of contents entry" };
    } else if (firstBody >= 0 && i < firstBody) {
      p.proposal = FRONT_TITLE.test(title)
        ? { role: "front", confidence: 0.75, reason: "titled as front matter, before the body" }
        : { role: "front", confidence: 0.55, reason: "before the first substantial section" };
    } else if (firstBody >= 0 && i > firstBody && BACK_TITLE.test(title)) {
      p.proposal = { role: "back", confidence: 0.7, reason: "titled as back matter" };
    } else if (sections[i]!.nonLinear) {
      p.proposal = {
        role: firstBody >= 0 && i > firstBody ? "back" : "front",
        confidence: 0.7,
        reason: "outside the reading order in the source",
      };
    } else {
      p.proposal = { role: "body", confidence: 0.6, reason: "main text by position" };
    }
  });
  return info.map(({ proposal, preselectExclude }) =>
    preselectExclude === undefined ? { proposal } : { proposal, preselectExclude },
  );
}

export function roleCounts(role: SectionRole): boolean {
  return role === "body" || role === "part";
}

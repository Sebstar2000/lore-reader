// SPDX-License-Identifier: AGPL-3.0-only
// The structure-detection hook (LIB-18, LIB-19) and profile detection (LIB-20 to LIB-22).
//
// The hook is generic: it runs each registered structure facet's detector in registration order and
// knows no genre or facet by name. Release 1 registers `prose` here; `units` registers with its module
// (M21), `verse` and `script` with their profiles.
//
// Profiles supply their own detection signals through the profile registry. A profile is proposed only
// when the book's metadata names its kind of book (subjects or classification codes): structure and
// sample signals raise or lower the confidence and are shown in the report, but alone they never propose
// a profile, because without a model tie-break (the `extract` role, M10) they cannot tell a novel from a
// narrative history, and a wrong `open` policy would spoil the book. With no confident proposal the book
// has no profile and the safest policy, `progressive` (LIB-21).
import type { RawBook, RawSection } from "./types.ts";
import type { UnitProposal } from "./units.ts";
import { wordCount } from "./roles.ts";

export type BoundaryPolicy = "progressive" | "per-unit" | "open";

// ---- Structure facets ----

export interface StructureResult {
  facet: string;
  version: string;
  applied: boolean;
  confidence: number;
  /** How it was decided, in the contract's order. */
  evidence: "semantic" | "heuristic" | "model" | "default";
  note: string;
  /** Section keys the structure applies to. */
  sections: string[];
  /** Units the structure proposes (the `units` facet; verse and script add theirs), as raw block keys. */
  units?: UnitProposal[];
}

export interface StructureFacet {
  id: string;
  version: string;
  /** Below this the structure does not apply and the text stays prose (LIB-18). */
  threshold: number;
  detect(raw: RawBook): Omit<StructureResult, "facet" | "version" | "applied">;
}

const structureFacets: StructureFacet[] = [];

export function registerStructureFacet(f: StructureFacet): void {
  if (structureFacets.some((x) => x.id === f.id)) throw new Error(`structure facet ${f.id} is already registered`);
  structureFacets.push(f);
}

/** Run every registered structure facet over a converted book (LIB-18). */
export function detectStructure(raw: RawBook): StructureResult[] {
  return structureFacets.map((f) => {
    const r = f.detect(raw);
    const applied = r.confidence >= f.threshold;
    return {
      facet: f.id,
      version: f.version,
      ...r,
      applied,
      note: applied ? r.note : `${r.note} Below the threshold, so the text stays plain prose.`,
      ...(applied || !r.units ? {} : { units: [] }),
    };
  });
}

registerStructureFacet({
  id: "prose",
  version: "1",
  threshold: 0,
  detect: (raw) => ({
    confidence: 1,
    evidence: "default",
    note: "Plain prose: sections, paragraphs and headings.",
    sections: raw.sections.map((s) => s.key),
  }),
});

// ---- Signals ----

/** Deterministic signals read from the converted text (no model). */
export interface TextSignals {
  /** Share of body paragraphs that contain dialogue. */
  dialogueShare: number;
  /** Distinct capitalised names recurring mid-sentence across several sections. */
  recurringNames: number;
  /** Share of titled sections whose title looks like "Chapter N" or a bare numeral. */
  chapterHeadings: number;
  /** Note references per 1,000 words. */
  notesPerThousand: number;
  /** Argument markers ("therefore", "it follows") per 1,000 words. */
  argumentPerThousand: number;
  words: number;
}

const QUOTE_SPAN = /[“"‘][^“”"‘’]{2,}[”"’]/;
const CHAPTER = /^(chapter|ch\.)\s+[\divxlc]+\b|^[\divxlc]+\.?$/i;
const ARGUMENT =
  /\b(therefore|thus|hence|consequently|it follows|for this reason|objection|we must conclude|in other words)\b/gi;
const STOP_NAMES = new Set([
  "I",
  "The",
  "A",
  "An",
  "And",
  "But",
  "He",
  "She",
  "It",
  "They",
  "We",
  "You",
  "Mr",
  "Mrs",
  "Miss",
  "Dr",
  "Sir",
  "God",
  "Lord",
  "Chapter",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);

function bodySections(raw: RawBook): RawSection[] {
  const body = raw.sections.filter((s) => s.proposal.role === "body");
  return body.length ? body : raw.sections;
}

export function textSignals(raw: RawBook): TextSignals {
  const sections = bodySections(raw);
  let paragraphs = 0;
  let dialogue = 0;
  let words = 0;
  let notes = 0;
  let argument = 0;
  const nameSections = new Map<string, number>();
  for (const s of sections) {
    const names = new Set<string>();
    for (const b of s.blocks) {
      if (b.type !== "paragraph") continue;
      paragraphs++;
      if (QUOTE_SPAN.test(b.text)) dialogue++;
      notes += b.marks.filter((m) => m.kind === "noteref").length;
      argument += b.text.match(ARGUMENT)?.length ?? 0;
      // Capitalised words not at a sentence start.
      for (const m of b.text.matchAll(/(?<![.!?:;“"‘]\s)(?<!^)\b([A-Z][a-z]{2,})\b/g)) {
        if (!STOP_NAMES.has(m[1]!)) names.add(m[1]!);
      }
    }
    words += wordCount(s.blocks);
    for (const n of names) nameSections.set(n, (nameSections.get(n) ?? 0) + 1);
  }
  const minSections = Math.max(3, Math.ceil(sections.length / 3));
  const recurringNames = [...nameSections.values()].filter((c) => c >= minSections).length;
  const titled = raw.sections.filter((s) => s.title);
  const chapterHeadings = titled.length
    ? titled.filter((s) => CHAPTER.test(s.title!.trim())).length / titled.length
    : 0;
  const k = Math.max(words, 1) / 1000;
  return {
    dialogueShare: paragraphs ? dialogue / paragraphs : 0,
    recurringNames,
    chapterHeadings,
    notesPerThousand: notes / k,
    argumentPerThousand: argument / k,
    words,
  };
}

// ---- Profiles ----

export interface Signal {
  /** What was seen, for the report. */
  name: string;
  kind: "metadata" | "structure" | "sample" | "model";
  /** Contribution to the profile's score; negative for counter-signals. */
  weight: number;
}

export interface ProfileDefinition {
  id: string;
  label: string;
  facets: string[];
  policy: BoundaryPolicy;
  /** The profile's own detection signals (genres/<profile>.md, "Detection signals"). */
  signals(input: { metadata: RawBook["metadata"]; structure: StructureResult[]; text: TextSignals }): Signal[];
}

const profiles: ProfileDefinition[] = [];

export function registerProfile(p: ProfileDefinition): void {
  if (profiles.some((x) => x.id === p.id)) throw new Error(`profile ${p.id} is already registered`);
  profiles.push(p);
}

export function listProfiles(): readonly ProfileDefinition[] {
  return profiles;
}

export function getProfile(id: string): ProfileDefinition | undefined {
  return profiles.find((p) => p.id === id);
}

const subjectMatch = (metadata: RawBook["metadata"], re: RegExp): string | undefined =>
  (metadata.subjects ?? []).find((s) => re.test(s));

// Fiction (genres/fiction.md §3).
registerProfile({
  id: "fiction",
  label: "Fiction",
  facets: ["prose", "narrative"],
  policy: "progressive",
  signals: ({ metadata, text }) => {
    const out: Signal[] = [];
    const subject = subjectMatch(metadata, /\bfiction\b|\bnovels?\b|\bshort stories\b|^FIC\d*|^8\d3(\.|$)/i);
    if (subject) out.push({ name: `subject "${subject}"`, kind: "metadata", weight: 0.55 });
    if (metadata.series) out.push({ name: "series metadata", kind: "metadata", weight: 0.05 });
    if (text.dialogueShare >= 0.15)
      out.push({
        name: `dialogue in ${Math.round(text.dialogueShare * 100)}% of paragraphs`,
        kind: "sample",
        weight: 0.15,
      });
    if (text.recurringNames >= 3)
      out.push({ name: `${text.recurringNames} names recur across chapters`, kind: "sample", weight: 0.15 });
    if (text.chapterHeadings >= 0.5) out.push({ name: '"Chapter N" headings', kind: "structure", weight: 0.1 });
    if (text.notesPerThousand >= 3) out.push({ name: "dense footnotes", kind: "structure", weight: -0.2 });
    if (text.argumentPerThousand >= 1.5) out.push({ name: "argumentative prose", kind: "sample", weight: -0.2 });
    return out;
  },
});

// Essays, philosophy and politics (genres/philosophy-and-essays.md §3).
registerProfile({
  id: "philosophy-essays",
  label: "Essays, philosophy and politics",
  facets: ["prose", "units", "ideas"],
  policy: "open",
  signals: ({ metadata, structure, text }) => {
    const out: Signal[] = [];
    const subject = subjectMatch(
      metadata,
      /philosoph|\bethics\b|\bstoic|\bessays?\b|political science|\bpolitics\b|^[BJ][A-Z]?\d|^(1\d\d|32\d)(\.|$)/i,
    );
    if (subject) out.push({ name: `subject "${subject}"`, kind: "metadata", weight: 0.55 });
    if (structure.some((s) => s.facet === "units" && s.applied))
      out.push({ name: "titled essays or numbered entries", kind: "structure", weight: 0.15 });
    if (text.argumentPerThousand >= 1.5)
      out.push({
        name: `${text.argumentPerThousand.toFixed(1)} argument markers per 1,000 words`,
        kind: "sample",
        weight: 0.15,
      });
    if (text.recurringNames >= 5 && text.dialogueShare >= 0.2)
      out.push({ name: "strong narrative signals", kind: "sample", weight: -0.25 });
    return out;
  },
});

export interface ProfileProposal {
  profileId: string | null;
  facets: string[];
  policy: BoundaryPolicy;
  confidence: number;
  signals: (Signal & { profileId: string })[];
  /** Whether a model call was made (LIB-22); none until the provider layer (M10). */
  modelCall: null;
  note: string;
}

/** Above this the proposal stands (LIB-21). */
export const PROFILE_THRESHOLD = 0.6;
/** And it must lead the runner-up by this much. */
const PROFILE_MARGIN = 0.15;

export function proposeProfile(raw: RawBook, structure: StructureResult[]): ProfileProposal {
  const text = textSignals(raw);
  const scored = profiles.map((p) => {
    const signals = p.signals({ metadata: raw.metadata, structure, text }).map((s) => ({ ...s, profileId: p.id }));
    const score = Math.max(
      0,
      Math.min(
        1,
        signals.reduce((n, s) => n + s.weight, 0),
      ),
    );
    return { p, signals, score, fromMetadata: signals.some((s) => s.kind === "metadata" && s.weight > 0.3) };
  });
  scored.sort((a, b) => b.score - a.score);
  const all = scored.flatMap((s) => s.signals);
  const best = scored[0];
  const runnerUp = scored[1]?.score ?? 0;
  if (best && best.fromMetadata && best.score >= PROFILE_THRESHOLD && best.score - runnerUp >= PROFILE_MARGIN) {
    return {
      profileId: best.p.id,
      facets: [...best.p.facets],
      policy: best.p.policy,
      confidence: round(best.score),
      signals: all,
      modelCall: null,
      note: `Proposed from the book's metadata and text.`,
    };
  }
  const leaning = best && best.score > 0 ? ` The text leans towards ${best.p.label.toLowerCase()}.` : "";
  return {
    profileId: null,
    facets: ["prose"],
    policy: "progressive",
    confidence: round(best?.score ?? 0),
    signals: all,
    modelCall: null,
    note:
      `No profile proposed: the metadata does not say what kind of book this is, and the AI tie-break is not ` +
      `available yet.${leaning} The book reads normally with the safest spoiler setting; choose a profile if you know it.`,
  };
}

/** The facets and policy for a profile chosen by the reader. */
export function resolveProfile(
  profileId: string | null,
  policy: BoundaryPolicy | undefined,
): { profileId: string | null; facets: string[]; policy: BoundaryPolicy } {
  if (profileId === null) return { profileId: null, facets: ["prose"], policy: policy ?? "progressive" };
  const p = getProfile(profileId);
  if (!p) throw new Error(`unknown profile ${profileId}`);
  return { profileId, facets: [...p.facets], policy: policy ?? p.policy };
}

const round = (n: number): number => Math.round(n * 100) / 100;

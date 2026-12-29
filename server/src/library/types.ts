// SPDX-License-Identifier: AGPL-3.0-only
// Shapes inside the import pipeline. A converter turns a source file into a RawBook: sections with
// proposed roles and blocks with normalised text, keyed by source references rather than ids. Preflight
// choices are applied to it and ids are derived when it is built into canonical text (build.ts).
import type { BlockAttrs, BlockType, MarkKind, SectionRole } from "@lore/api";

export type SourceFormat = "epub" | "txt";

export interface Warning {
  code:
    | "missing-alt-text"
    | "dropped-svg"
    | "dropped-image"
    | "missing-asset"
    | "encoding-fallback"
    | "empty-section"
    | "unresolved-link"
    | "dropped-content"
    | "untested-language";
  message: string;
  /** The section key it concerns, if any. */
  section?: string;
}

export interface RawMark {
  kind: MarkKind;
  start: number;
  end: number;
  /** Internal `link` and `noteref`: the target's raw block key. External link: the URL. */
  value?: string;
  /** Internal links and noterefs point at raw block keys; set when `value` is such a key. */
  internal?: boolean;
}

export interface RawBlock {
  /** Unique within the raw book; stable for the same source and converter version. */
  key: string;
  type: BlockType;
  text: string;
  marks: RawMark[];
  attrs: BlockAttrs;
}

export interface RoleProposal {
  role: SectionRole;
  /** 0 to 1. */
  confidence: number;
  /** Why: semantic markup, landmarks, title, position, the AI check. */
  reason: string;
  /** Set where the AI check answered (LIB-22): it agreed, changed the role, or doubted it without changing it. */
  ai?: "agreed" | "changed" | "unsure";
}

export interface RawSection {
  /** Unique within the raw book: the source reference, used for preflight edits and id derivation. */
  key: string;
  /** Source document and fragment (LIB data model, Section extension). */
  sourceRef: string;
  title?: string;
  level: number;
  proposal: RoleProposal;
  /** EPUB 3 structural semantics of the section's start element (`letter`, `z3998:poem`), for structure facets. */
  semantics?: string[];
  /** High-confidence boilerplate, preselected for exclusion (LIB-24). */
  preselectExclude?: string;
  blocks: RawBlock[];
}

export interface RawAsset {
  /** Content hash of the sanitised bytes; also the asset id. */
  id: string;
  mediaType: string;
  size: number;
  width?: number;
  height?: number;
  role: "figure";
  sourceRef: string;
}

export type ContributorRole = "author" | "translator" | "editor" | "illustrator";

export interface RawMetadata {
  title?: string;
  subtitle?: string;
  language?: string;
  /** Contributors with roles, in source order (LIB-28). */
  contributors?: { name: string; role: ContributorRole; sortName?: string }[];
  /** Sanitised to plain text. */
  description?: string;
  publisher?: string;
  /** Original publication date and edition date, kept apart (LIB-29). */
  originalPublished?: string;
  editionDate?: string;
  subjects?: string[];
  series?: { name: string; index?: number };
  /** Standard identifiers as found (LIB-28a). */
  identifiers: { scheme: string; value: string }[];
  /** The strongest identifier, used in the source identity (LD1). */
  strongestIdentifier?: string;
}

export interface TxtReport {
  encoding: string;
  /** The typical wrap width found, in characters. */
  wrapWidth: number;
  /** Headings proposed from layout, with the pattern that matched. */
  headings: { text: string; pattern: string; line: number }[];
  paragraphs: number;
}

export interface RawBook {
  format: SourceFormat;
  converter: { id: string; version: string };
  metadata: RawMetadata;
  sections: RawSection[];
  assets: RawAsset[];
  warnings: Warning[];
  txt?: TxtReport;
  /** The source's declared cover, stored by the converter in standard sizes under covers/ (LIB-32). */
  cover?: RawCover;
}

export type CoverSize = "small" | "medium" | "large";

export interface RawCover {
  /** Content hash of the source image; the cover id. */
  id: string;
  sourceRef: string;
  sizes: { size: CoverSize; mediaType: string; width: number; height: number; bytes: number }[];
}

/**
 * Preflight choices (LIB-23). `title`, `sections` and `splits` shape the canonical text and are kept with
 * the content version; `book` (metadata, cover, rights, profile) is about the book record only and never
 * makes a content version (LIB-33). Collection memberships arrive with collections (M23).
 */
export interface PreflightChoices {
  title?: string;
  /** Per section key: a role override and whether it is excluded. */
  sections: Record<
    string,
    {
      role?: SectionRole;
      exclude?: boolean;
      mergeWithPrevious?: boolean;
      /** The role was settled at an earlier import with an AI check, not chosen by a person (LIB-16). */
      settled?: true;
    }
  >;
  /** Heading block keys at which a section is split. */
  splits: string[];
  /** Units (LIB-23): reject them, or replace their starts with these raw block keys. Shapes the text. */
  units?: { accept?: boolean; starts?: string[] };
  book?: BookChoices;
}

export interface RightsChoice {
  label: "user-supplied" | "public-domain";
  source?: string;
  sourceId?: string;
  note?: string;
}

export interface BookChoices {
  /** Edited metadata fields (validated by library/metadata.ts). */
  metadata?: Record<string, unknown>;
  /** Use the source's cover or the generated one. */
  cover?: "source" | "generated";
  rights?: RightsChoice;
  /** The reader's profile choice: a profile id or none, and a policy (data model §3). */
  profile?: { profileId: string | null; policy?: "progressive" | "per-unit" | "open" };
}

export const emptyChoices = (): PreflightChoices => ({ sections: {}, splits: [] });

/** Converter versions: a change in output is a new version (LIB-16). */
export const CONVERTERS = {
  epub: { id: "lore-epub", version: "1" },
  txt: { id: "lore-txt", version: "1" },
} as const;

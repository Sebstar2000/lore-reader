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
  /** Why: semantic markup, landmarks, title, position. */
  reason: string;
}

export interface RawSection {
  /** Unique within the raw book: the source reference, used for preflight edits and id derivation. */
  key: string;
  /** Source document and fragment (LIB data model, Section extension). */
  sourceRef: string;
  title?: string;
  level: number;
  proposal: RoleProposal;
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

export interface RawMetadata {
  title?: string;
  language?: string;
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
}

/** Preflight choices for the canonical text (LIB-23). Metadata, profile and collections arrive at M05. */
export interface PreflightChoices {
  title?: string;
  /** Per section key: a role override and whether it is excluded. */
  sections: Record<string, { role?: SectionRole; exclude?: boolean; mergeWithPrevious?: boolean }>;
  /** Heading block keys at which a section is split. */
  splits: string[];
}

export const emptyChoices = (): PreflightChoices => ({ sections: {}, splits: [] });

/** Converter versions: a change in output is a new version (LIB-16). */
export const CONVERTERS = {
  epub: { id: "lore-epub", version: "1" },
  txt: { id: "lore-txt", version: "1" },
} as const;

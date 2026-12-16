// SPDX-License-Identifier: MPL-2.0
// Annotation and tag shapes shared by the server and every client (annotations-and-notebook §7, data model
// §6). Annotations and tags are synced records (`annotation`, `tag`); these are their bodies.
import type { TextRange } from "./canonical.ts";

export const ANNOTATION_KINDS = ["highlight", "note", "bookmark"] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

/** Highlight colours are palette names, never colour values (NOTE-2). Themes render each name. */
export const HIGHLIGHT_COLOURS = ["yellow", "green", "blue", "pink", "purple"] as const;
export type HighlightColour = (typeof HIGHLIGHT_COLOURS)[number];

export const ANCHOR_STATUSES = ["exact", "moved", "fuzzy", "orphaned"] as const;
export type AnchorStatus = (typeof ANCHOR_STATUSES)[number];

/** A text-quote selector (NOTE-7): the selected text plus up to 32 UTF-16 code units of context. */
export interface QuoteSelector {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/**
 * Where an annotation is attached: a content version, a range in it and the quote. The client writes it;
 * the server re-anchors it to the current content version on write (NOTE-12) and when the book changes
 * (NOTE-8), and builds the quote itself from the stored text whenever it knows the version.
 */
export interface AnnotationAnchor {
  contentVersion: string;
  range: TextRange;
  quote: QuoteSelector;
}

/** The `annotation` record body. `status` to `checkedVersion` are written by the server only. */
export interface AnnotationBody {
  bookId: string;
  kind: AnnotationKind;
  /** Release 1 has private annotations only (P2); sharing later adds values, not a sync path. */
  audience: "private";
  anchor: AnnotationAnchor;
  /** Highlights only. */
  colour?: HighlightColour;
  noteText?: string;
  /** Bookmarks: an optional title. */
  title?: string;
  tagIds?: string[];
  /** The reader chose to keep an unresolved item as an unanchored note (NOTE-10): never painted. */
  detached?: boolean;
  /** Set when an edit resurrected a record another device deleted (sync §7.2): the deleted record's id. */
  restoredFrom?: string;
  // ---- server-only ----
  status: AnchorStatus;
  /** Fuzzy matches: the similarity found (0 to 1). */
  confidence?: number | null;
  /** The anchor as the reader made it, kept once the server or a repair rewrote it (NOTE-10). */
  original?: AnnotationAnchor | null;
  /** The reader confirmed or reattached the anchor (NOTE-10). */
  repaired?: boolean;
  /** The book version this anchor was last resolved against; the re-anchoring job resumes from it. */
  checkedVersion: string;
}

/** The `tag` record body (NOTE-28): rename is one change; merge points one tag at another. */
export interface TagBody {
  name: string;
  /** Server-only: the case-insensitive form names are matched by. */
  normalisedName?: string;
  /** This tag was merged into another; items carrying it show the other. */
  mergedInto?: string;
}

/** Whether an anchor's range may be painted on a copy of the given content version (NOTE-I1, NOTE-13). */
export function paintable(a: Pick<AnnotationBody, "status" | "detached" | "anchor">, contentVersion: string): boolean {
  return a.status !== "orphaned" && !a.detached && a.anchor.contentVersion === contentVersion;
}

/** Items the reader should look at: fuzzy matches to check and orphans to repair (NOTE-9, NOTE-10). */
export function needsRepair(a: Pick<AnnotationBody, "status" | "detached" | "repaired">): boolean {
  return !a.detached && (a.status === "orphaned" || a.status === "fuzzy");
}

/** Tag names match case-insensitively (NOTE-28). */
export function normaliseTagName(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}

/** The notebook export format (D25: every export names its format and a semantic version). */
export const NOTEBOOK_EXPORT_FORMAT = "lore.notebook";
export const NOTEBOOK_EXPORT_VERSION = "1.0.0";

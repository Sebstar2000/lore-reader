// SPDX-License-Identifier: MPL-2.0
// The Engine API's shapes (spec/areas/reading-engine.md §6). Locators, ranges and blocks are the
// foundation's (data model §2); DOM positions never leave the engine (ENG-I1).
import type { Block, Locator, SectionRole, TextRange } from "@lore/api";

export type { Block, Locator, TextRange };

/** Major.minor of the Engine API. A new hint or event is a minor version; a breaking change is a major. */
export const ENGINE_API_VERSION = "1.0";

/** A section as the Canonical Text API's manifest lists it. */
export interface ManifestSection {
  id: string;
  ordinal: number;
  role: SectionRole;
  counts: boolean;
  title?: string | null;
  level?: number | null;
}

/** The parts of the Canonical Text API manifest (`getManifest`) the engine reads. Hosts pass it as served. */
export interface EngineManifest {
  contentVersion: string;
  sections: ManifestSection[];
  /** Units (poems, essays, letters), for `units.*` hints. */
  units?: { id: string; startSeq: number }[];
}

/** One section as the Canonical Text API serves it (`GET .../text/sections/{sectionId}`). */
export interface SectionPayload {
  contentVersion: string;
  section: { id: string };
  blocks: Block[];
}

/**
 * Host loaders (ENG-2). The engine has no network access of its own: text and assets arrive only through
 * these. A loader returns data, or a URL on a host-controlled, non-network scheme (blob URLs on the web,
 * the Apple apps' custom schemes). `http:` and `https:` URLs are refused.
 */
export interface HostLoaders {
  loadSection(sectionId: string): Promise<SectionPayload | string>;
  loadAsset(assetId: string): Promise<string>;
}

/** Rendering hints (§6.6). Unknown hints are ignored with a warning (ENG-14). */
export interface RenderingHints {
  "verse.lineNumbers"?: "off" | number;
  "verse.preserveIndent"?: boolean;
  "verse.keepStanzas"?: number;
  "script.layout"?: "stacked" | "hanging" | "auto";
  "script.stageStyle"?: "italic" | "bracketed";
  "units.startOnNewPage"?: boolean;
  "units.titleInRunningHead"?: boolean;
  "notes.style"?: "popover" | "jump";
}

export type Theme = "light" | "sepia" | "dark" | "black" | "contrast-light" | "contrast-dark" | "system";

/**
 * Resolved preferences (ENG-27): the host merges user-level preferences with per-book overrides; the engine
 * applies them and stores nothing. M06 applies the theme and the footnote style; the rest arrive with the
 * web reader (M07, ENG-25).
 */
export interface EnginePreferences {
  theme?: Theme;
  footnotes?: "popover" | "jump";
}

/** What the reader is allowed to see, from the host (§6.1 `setReaderContext`). Used by search and the boundary marker. */
export interface ReaderContext {
  policy?: "open" | "progressive" | "per-unit";
  frontier?: Locator;
  boundary?: Locator;
}

export interface OpenOptions {
  manifest: EngineManifest;
  /** Where to open. None opens at the start of the book. */
  locator?: Locator;
  /** `restore` when the host is returning the reader to a saved position; `open` otherwise. */
  restoring?: boolean;
  preferences?: EnginePreferences;
  hints?: Record<string, unknown>;
  readerContext?: ReaderContext;
  loaders: HostLoaders;
}

export type Painter = "highlight-api" | "overlay";

export interface Capabilities {
  apiVersion: string;
  engineVersion: string;
  painter: Painter;
  spread: boolean;
  fonts: string[];
}

export interface ReadyEvent {
  locations: number;
  capabilities: Capabilities;
}

export type Movement = "open" | "restore" | "read" | "jump" | "reflow" | "follow-audio" | "assistive";

export type JumpSource =
  "toc" | "link" | "footnote" | "search" | "scrubber" | "goto" | "annotation" | "citation" | "back";

/**
 * A position report (§6.3). M06 reports the locator, section and location; `visibleRange`, progress,
 * pages, reading spans, dwell and time left arrive with the web reader's layouts (M07, ENG-46 to ENG-48).
 */
export interface PositionReport {
  locator: Locator;
  sectionId: string;
  sectionRole: SectionRole;
  counts: boolean;
  location: { current: number; total: number };
  movement: Movement;
  jumpSource?: JumpSource;
}

export interface GoToTarget {
  locator?: Locator;
  location?: number;
  sectionId?: string;
  source?: JumpSource;
}

/**
 * A rectangle in engine coordinates: CSS pixels from the top left of the engine's frame, which fills the
 * host's container. Hosts add the container's offset to place their own chrome (an action menu).
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A text-quote selector (data model §2): the exact text and up to 32 code units either side. */
export interface QuoteSelector {
  exact: string;
  prefix: string;
  suffix: string;
}

export interface RangeInfo {
  range: TextRange;
  text: string;
  quote: QuoteSelector;
  rects: Rect[];
}

/** Decoration groups (§6.1). `facet:<id>` groups carry facet margin cues. */
export type DecorationGroup =
  | "highlight"
  | "note"
  | "bookmark"
  | "read-along-word"
  | "read-along-sentence"
  | "boundary"
  | "search"
  | "citation"
  | `facet:${string}`;

export interface DecorationItem {
  id: string;
  /** A range is painted; a point (or, in a margin group, a range's start) gets a margin marker. */
  range?: TextRange;
  point?: Locator;
  /** A named style token (ENG-30), resolved per theme; never a raw colour. */
  style: string;
  label?: string;
  ariaLabel?: string;
}

export interface DecorateResult {
  /** Items that were not painted, with why. Every other item is painted. */
  skipped: { id: string; code: "unknown-block" | "offset-out-of-range" | "unknown-style" | "invalid-item" }[];
}

export interface LocateResult {
  /** Null when the point is on a margin marker rather than on text. */
  locator: Locator | null;
  decorations: { id: string; group: DecorationGroup }[];
}

export type SelectionEvent = RangeInfo;

export interface EngineEvents {
  ready: ReadyEvent;
  position: PositionReport;
  layout: { painter: Painter };
  selection: SelectionEvent;
  selectionCleared: Record<string, never>;
  tap: { zone: "left" | "center" | "right"; x: number; y: number; locator?: Locator };
  decorationActivated: { id: string; group: DecorationGroup };
  noteRef: { noteBlockId: string; refBlockId: string };
  linkActivated: { url: string };
  figureActivated: { blockId: string; assetId: string };
  sectionAnnounced: { sectionId: string; title?: string };
  error: { code: EngineErrorCode; message: string };
}

export type EngineEventName = keyof EngineEvents;

export type EngineErrorCode =
  | "content-version-mismatch"
  | "section-load-failed"
  | "unknown-block"
  | "offset-out-of-range"
  | "unknown-section"
  | "invalid-preferences"
  | "invalid-request"
  | "not-open"
  | "unsupported";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

/**
 * The Engine API (§6.1), the same in process and over the message bridge (ENG-4): every operation is
 * asynchronous so the two are interchangeable.
 */
export interface Engine {
  open(options: OpenOptions): Promise<ReadyEvent>;
  close(): Promise<void>;
  goTo(target: GoToTarget): Promise<PositionReport>;
  getPosition(): Promise<PositionReport | null>;
  locate(x: number, y: number): Promise<LocateResult | null>;
  rangeInfo(range: TextRange): Promise<RangeInfo>;
  decorate(group: DecorationGroup, items: DecorationItem[]): Promise<DecorateResult>;
  clearDecorations(group: DecorationGroup): Promise<void>;
  setSelection(range: TextRange): Promise<void>;
  clearSelection(): Promise<void>;
  setPreferences(preferences: EnginePreferences): Promise<EnginePreferences>;
  setReaderContext(context: ReaderContext): Promise<void>;
  capabilities(): Promise<Capabilities>;
  on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void;
}

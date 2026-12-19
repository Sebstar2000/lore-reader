// SPDX-License-Identifier: MPL-2.0
// The Engine API's shapes (spec/areas/reading-engine.md §6). Locators, ranges and blocks are the
// foundation's (data model §2); DOM positions never leave the engine (ENG-I1).
import type { SeqRange } from "@lore/api";
import type { Block, Locator, SectionRole, TextRange, TimingEntry } from "@lore/api";
import type { EnginePreferences } from "./preferences.ts";
import type { SearchDone, SearchHit, SearchOptions } from "./search.ts";

export type { EnginePreferences } from "./preferences.ts";
export type { SearchDone, SearchHit, SearchOptions, SearchSnippet } from "./search.ts";

export type { Block, Locator, TextRange, TimingEntry };

/** Major.minor of the Engine API. A new hint or event is a minor version; a breaking change is a major. */
export const ENGINE_API_VERSION = "1.3";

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
  /** The book's language (BCP 47), for hyphenation and word counting. */
  language?: string | null;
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
  /**
   * Bundled font files (ENG-28), by key (`<package>/<file>` from the font catalogue): the bytes, or a URL on
   * a host-controlled scheme. Optional: without it only the system stacks are offered.
   */
  loadFont?(key: string): Promise<ArrayBuffer | string>;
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

/** What the reader is allowed to see, from the host (§6.1 `setReaderContext`). Used by search and the boundary marker. */
export interface ReaderContext {
  policy?: "open" | "progressive" | "per-unit";
  frontier?: Locator;
  boundary?: Locator;
  /**
   * Per-unit only: the unit block ranges in bounds (reached units and the unit holding the point, from
   * `eligibleUnitRanges` in `@lore/api`). Inside a unit, only these are searched; outside units the
   * boundary point applies (ENG-38, BND-3).
   */
  eligible?: SeqRange[];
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
  /** The host's words for what the engine shows or announces itself, in the reader's language (WEB-54). */
  strings?: Partial<EngineStrings>;
}

/**
 * Every word the engine puts on screen or gives to assistive technology itself (API 1.2). Hosts pass their
 * own, translated; the English defaults stand in for any left out. `{label}` is replaced where it appears.
 */
export interface EngineStrings {
  /** The frame's title, and the name of the text's landmark (ENG-39). */
  frameTitle: string;
  textLabel: string;
  note: string;
  /** A note with a label, such as "Note 3". */
  noteNumbered: string;
  goToNote: string;
  close: string;
  figure: string;
  imageUnavailable: string;
  boundary: string;
}

/** Where `nextDecoration` moved (ENG-45): the decoration, its label for announcing, and the report. */
export interface DecorationVisit {
  id: string;
  group: DecorationGroup;
  /** The decoration's `ariaLabel`, else its `label`, else its group. */
  label: string;
  range?: TextRange;
  point?: Locator;
  /** The text the decoration covers, at most 200 code units, for announcing. */
  text: string;
  position: PositionReport;
}

export interface NextDecorationOptions {
  /** 1 (the default) for the next decoration after the last one visited or the page start; -1 for the one before. */
  direction?: 1 | -1;
  /** Groups to visit. Default: every group except read-along and search. */
  groups?: DecorationGroup[];
}

/** What read-along paints (ENG-34): the host caps it by timing quality and the reader's choice. */
export type ReadAlongGranularity = "word+sentence" | "sentence" | "word" | "off";

export interface ReadAlongMode {
  granularity: ReadAlongGranularity;
  /** Turn pages or scroll to keep the spoken word visible (ENG-35). */
  follow: boolean;
}

/**
 * The host's audio clock (ENG-33): where playback is, how fast it runs and whether it is playing. The engine
 * interpolates between updates, so a few a second are enough; it takes the time of receipt as the moment.
 */
export interface ReadAlongClock {
  positionMs: number;
  rate: number;
  playing: boolean;
}

/**
 * What a speech engine without a clock is saying now (device read-aloud, audio AUD-42; API 1.3): the word
 * from its boundary callback and the sentence around it. Either may be null.
 */
export interface ReadAlongSpoken {
  word?: TextRange | null;
  sentence?: TextRange | null;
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

/** A position report (§6.3, ENG-46 to ENG-48), emitted once per settled movement. */
export interface PositionReport {
  /** The first character of the first line on the visible page or viewport. */
  locator: Locator;
  /** The whole page, spread or viewport; the server computes the reader point from it (BND-2). */
  visibleRange: TextRange;
  sectionId: string;
  sectionRole: SectionRole;
  counts: boolean;
  location: { current: number; total: number };
  /** Counting sections only (ENG-19, B6). */
  progress: { book: number; section: number };
  /** Paged mode: the page within the section. */
  page?: { index: number; count: number };
  /** The source page in force, when the book has page break marks. */
  pageLabel?: string;
  movement: Movement;
  jumpSource?: JumpSource;
  /** Only on forward reading movements (ENG-I5): the range the reader just moved past. */
  readingSpan?: TextRange;
  /** Time on, and words in, the previous view (D-ENG-3). */
  dwellMs: number;
  wordsVisible: number;
  /** A jump that lands beyond the frontier the host supplied (WEB-24). */
  pastFrontier?: boolean;
  /** Minutes left at the reader's pace (ENG-21); `learning` while the pace is still the default. */
  timeLeft?: { sectionMin: number; bookMin: number; learning: boolean; paceWpm: number };
}

/** The progress model for a host scrubber (ENG-20). Hosts derive a preview for any location from it. */
export interface ProgressModel {
  locations: number;
  sections: {
    id: string;
    title: string | null;
    role: SectionRole;
    counts: boolean;
    locations: { first: number; last: number };
  }[];
  frontier?: { locator: Locator; location: number };
}

export interface LayoutEvent {
  painter: Painter;
  mode: "paged" | "scroll";
  spread: boolean;
  /** Paged mode: pages in the current section. */
  pages?: number;
}

/** A key the engine did not use itself, for host shortcuts (WEB-25). Never sent while a field has focus. */
export interface KeyEvent {
  key: string;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
}

export interface GoToTarget {
  locator?: Locator;
  location?: number;
  /** Book progress from 0 to 1 (counting sections only), for a scrubber. */
  progress?: number;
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
  layout: LayoutEvent;
  selection: SelectionEvent;
  selectionCleared: Record<string, never>;
  tap: { zone: "left" | "center" | "right"; x: number; y: number; locator?: Locator };
  decorationActivated: { id: string; group: DecorationGroup };
  noteRef: { noteBlockId: string; refBlockId: string };
  linkActivated: { url: string };
  figureActivated: { blockId: string; assetId: string };
  sectionAnnounced: { sectionId: string; title?: string };
  searchHit: SearchHit;
  searchDone: SearchDone;
  key: KeyEvent;
  /** A word tapped during read-along, at the word's start, so the host can play from it (ENG-36). */
  readAlongWord: { locator: Locator };
  /** Following stopped because the reader moved by hand, or started again (ENG-35; API 1.3). */
  followChanged: { following: boolean };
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
  /** One page (paged) or one viewport (scroll); a reading movement. Resolves null at the end of the book. */
  next(): Promise<PositionReport | null>;
  previous(): Promise<PositionReport | null>;
  /** Walk the jump stack (ENG-22); null when there is nowhere to go. */
  back(): Promise<PositionReport | null>;
  forward(): Promise<PositionReport | null>;
  progressModel(): Promise<ProgressModel>;
  /** Starts a search (cancelling any running one); hits stream as `searchHit`, then `searchDone`. */
  search(query: string, options?: SearchOptions): Promise<{ searchId: number }>;
  cancelSearch(): Promise<void>;
  locate(x: number, y: number): Promise<LocateResult | null>;
  rangeInfo(range: TextRange): Promise<RangeInfo>;
  decorate(group: DecorationGroup, items: DecorationItem[]): Promise<DecorateResult>;
  clearDecorations(group: DecorationGroup): Promise<void>;
  setSelection(range: TextRange): Promise<void>;
  clearSelection(): Promise<void>;
  setPreferences(preferences: EnginePreferences): Promise<Required<EnginePreferences>>;
  setReaderContext(context: ReaderContext): Promise<void>;
  capabilities(): Promise<Capabilities>;
  /**
   * Moves to the next (or previous) decoration and returns it with its label, so keyboard and screen-reader
   * users reach annotations without a pointer (ENG-45). A decoration on the page on screen does not move the
   * page; one elsewhere is a jump with source `annotation`. Null when there is none in that direction.
   */
  nextDecoration(options?: NextDecorationOptions): Promise<DecorationVisit | null>;
  /** Timings for one section's audio (ENG-33), replacing any loaded before; read-along starts. */
  readAlongLoad(sectionId: string, entries: TimingEntry[]): Promise<void>;
  /** The audio clock (ENG-33); the highlight moves on its own between updates while playing. */
  readAlongClock(clock: ReadAlongClock): Promise<void>;
  /** Granularity and follow (ENG-34, ENG-35). Turning follow on resumes following after a manual move. */
  readAlongMode(mode: Partial<ReadAlongMode>): Promise<ReadAlongMode>;
  /** The word and sentence being spoken now, from a speech engine with no clock (API 1.3); read-along starts. */
  readAlongSpeak(spoken: ReadAlongSpoken): Promise<void>;
  /** Ends read-along: the highlight goes, taps are taps again. */
  readAlongStop(): Promise<void>;
  on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void;
}

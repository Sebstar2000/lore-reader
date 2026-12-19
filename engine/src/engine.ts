// SPDX-License-Identifier: MPL-2.0
// The in-process Engine (spec/areas/reading-engine.md §6). It renders a book's canonical blocks into an
// isolated same-origin frame it creates inside the host's container, and speaks only through the Engine
// API: operations in, events out (ENG-1). It never opens a network connection (ENG-2, ENG-I4) and stores
// nothing (P7).
//
// Every section is rendered once at open; the layout (layout.ts) attaches a window of them and pages or
// scrolls it (ENG-15 to ENG-17). Position reports carry the visible range, progress, pages, time left and
// an honest movement (ENG-46 to ENG-48): only page turns and scrolling of about a viewport are reading;
// everything else is a jump, and opening, restoring and reflowing are neither.
import { type Block, type Locator, nextChangeAfter, spokenAt, type TextRange, type TimingEntry } from "@lore/api";
import { choosePainter, Decorations, isGroup } from "./decorations.ts";
import { FONT_FAMILIES, FONT_IDS, fontKey, fontStack, type FontId } from "./fonts.ts";
import { type ResolvedHints, resolveHints } from "./hints.ts";
import { Layout } from "./layout.ts";
import { mapped, toDomRange, toLocator } from "./mapping.ts";
import {
  checkPreferences,
  DEFAULT_PREFERENCES,
  FONT_SIZE_PX,
  mergePreferences,
  preferenceVars,
  type ResolvedPreferences,
} from "./preferences.ts";
import { BookMetrics, Pace } from "./progress.ts";
import {
  BLOCK_ATTR,
  directionOf,
  DISPLAY_ATTR,
  newRegistry,
  type RenderRegistry,
  renderBlock,
  renderSection,
} from "./render.ts";
import { hitRange, MAX_HITS, runSearch, type SearchOptions, snippet } from "./search.ts";
import { BASE_CSS, themeCss } from "./styles.ts";
import { BookText } from "./text.ts";
import {
  type Capabilities,
  type DecorateResult,
  type DecorationGroup,
  type DecorationItem,
  type DecorationVisit,
  type Engine,
  ENGINE_API_VERSION,
  EngineError,
  type EngineEventName,
  type EngineEvents,
  type EngineManifest,
  type EnginePreferences,
  type GoToTarget,
  type HostLoaders,
  type JumpSource,
  type LocateResult,
  type ManifestSection,
  type Movement,
  type NextDecorationOptions,
  type OpenOptions,
  type Painter,
  type PositionReport,
  type ProgressModel,
  type RangeInfo,
  type ReadAlongClock,
  type ReadAlongMode,
  type ReadAlongSpoken,
  type ReaderContext,
  type ReadyEvent,
  type SectionPayload,
  type EngineStrings,
} from "./types.ts";

export const ENGINE_VERSION = "0.9.0";

/** The engine's own words in English, for any the host leaves out (API 1.2). */
export const DEFAULT_STRINGS: EngineStrings = {
  frameTitle: "Book text",
  textLabel: "Book text",
  note: "Note",
  noteNumbered: "Note {label}",
  goToNote: "Go to note",
  close: "Close",
  figure: "Figure",
  imageUnavailable: "Image unavailable",
  boundary: "Book knowledge stops here",
};

/** The host's strings over the defaults; anything that is not a string is ignored. */
function resolveStrings(given: Partial<EngineStrings> | undefined): EngineStrings {
  const out = { ...DEFAULT_STRINGS };
  for (const k of Object.keys(out) as (keyof EngineStrings)[]) {
    const v = given?.[k];
    if (typeof v === "string" && v.trim()) out[k] = v.slice(0, 200);
  }
  return out;
}

export interface EngineOptions {
  /** `auto` chooses per platform (D-ENG-2); tests force one painter to run the same suite on both. */
  painter?: "auto" | Painter;
  /**
   * URL schemes host loaders may return (ENG-2). Default `blob:`; the Apple apps add their own custom
   * schemes. Network schemes are always refused.
   */
  allowedSchemes?: string[];
  /** Where warnings go (unknown hints). Default `console.warn`. */
  warn?: (message: string) => void;
  /** Quiet time after the last scroll event before a scroll counts as settled (ENG-48). Default 150 ms. */
  settleMs?: number;
}

const JUMP_SOURCES: readonly JumpSource[] = [
  "toc",
  "link",
  "footnote",
  "search",
  "scrubber",
  "goto",
  "annotation",
  "citation",
  "back",
];

// Refused even if a host lists them: these reach the network or run code. `data:` is refused so every byte
// arrives through a loader the host controls.
const NETWORK_SCHEMES = /^(https?|wss?|ftp|file|javascript|data):/i;

/** Continuous scrolling of at most this many viewports per gesture is reading; more is a jump (§6.3). */
const READING_SCROLL_VIEWPORTS = 1.5;
/** Jumps the back stack remembers (ENG-22). */
const MAX_STACK = 50;

class Emitter {
  private readonly handlers = new Map<string, Set<(p: unknown) => void>>();

  on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(handler as (p: unknown) => void);
    return () => set.delete(handler as (p: unknown) => void);
  }

  emit<K extends EngineEventName>(event: K, payload: EngineEvents[K]): void {
    for (const h of this.handlers.get(event) ?? []) {
      try {
        h(payload);
      } catch (e) {
        console.error(e);
      }
    }
  }
}

interface OpenState {
  manifest: EngineManifest;
  sections: Map<string, ManifestSection>;
  text: BookText;
  metrics: BookMetrics;
  hints: ResolvedHints;
  loaders: HostLoaders;
  frame: HTMLIFrameElement;
  doc: Document;
  win: Window;
  root: HTMLElement;
  content: HTMLElement;
  sectionEls: Map<string, HTMLElement>;
  sectionBlocks: Map<string, Element[]>;
  blockEls: Map<string, Element>;
  ordered: Element[];
  registry: RenderRegistry;
  decorations: Decorations;
  layout: Layout;
  preferences: ResolvedPreferences;
  pace: Pace;
  context: ReaderContext;
  position: PositionReport | null;
  /** The point the layout keeps on screen through reflows (ENG-23, ENG-I6). */
  anchor: Locator;
  /**
   * Text the reader is acting on (a tapped decoration, a selection): a reflow keeps it on screen too, so a
   * host panel that narrows the page (a two-page spread becoming one page) never hides what it is about.
   * Cleared by the next movement.
   */
  focus: Locator | undefined;
  /** When the previous report was made, for dwell (D-ENG-3). */
  reportedAt: number;
  backStack: Locator[];
  forwardStack: Locator[];
  /** Font faces already added to the frame, by key. */
  fonts: Set<string>;
  search: { id: number; cancelled: boolean } | null;
  /** Scroll mode: distance the reader scrolled since the last settled report, and the last offset seen. */
  scrolled: number;
  lastTop: number;
  /** Scroll events before this time come from the engine's own moves. */
  quietUntil: number;
  /** The font faces the engine loaded itself, ready before layout. */
  faces: WeakSet<FontFace>;
  /** The last selection the engine reported or the host set, so neither repeats. */
  selectionKey: string | null;
  cleanup: (() => void)[];
  popover?: { el: HTMLElement; returnTo: HTMLElement | null } | undefined;
  strings: EngineStrings;
  /** Scroll mode: a scroll that settles before this time followed keyboard or assistive focus (ENG-40). */
  assistiveUntil: number;
  /** The decoration `nextDecoration` last visited, while the reader stays on its page (ENG-45). */
  visited: { key: string; at: Locator; report: PositionReport | null } | null;
  readAlong: ReadAlongState;
}

/** Read-along (ENG-33 to ENG-36): what is loaded, the clock, and what is painted. */
interface ReadAlongState {
  active: boolean;
  entries: TimingEntry[] | null;
  clock: (ReadAlongClock & { at: number }) | null;
  spoken: ReadAlongSpoken | null;
  mode: ReadAlongMode;
  /** The reader moved by hand while following; following waits for the host to turn it on again. */
  paused: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  painted: string;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Checks a group the host may paint. The engine owns `boundary`: it draws it from `setReaderContext`. */
function hostGroup(group: DecorationGroup): void {
  if (!isGroup(group)) throw new EngineError("invalid-request", `Unknown decoration group "${String(group)}".`);
  if (group === "boundary") {
    throw new EngineError("invalid-request", "The boundary marker is drawn from setReaderContext, not decorate.");
  }
}

export class InProcessEngine implements Engine {
  private readonly container: HTMLElement;
  private readonly options: Required<EngineOptions>;
  private readonly events = new Emitter();
  private state: OpenState | null = null;
  /** Bumped by every open and close, so a slow open that was overtaken never installs itself. */
  private generation = 0;

  constructor(container: HTMLElement, options: EngineOptions = {}) {
    this.container = container;
    this.options = {
      painter: options.painter ?? "auto",
      allowedSchemes: options.allowedSchemes ?? ["blob:"],
      warn: options.warn ?? ((m) => console.warn(m)),
      settleMs: options.settleMs ?? 150,
    };
  }

  on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }

  // ---- open and close ----

  // ---- open and close ----

  async open(options: OpenOptions): Promise<ReadyEvent> {
    const generation = ++this.generation;
    this.teardown();
    const manifest = options?.manifest;
    if (!manifest || typeof manifest.contentVersion !== "string" || !Array.isArray(manifest.sections)) {
      throw new EngineError("invalid-request", "open needs a manifest with a content version and sections.");
    }
    const loaders = options.loaders;
    if (!loaders || typeof loaders.loadSection !== "function" || typeof loaders.loadAsset !== "function") {
      throw new EngineError("invalid-request", "open needs both host loaders.");
    }
    checkPreferences(options.preferences ?? {});
    const hints = resolveHints(options.hints, this.options.warn);
    const sections = [...manifest.sections].sort((a, b) => a.ordinal - b.ordinal);
    const payloads = await Promise.all(sections.map((s) => this.loadSection(loaders, manifest, s)));
    if (generation !== this.generation) {
      throw new EngineError("invalid-request", "A later open or close replaced this open.");
    }
    // Reading order is seq order: blocks rise through each section and across sections, and ids are unique.
    // The engine checks rather than trusts this, because the mapping and the joined text both rely on it.
    const seen = new Set<string>();
    let lastSeq = -Infinity;
    for (const p of payloads) {
      for (const b of p.blocks) {
        if (seen.has(b.id) || !(b.seq > lastSeq)) {
          throw new EngineError("section-load-failed", "Sections hold repeated or out-of-order blocks.");
        }
        seen.add(b.id);
        lastSeq = b.seq;
      }
    }
    if (!seen.size) throw new EngineError("invalid-request", "The book has no blocks.");

    const strings = resolveStrings(options.strings);
    const frame = this.container.ownerDocument.createElement("iframe");
    frame.setAttribute("title", strings.frameTitle);
    frame.style.cssText = "border:0;width:100%;height:100%;display:block;";
    this.container.append(frame);
    try {
      return await this.build(options, generation, frame, manifest, sections, payloads, hints, strings);
    } catch (e) {
      // A failed open leaves nothing behind: no frame, no half-built state.
      if (this.state?.frame === frame) this.teardown();
      frame.remove();
      throw e;
    }
  }

  private async build(
    options: OpenOptions,
    generation: number,
    frame: HTMLIFrameElement,
    manifest: EngineManifest,
    sections: ManifestSection[],
    payloads: SectionPayload[],
    hints: ResolvedHints,
    strings: EngineStrings,
  ): Promise<ReadyEvent> {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new EngineError("unsupported", "The engine could not create its frame.");
    // The frame's first document is a quirks-mode about:blank. Writing a doctype puts it in standards mode,
    // so the viewport, line boxes and image sizing measure the same in every browser.
    if (doc.compatMode !== "CSS1Compat") {
      doc.open();
      doc.write("<!DOCTYPE html><html><head></head><body></body></html>");
      doc.close();
    }
    if (!doc.head) doc.documentElement.prepend(doc.createElement("head"));
    if (!doc.body) doc.documentElement.append(doc.createElement("body"));
    // The frame's own content security policy (ENG-2), in addition to the host page's: no network sources;
    // images and fonts only from the host's schemes. The engine runs no script inside the frame.
    const csp = doc.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    const schemes = this.options.allowedSchemes.join(" ");
    csp.content = `default-src 'none'; img-src ${schemes}; font-src ${schemes}; style-src 'unsafe-inline'`;
    doc.head.append(csp);
    // The book's language and direction (ENG-39, WEB-54); blocks in another language carry their own.
    const dir = directionOf(manifest.language);
    if (dir) {
      doc.documentElement.lang = manifest.language!;
      doc.documentElement.dir = dir;
    }
    installStyles(doc, win, `${themeCss()}\n${BASE_CSS}`);

    const root = doc.createElement("div");
    root.className = [
      "lore-root",
      `lore-script-${hints["script.layout"]}`,
      hints["script.stageStyle"] === "bracketed" ? "lore-stage-bracketed" : "",
      hints["verse.lineNumbers"] !== "off" ? "lore-line-numbers" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const overlay = doc.createElement("div");
    overlay.className = "lore-overlay";
    overlay.setAttribute("aria-hidden", "true");
    overlay.setAttribute(DISPLAY_ATTR, "");
    const content = doc.createElement("main");
    content.className = "lore-content";
    content.setAttribute("aria-label", strings.textLabel);
    const margin = doc.createElement("div");
    margin.className = "lore-margin";
    margin.setAttribute(DISPLAY_ATTR, "");
    root.append(overlay, content, margin);
    doc.body.append(root);

    // Every section is rendered now, detached; the layout attaches a window of them.
    const registry = newRegistry();
    const unitStarts = new Set<number>(
      hints["units.startOnNewPage"] ? (manifest.units ?? []).map((u) => u.startSeq) : [],
    );
    const allBlocks: Block[] = [];
    const sectionEls = new Map<string, HTMLElement>();
    const sectionBlocks = new Map<string, Element[]>();
    const order: string[] = [];
    sections.forEach((s, i) => {
      const blocks = payloads[i]!.blocks;
      allBlocks.push(...blocks);
      const el = renderSection(doc, s, blocks, hints, registry, unitStarts);
      sectionEls.set(s.id, el);
      sectionBlocks.set(s.id, [...el.querySelectorAll(`[${BLOCK_ATTR}]`)]);
      if (blocks.length) order.push(s.id);
    });
    const text = new BookText(allBlocks);
    const ordered = order.flatMap((id) => sectionBlocks.get(id)!);
    const blockEls = new Map(ordered.map((el) => [el.getAttribute(BLOCK_ATTR)!, el]));
    const sectionMap = new Map(sections.map((s) => [s.id, s]));
    const preferences = mergePreferences(
      { ...DEFAULT_PREFERENCES, footnotes: hints["notes.style"] },
      options.preferences ?? {},
    );

    const layout = new Layout({
      doc,
      win,
      root,
      content,
      order,
      sectionEl: (id) => sectionEls.get(id)!,
      blocksOf: (id) => sectionBlocks.get(id) ?? [],
      sectionOf: (blockId) => text.block(blockId)!.sectionId,
      blockEl: (id) => blockEls.get(id),
    });
    const state: OpenState = {
      manifest,
      sections: sectionMap,
      text,
      metrics: new BookMetrics(text, sections, manifest.language ?? undefined),
      hints,
      loaders: options.loaders,
      frame,
      doc,
      win,
      root,
      content,
      sectionEls,
      sectionBlocks,
      blockEls,
      ordered,
      registry,
      decorations: undefined as unknown as Decorations,
      layout,
      preferences,
      pace: new Pace(preferences.readingPaceWpm),
      context: {},
      position: null,
      anchor: { blockId: ordered[0]!.getAttribute(BLOCK_ATTR)!, offset: 0 },
      reportedAt: now(),
      backStack: [],
      forwardStack: [],
      fonts: new Set(),
      search: null,
      scrolled: 0,
      lastTop: 0,
      quietUntil: 0,
      faces: new WeakSet(),
      selectionKey: null,
      focus: undefined,
      cleanup: [],
      strings,
      assistiveUntil: 0,
      visited: null,
      readAlong: {
        active: false,
        entries: null,
        clock: null,
        spoken: null,
        mode: { granularity: "word+sentence", follow: true },
        paused: false,
        timer: null,
        painted: "",
      },
    };
    state.decorations = new Decorations(
      {
        doc,
        win,
        root,
        overlay,
        margin,
        text,
        blockEl: (id) => blockEls.get(id),
        blocksInOrder: () => ordered,
        activated: (id, group) => {
          state.focus = state.decorations.anchorOf(group, id) ?? state.focus;
          this.events.emit("decorationActivated", { id, group });
        },
        columnLeft: (x) => layout.columnLeft(x),
      },
      choosePainter(win, this.options.painter),
    );
    if (generation !== this.generation) throw new EngineError("invalid-request", "A later open replaced this open.");
    this.state = state;

    const start = options.locator ?? state.anchor;
    const bad = text.check(start);
    if (bad) throw new EngineError(bad, `The initial locator does not resolve (${bad}).`);
    state.anchor = start;
    await this.loadFonts(state);
    if (generation !== this.generation) throw new EngineError("invalid-request", "A later open replaced this open.");
    this.applyLook(state);
    this.wire(state);
    this.loadFigures(state);
    if (options.readerContext) await this.setReaderContext(options.readerContext);
    this.place(state, start);
    const ready: ReadyEvent = { locations: text.locationCount, capabilities: this.caps(state) };
    this.events.emit("ready", ready);
    this.report(state, options.restoring ? "restore" : "open");
    void state.metrics.prepareWords(() => this.state === state);
    return ready;
  }

  async close(): Promise<void> {
    this.generation++;
    this.teardown();
  }

  private teardown(): void {
    const s = this.state;
    if (!s) return;
    this.state = null;
    if (s.search) s.search.cancelled = true;
    if (s.readAlong.timer) clearTimeout(s.readAlong.timer);
    for (const f of s.cleanup) f();
    s.decorations.clearAll();
    s.frame.remove();
  }

  private async loadSection(
    loaders: HostLoaders,
    manifest: EngineManifest,
    section: ManifestSection,
  ): Promise<SectionPayload> {
    let payload: unknown;
    try {
      payload = await loaders.loadSection(section.id);
      if (typeof payload === "string") {
        this.checkUrl(payload);
        payload = await (await fetch(payload)).json();
      }
    } catch {
      throw new EngineError("section-load-failed", `Section ${section.id} could not be loaded.`);
    }
    const p = payload as Partial<SectionPayload> | null;
    if (!p || !Array.isArray(p.blocks) || p.section?.id !== section.id) {
      throw new EngineError("section-load-failed", `Section ${section.id} did not load as that section.`);
    }
    // ENG-5: every loaded section must belong to the opened content version.
    if (p.contentVersion !== manifest.contentVersion) {
      throw new EngineError(
        "content-version-mismatch",
        `Section ${section.id} is from content version ${String(p.contentVersion)}, not ${manifest.contentVersion}.`,
      );
    }
    // Copies, so the host's own objects are never sorted or filled in.
    const blocks = p.blocks.map((b) => {
      if (!b || typeof b.id !== "string" || typeof b.text !== "string" || b.sectionId !== section.id) {
        throw new EngineError("section-load-failed", `Section ${section.id} holds a block from elsewhere.`);
      }
      if (!Number.isFinite(b.seq)) throw new EngineError("section-load-failed", `Block ${b.id} has no seq.`);
      return {
        ...b,
        marks: Array.isArray(b.marks) ? b.marks : [],
        attrs: b.attrs && typeof b.attrs === "object" ? b.attrs : {},
      };
    });
    blocks.sort((a, b) => a.seq - b.seq);
    return { ...p, blocks } as SectionPayload;
  }

  private checkUrl(url: string): void {
    const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(url)?.[1]?.toLowerCase();
    if (!scheme || NETWORK_SCHEMES.test(url) || !this.options.allowedSchemes.includes(scheme)) {
      throw new EngineError("section-load-failed", "Host loaders must return data or a host-controlled URL.");
    }
  }

  private loadFigures(s: OpenState): void {
    for (const f of s.registry.figures) {
      const showAlt = (): void => {
        const alt = s.doc.createElement("span");
        alt.className = "lore-figure-alt";
        alt.textContent = f.alt || s.strings.imageUnavailable;
        f.holder.replaceChildren(alt);
      };
      s.loaders
        .loadAsset(f.assetId)
        .then((url) => {
          if (this.state !== s) return;
          this.checkUrl(url);
          const img = s.doc.createElement("img");
          img.alt = f.alt;
          img.addEventListener("error", showAlt, { once: true });
          img.src = url;
          f.holder.replaceChildren(img);
        })
        .catch(() => {
          if (this.state === s) showAlt();
        });
    }
  }

  // ---- events from the content ----

  // ---- events from the content ----

  private wire(s: OpenState): void {
    const listen = <K extends keyof DocumentEventMap>(
      target: Document | Window,
      type: K,
      fn: (e: DocumentEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ): void => {
      target.addEventListener(type, fn as EventListener, opts);
      s.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    listen(s.doc, "click", (e) => this.onClick(s, e));
    listen(s.doc, "keydown", (e) => this.onKey(s, e));
    let timer: ReturnType<typeof setTimeout> | undefined;
    listen(s.doc, "selectionchange", () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.onSelection(s), 120);
    });
    s.cleanup.push(() => clearTimeout(timer));

    // Scroll mode: one report when scrolling settles (ENG-48), reading or jump by distance (§6.3).
    let settle: ReturnType<typeof setTimeout> | undefined;
    let windowFrame = 0;
    listen(s.doc, "focusin", (e) => this.followFocus(s, e.target as Element | null));
    // In paged mode the body is a scroll container too, and element scrolls do not bubble: listen in capture.
    listen(
      s.doc,
      "scroll",
      (e) => {
        if (s.layout.mode === "paged" && e.target !== s.doc) this.guardPagedScroll(s);
      },
      { capture: true },
    );
    listen(s.doc, "scroll", () => {
      if (s.layout.mode !== "scroll") {
        this.guardPagedScroll(s);
        return;
      }
      const top = s.doc.scrollingElement?.scrollTop ?? 0;
      if (now() >= s.quietUntil) s.scrolled += Math.abs(top - s.lastTop);
      s.lastTop = top;
      s.win.cancelAnimationFrame(windowFrame);
      windowFrame = s.win.requestAnimationFrame(() => {
        if (this.state !== s) return;
        if (s.layout.keepWindow()) {
          s.lastTop = s.doc.scrollingElement?.scrollTop ?? 0;
          this.refresh(s);
        }
      });
      clearTimeout(settle);
      settle = setTimeout(() => this.settleScroll(s), this.options.settleMs);
    });
    s.cleanup.push(() => {
      clearTimeout(settle);
      s.win.cancelAnimationFrame(windowFrame);
    });

    // Paged mode: swipes and wheel gestures turn one page.
    let touch: { x: number; y: number; t: number } | null = null;
    listen(
      s.doc,
      "touchstart",
      (e) => {
        const t = e.touches[0];
        touch = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, t: now() } : null;
      },
      { passive: true },
    );
    listen(s.doc, "touchend", (e) => {
      const t = e.changedTouches[0];
      const start = touch;
      touch = null;
      if (!start || !t || s.layout.mode !== "paged") return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      const sel = s.doc.getSelection();
      if (Math.abs(dx) < 40 || Math.abs(dy) > Math.abs(dx) || (sel && !sel.isCollapsed)) return;
      e.preventDefault();
      void (dx < 0 ? this.next() : this.previous()).catch(() => {});
    });
    let wheelLock = 0;
    listen(
      s.doc,
      "wheel",
      (e) => {
        if (s.layout.mode !== "paged" || e.ctrlKey) return;
        e.preventDefault();
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(d) < 4 || now() < wheelLock) return;
        wheelLock = now() + 350;
        void (d > 0 ? this.next() : this.previous()).catch(() => {});
      },
      { passive: false },
    );

    // Anything that changes layout re-paginates and keeps the anchor (ENG-23): viewport and font loads.
    let frame = 0;
    const reflowSoon = (): void => {
      s.win.cancelAnimationFrame(frame);
      frame = s.win.requestAnimationFrame(() => {
        if (this.state === s) this.reflow(s);
      });
    };
    listen(s.win, "resize", () => {
      if (s.layout.resized) reflowSoon();
    });
    // Faces the engine loads itself are ready before it lays out, so their loadingdone events (which WebKit
    // fires late) change nothing; any other font load re-paginates.
    const fontsDone = (e: Event): void => {
      const faces = (e as Event & { fontfaces?: readonly FontFace[] }).fontfaces ?? [];
      if (faces.length && faces.every((f) => s.faces.has(f))) return;
      reflowSoon();
    };
    const fonts = (s.doc as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts) {
      fonts.addEventListener("loadingdone", fontsDone);
      s.cleanup.push(() => fonts.removeEventListener("loadingdone", fontsDone));
    }
    s.cleanup.push(() => s.win.cancelAnimationFrame(frame));
  }

  /** Keys the engine uses itself turn pages; every other key goes to the host for its shortcuts (WEB-25). */
  private onKey(s: OpenState, e: KeyboardEvent): void {
    if (e.key === "Escape" && s.popover) {
      this.dismiss(s);
      return;
    }
    const target = e.target as Element | null;
    if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const paged = s.layout.mode === "paged";
    let move: (() => Promise<PositionReport | null>) | null = null;
    if (plain && (e.key === "ArrowRight" || (paged && (e.key === "PageDown" || (e.key === " " && !e.shiftKey))))) {
      move = () => this.next();
    } else if (plain && (e.key === "ArrowLeft" || (paged && (e.key === "PageUp" || (e.key === " " && e.shiftKey))))) {
      move = () => this.previous();
    }
    // Home and End go to the start and end of the section (ENG-41).
    if (plain && (e.key === "Home" || e.key === "End")) move = () => this.sectionEdge(s, e.key === "End");
    if (move) {
      e.preventDefault();
      void move().catch(() => {});
      return;
    }
    this.events.emit("key", { key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey });
  }

  /**
   * Paged mode never scrolls: pages move by translation. When the browser scrolls anyway, to bring focus or
   * a screen reader's cursor into view on another page, the engine takes the scroll back and turns to that
   * page instead, as an assistive movement (ENG-40).
   */
  private guardPagedScroll(s: OpenState): void {
    if (this.state !== s || !this.scrolledPaged(s)) return;
    const W = s.doc.documentElement.clientWidth || 1;
    // The scroller that moved furthest (several can report the same scroll; right-to-left scrolls are negative).
    const dx = this.scrollers(s).reduce((d, e) => (Math.abs(e.scrollLeft) > Math.abs(d) ? e.scrollLeft : d), 0);
    const active = s.doc.activeElement;
    this.unscroll(s);
    // Focus moved: follow it exactly. Otherwise turn by the pages the browser scrolled, so a nudge of a few
    // pixels (bringing a box fully into view) turns nothing.
    if (active && active !== s.doc.body && s.root.contains(active)) {
      this.followFocus(s, active);
      return;
    }
    const pages = Math.round(dx / W);
    if (!pages || !s.layout.turnBy(pages)) return;
    this.movedByHand(s);
    s.quietUntil = now() + 120;
    this.refresh(s);
    this.emitLayout(s);
    this.report(s, "assistive");
  }

  /** The paged layout's scroll containers: the document, the body and the layout's own boxes. */
  private scrollers(s: OpenState): Element[] {
    return [s.doc.scrollingElement, s.doc.body, s.root, s.content].filter((e): e is Element => !!e);
  }

  private scrolledPaged(s: OpenState): boolean {
    return this.scrollers(s).some((e) => e.scrollLeft || e.scrollTop);
  }

  private unscroll(s: OpenState): void {
    for (const e of this.scrollers(s)) {
      if (e.scrollLeft) e.scrollLeft = 0;
      if (e.scrollTop) e.scrollTop = 0;
    }
  }

  /** Turns to the page holding an element that keyboard or assistive focus moved into (ENG-40). */
  private followFocus(s: OpenState, el: Element | null): void {
    if (this.state !== s || !el || s.popover?.el.contains(el)) return;
    let loc: Locator | null = null;
    const marker = el.closest<HTMLElement>("[data-decoration]");
    if (marker && s.root.contains(marker)) {
      const group = marker.parentElement?.dataset["group"] as DecorationGroup | undefined;
      loc = group ? s.decorations.anchorOf(group, marker.dataset["decoration"] ?? "") : null;
    } else if (s.content.contains(el)) {
      loc = toLocator(s.content, el, 0, "start");
    }
    if (!loc) return;
    if (s.layout.mode === "scroll") {
      // The browser scrolls focus into view itself; the settled scroll is reported as assistive.
      s.assistiveUntil = now() + this.options.settleMs + 400;
      return;
    }
    // The browser may already have scrolled the page to the focus; measure from the unscrolled page.
    this.unscroll(s);
    const visible = s.layout.visible();
    if (!visible || (s.text.compare(loc, visible.start) >= 0 && s.text.compare(loc, visible.end) < 0)) return;
    this.movedByHand(s);
    s.quietUntil = now() + 120;
    s.layout.show(loc);
    this.refresh(s);
    this.emitLayout(s);
    this.report(s, "assistive");
  }

  private settleScroll(s: OpenState): void {
    if (this.state !== s || s.layout.mode !== "scroll") return;
    const distance = s.scrolled;
    s.scrolled = 0;
    if (!distance) return;
    this.movedByHand(s);
    if (now() < s.assistiveUntil) {
      s.assistiveUntil = 0;
      this.report(s, "assistive");
      return;
    }
    const viewport = s.doc.documentElement.clientHeight || s.win.innerHeight;
    const reading = distance <= viewport * READING_SCROLL_VIEWPORTS;
    // A fling or a scrollbar drag is a jump with no source; the jump stack remembers where it started.
    if (!reading) this.pushBack(s);
    this.report(s, reading ? "read" : "jump");
  }

  /** Everything that depends on layout: verse continuations (ENG-8), then the overlay and margin. */
  private refresh(s: OpenState): void {
    // Measure every continued line first, then write, so a long play costs one reflow, not one per line.
    const steps: [HTMLElement, number][] = [];
    for (const el of s.content.querySelectorAll<HTMLElement>(".lore-line-continued")) {
      const prev = this.previousLine(s, el);
      let step = 0;
      if (prev) {
        const m = mapped(prev);
        const last = m.nodes.at(-1);
        if (last && typeof Range.prototype.getClientRects === "function") {
          const r = s.doc.createRange();
          r.setStart(last, 0);
          r.setEnd(last, last.data.length);
          const rects = r.getClientRects();
          const right = rects[rects.length - 1]?.right;
          const box = el.getBoundingClientRect();
          if (right !== undefined && right - box.left < box.width * 0.8) step = Math.max(0, right - box.left);
        }
      }
      steps.push([el, step]);
    }
    for (const [el, step] of steps) {
      const current = parseFloat(el.style.getPropertyValue("--lore-step")) || 0;
      if (Math.abs(current - step) > 0.5) el.style.setProperty("--lore-step", `${step}px`);
    }
    s.decorations.relayout();
  }

  private emitLayout(s: OpenState): void {
    const pages = s.layout.pageInfo?.count;
    this.events.emit("layout", {
      painter: s.decorations.painter,
      mode: s.layout.mode,
      spread: s.layout.spread,
      ...(pages !== undefined ? { pages } : {}),
    });
  }

  /** Lays out for the current preferences and viewport and shows a point. */
  private place(s: OpenState, loc: Locator): void {
    s.layout.configure(s.preferences, FONT_SIZE_PX[s.preferences.fontSize - 1]!);
    this.showAt(s, loc);
    this.emitLayout(s);
  }

  private showAt(s: OpenState, loc: Locator): void {
    s.quietUntil = now() + 120;
    s.layout.show(loc);
    // Scroll mode attaches neighbours on its own; settle it before measuring.
    s.layout.keepWindow();
    s.lastTop = s.doc.scrollingElement?.scrollTop ?? 0;
    s.scrolled = 0;
    this.refresh(s);
  }

  /** Re-paginates and restores the anchor (ENG-23, ENG-I6), then reports `reflow`. */
  private reflow(s: OpenState): void {
    if (!s.position) return;
    this.place(s, s.anchor);
    // The anchor's page no longer shows the text the reader is acting on (the spread became one page):
    // show that text's page instead. The anchor stays, so widening again restores the original view.
    const f = s.focus;
    const v = f && !s.text.check(f) ? s.layout.visible() : null;
    if (f && v && (s.text.compare(f, v.start) < 0 || s.text.compare(f, v.end) >= 0)) this.showAt(s, f);
    this.report(s, "reflow");
  }

  /** The frame's look: preference variables, theme, images, warmth (ENG-25, ENG-26). */
  private applyLook(s: OpenState): void {
    const p = s.preferences;
    const html = s.doc.documentElement;
    html.dataset["loreTheme"] = p.theme;
    html.classList.toggle("lore-images-hidden", p.images === "hide");
    const family = FONT_FAMILIES[p.fontFamily];
    const loaded = family.faces.every((f) => s.fonts.has(fontKey(family, f)));
    const vars = preferenceVars(p, loaded ? fontStack(p.fontFamily) : family.fallback);
    for (const [k, v] of Object.entries(vars)) s.root.style.setProperty(k, v);
    html.style.setProperty("--lore-warmth", vars["--lore-warmth"]!);
  }

  /** Loads the chosen family's faces into the frame on first use (D-ENG-4). Failures fall back quietly. */
  private async loadFonts(s: OpenState): Promise<void> {
    const family = FONT_FAMILIES[s.preferences.fontFamily];
    const load = s.loaders.loadFont;
    const FF = (s.win as unknown as { FontFace?: typeof FontFace }).FontFace;
    const set = (s.doc as Document & { fonts?: FontFaceSet }).fonts;
    if (!load || !FF || !set || !family.faces.length) return;
    const missing = family.faces.filter((f) => !s.fonts.has(fontKey(family, f)));
    if (!missing.length) return;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 5000));
    const all = Promise.all(
      missing.map(async (face) => {
        const key = fontKey(family, face);
        try {
          const data = await load.call(s.loaders, key);
          let source: ArrayBuffer | string;
          if (typeof data === "string") {
            this.checkUrl(data);
            source = `url(${JSON.stringify(data)})`;
          } else source = data;
          const descriptors: FontFaceDescriptors = { style: face.style, weight: face.weight };
          if (face.unicodeRange) descriptors.unicodeRange = face.unicodeRange;
          const ff = new FF(family.family, source, descriptors);
          await ff.load();
          if (this.state !== s) return;
          s.faces.add(ff);
          set.add(ff);
          s.fonts.add(key);
        } catch {
          // A face that will not load leaves the fallback stack in place.
        }
      }),
    );
    await Promise.race([all.then(() => undefined), timeout]);
  }

  private previousLine(s: OpenState, el: Element): Element | undefined {
    const i = s.ordered.indexOf(el);
    for (let j = i - 1; j >= 0; j--) {
      const p = s.ordered[j]!;
      if (p.classList.contains("lore-line")) return p;
    }
    return undefined;
  }

  private onClick(s: OpenState, e: MouseEvent): void {
    const target = e.target && (e.target as Node).nodeType === 1 ? (e.target as Element) : null;
    if (!target) return;
    if (s.popover && !s.popover.el.contains(target)) this.dismiss(s);
    const anchor = target.closest("a");
    const link = anchor ? s.registry.links.get(anchor) : undefined;
    if (anchor) e.preventDefault();
    if (link) {
      if (link.kind === "external") this.events.emit("linkActivated", { url: link.value });
      else if (link.kind === "noteref") this.openNote(s, anchor as HTMLElement, link.value, link.blockId);
      else this.jumpTo(s, { blockId: link.value, offset: 0 }, "link").catch(() => {});
      return;
    }
    const figure = target.closest<HTMLElement>(".lore-figure-image");
    if (figure) {
      const blockId = figure.closest(`[${BLOCK_ATTR}]`)?.getAttribute(BLOCK_ATTR) ?? "";
      this.events.emit("figureActivated", { blockId, assetId: figure.dataset["asset"] ?? "" });
      this.zoom(s, figure);
      return;
    }
    if (target.closest("button, .lore-popover, .lore-zoom")) return;
    const sel = s.doc.getSelection();
    if (sel && !sel.isCollapsed) return;
    const width = s.win.innerWidth || 1;
    const zone = e.clientX < width / 3 ? "left" : e.clientX > (width * 2) / 3 ? "right" : "center";
    const hit = this.locateIn(s, e.clientX, e.clientY);
    // During read-along a tap on text names the word, so the host can play from it (ENG-36).
    if (s.readAlong.active && hit?.locator) {
      this.events.emit("readAlongWord", { locator: this.wordStart(s, hit.locator) });
      return;
    }
    this.events.emit("tap", {
      zone,
      x: e.clientX,
      y: e.clientY,
      ...(hit?.locator ? { locator: hit.locator } : {}),
    });
    const top = hit?.decorations[0];
    if (top) {
      if (hit?.locator) s.focus = hit.locator;
      this.events.emit("decorationActivated", top);
    }
  }

  private onSelection(s: OpenState): void {
    if (this.state !== s) return;
    const sel = s.doc.getSelection();
    const range = sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    const r = range && s.content.contains(range.commonAncestorContainer) ? this.fromDom(s, range) : null;
    if (!r) {
      if (s.selectionKey !== null) {
        s.selectionKey = null;
        this.events.emit("selectionCleared", {});
      }
      return;
    }
    const key = JSON.stringify(r);
    if (key === s.selectionKey) return;
    s.selectionKey = key;
    s.focus = r.start;
    this.events.emit("selection", this.info(s, r));
  }

  /** A DOM range as a text range, or null when it covers no mapped text. */
  private fromDom(s: OpenState, range: Range): TextRange | null {
    const start = toLocator(s.content, range.startContainer, range.startOffset, "start");
    let end = toLocator(s.content, range.endContainer, range.endOffset, "end");
    if (!start || !end) return null;
    // A selection that ends at the very start of a later block (a triple click) ends at the previous
    // block's end instead, so its text does not end with the joining newline.
    const i = s.text.indexOf(end.blockId);
    if (end.offset === 0 && end.blockId !== start.blockId && i > 0) {
      const prev = s.text.blocks[i - 1]!;
      end = { blockId: prev.id, offset: prev.text.length };
    }
    const r = s.text.ordered({ start, end });
    if (s.text.textOf(r) === "") return null;
    return r;
  }

  // ---- footnotes and figures ----

  private openNote(s: OpenState, anchor: HTMLElement, noteId: string, refBlockId: string): void {
    this.events.emit("noteRef", { noteBlockId: noteId, refBlockId });
    const note = s.text.block(noteId);
    if (!note) return;
    if (s.preferences.footnotes === "jump") {
      this.jumpTo(s, { blockId: noteId, offset: 0 }, "footnote").catch(() => {});
      return;
    }
    this.dismiss(s);
    const pop = s.doc.createElement("div");
    pop.className = "lore-popover";
    pop.setAttribute(DISPLAY_ATTR, "");
    pop.setAttribute("role", "dialog");
    const noteLabel = note.attrs.note?.label;
    pop.setAttribute("aria-label", noteLabel ? s.strings.noteNumbered.replace("{label}", noteLabel) : s.strings.note);
    const section = s.sections.get(note.sectionId)!;
    const body = renderBlock(s.doc, note, section, s.hints, newRegistry());
    body.removeAttribute(BLOCK_ATTR);
    body.removeAttribute("role");
    for (const a of body.querySelectorAll("a")) a.replaceWith(...a.childNodes);
    const actions = s.doc.createElement("div");
    actions.className = "lore-popover-actions";
    const go = s.doc.createElement("button");
    go.type = "button";
    go.textContent = s.strings.goToNote;
    go.addEventListener("click", () => {
      this.dismiss(s, false);
      this.jumpTo(s, { blockId: noteId, offset: 0 }, "footnote").catch(() => {});
    });
    const done = s.doc.createElement("button");
    done.type = "button";
    done.textContent = s.strings.close;
    done.addEventListener("click", () => this.dismiss(s));
    actions.append(go, done);
    pop.append(body, actions);
    s.root.append(pop);
    this.placePopover(s, pop, anchor);
    s.popover = { el: pop, returnTo: anchor };
    done.focus();
  }

  /**
   * Puts a popover below its marker, or above it when there is no room, always inside the frame so nothing
   * is clipped at any text size (ENG-43); a note taller than the frame scrolls inside the popover.
   */
  private placePopover(s: OpenState, pop: HTMLElement, anchor: HTMLElement): void {
    const W = s.doc.documentElement.clientWidth || s.win.innerWidth;
    const H = s.doc.documentElement.clientHeight || s.win.innerHeight;
    const gap = 8;
    pop.style.maxHeight = `${Math.max(80, H - 2 * gap)}px`;
    const origin = s.root.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const box = pop.getBoundingClientRect();
    const left = Math.min(Math.max(gap, at.left - 40), Math.max(gap, W - box.width - gap));
    let top = at.bottom + 6;
    if (top + box.height > H - gap) top = at.top - 6 - box.height;
    if (top < gap) top = gap;
    pop.style.left = `${left - origin.left}px`;
    pop.style.top = `${top - origin.top}px`;
  }

  private zoom(s: OpenState, holder: HTMLElement): void {
    const img = holder.querySelector("img");
    if (!img) return;
    this.dismiss(s);
    const view = s.doc.createElement("div");
    view.className = "lore-zoom";
    view.setAttribute(DISPLAY_ATTR, "");
    view.setAttribute("role", "dialog");
    view.setAttribute("aria-label", img.alt || s.strings.figure);
    const big = s.doc.createElement("img");
    big.src = img.src;
    big.alt = img.alt;
    const close = s.doc.createElement("button");
    close.type = "button";
    close.textContent = s.strings.close;
    close.addEventListener("click", () => this.dismiss(s));
    view.append(big, close);
    // Outside the root: a paged root is translated, which would carry a fixed view off screen.
    s.doc.body.append(view);
    s.popover = { el: view, returnTo: holder };
    close.focus();
  }

  /** Closes a footnote popover or zoom view, returning focus to what opened it (ENG-11). */
  private dismiss(s: OpenState, restoreFocus = true): void {
    const p = s.popover;
    if (!p) return;
    s.popover = undefined;
    p.el.remove();
    if (restoreFocus) p.returnTo?.focus();
  }

  // ---- navigation and position ----

  // ---- navigation and position ----

  /** Builds and emits a position report for what is on screen now (§6.3). */
  private report(s: OpenState, movement: Movement, jumpSource?: JumpSource): PositionReport {
    const visible = s.layout.visible() ?? { start: s.anchor, end: s.anchor };
    const loc = visible.start;
    const block = s.text.block(loc.blockId)!;
    const section = s.sections.get(block.sectionId)!;
    const t = now();
    const previous = s.position;
    const wordsVisible = previous ? s.metrics.wordsIn(s.text.textOf(previous.visibleRange)) : 0;
    const dwellMs = previous ? Math.round(t - s.reportedAt) : 0;
    const forward = previous ? s.text.compare(loc, previous.locator) > 0 : false;
    const reading = movement === "read" || movement === "follow-audio" || movement === "assistive";
    if (reading && forward) s.pace.add(wordsVisible, dwellMs);
    const page = s.layout.pageInfo;
    const pageLabel = s.metrics.pageLabel(loc);
    const left = s.metrics.wordsLeft(loc, section.id);
    const wpm = s.pace.wpm;
    const frontier = s.context.frontier;
    const report: PositionReport = {
      locator: loc,
      visibleRange: visible,
      sectionId: section.id,
      sectionRole: section.role,
      counts: section.counts,
      location: { current: s.text.location(loc), total: s.text.locationCount },
      progress: s.metrics.progress(loc, section.id),
      ...(page ? { page } : {}),
      ...(pageLabel !== undefined ? { pageLabel } : {}),
      movement,
      ...(jumpSource ? { jumpSource } : {}),
      // Only a forward reading movement carries what the reader moved past (ENG-47, ENG-I5).
      ...(reading && forward && previous ? { readingSpan: { start: previous.locator, end: loc } } : {}),
      dwellMs,
      wordsVisible,
      ...(movement === "jump" && frontier && !s.text.check(frontier)
        ? { pastFrontier: s.text.compare(loc, frontier) > 0 }
        : {}),
      ...(left
        ? {
            timeLeft: {
              sectionMin: Math.ceil(left.section / wpm),
              bookMin: Math.ceil(left.book / wpm),
              learning: s.pace.learning,
              paceWpm: Math.round(wpm),
            },
          }
        : {}),
    };
    if (movement !== "reflow" && movement !== "jump" && movement !== "open" && movement !== "restore") {
      s.anchor = loc;
    }
    if (movement !== "reflow") s.focus = undefined;
    s.reportedAt = t;
    const sectionChanged = previous?.sectionId !== section.id;
    s.position = report;
    this.events.emit("position", report);
    if (sectionChanged) {
      this.events.emit("sectionAnnounced", {
        sectionId: section.id,
        ...(section.title ? { title: section.title } : {}),
      });
    }
    return report;
  }

  private pushBack(s: OpenState): void {
    const from = s.position?.locator;
    if (!from) return;
    s.backStack.push(from);
    if (s.backStack.length > MAX_STACK) s.backStack.shift();
    s.forwardStack = [];
  }

  /** A jump: remembered on the back stack unless it walks the stack itself (ENG-22). */
  private jump(s: OpenState, loc: Locator, source: JumpSource, remember = true): PositionReport {
    this.movedByHand(s);
    if (remember) this.pushBack(s);
    s.anchor = loc;
    this.showAt(s, loc);
    this.emitLayout(s);
    return this.report(s, "jump", source);
  }

  private async jumpTo(s: OpenState, loc: Locator, source: JumpSource): Promise<PositionReport> {
    const bad = s.text.check(loc);
    if (bad) {
      this.events.emit("error", { code: bad, message: "A link points to text that is not in this book." });
      throw new EngineError(bad, "The target does not resolve.");
    }
    return this.jump(s, loc, source);
  }

  async goTo(target: GoToTarget): Promise<PositionReport> {
    const s = this.need();
    let loc: Locator;
    if (target?.locator) {
      loc = target.locator;
    } else if (typeof target?.location === "number") {
      loc = s.text.locatorOfLocation(target.location);
    } else if (typeof target?.progress === "number") {
      loc = this.locatorOfProgress(s, target.progress);
    } else if (typeof target?.sectionId === "string") {
      if (!s.sections.has(target.sectionId)) throw new EngineError("unknown-section", "No such section.");
      const ordinal = s.sections.get(target.sectionId)!.ordinal;
      const next = s.ordered.find((el) => {
        const b = s.text.block(el.getAttribute(BLOCK_ATTR)!)!;
        return s.sections.get(b.sectionId)!.ordinal >= ordinal;
      });
      if (!next) throw new EngineError("unknown-section", "The section has no text.");
      loc = { blockId: next.getAttribute(BLOCK_ATTR)!, offset: 0 };
    } else {
      throw new EngineError("invalid-request", "goTo needs a locator, location, progress or section id.");
    }
    if (!loc || typeof loc.blockId !== "string") throw new EngineError("invalid-request", "A locator has a block id.");
    const bad = s.text.check(loc);
    if (bad) throw new EngineError(bad, `The locator does not resolve (${bad}).`);
    if (target.source !== undefined && !JUMP_SOURCES.includes(target.source)) {
      throw new EngineError("invalid-request", "Unknown jump source.");
    }
    return this.jump(s, loc, target.source ?? "goto");
  }

  /** The point at a fraction of the counting text (a scrubber position). */
  private locatorOfProgress(s: OpenState, fraction: number): Locator {
    if (!Number.isFinite(fraction)) throw new EngineError("invalid-request", "progress is a number from 0 to 1.");
    const want = Math.min(1, Math.max(0, fraction)) * s.metrics.countingTotal;
    let seen = 0;
    let last: Locator = s.anchor;
    for (const b of s.text.blocks) {
      if (!s.sections.get(b.sectionId)!.counts) continue;
      last = { blockId: b.id, offset: b.text.length };
      if (seen + b.text.length > want) return { blockId: b.id, offset: Math.floor(want - seen) };
      seen += b.text.length;
    }
    return last;
  }

  /** A short page-turn animation (ENG-25); none when the reader asks for reduced motion. */
  private animate(s: OpenState, dir: -1 | 0 | 1): void {
    const kind = s.preferences.pageTurnAnimation;
    if (kind === "none" || !dir || typeof s.content.animate !== "function") return;
    if (s.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const frames =
      kind === "fade"
        ? [{ opacity: 0.2 }, { opacity: 1 }]
        : [
            { opacity: 0.4, translate: `${dir * 24}px 0` },
            { opacity: 1, translate: "0 0" },
          ];
    s.content.animate(frames, { duration: 140, easing: "ease-out" });
  }

  private async turn(dir: 1 | -1): Promise<PositionReport | null> {
    const s = this.need();
    this.dismiss(s, false);
    s.quietUntil = now() + 120;
    const moved = dir > 0 ? s.layout.next() : s.layout.previous();
    if (!moved) return null;
    this.movedByHand(s);
    s.lastTop = s.doc.scrollingElement?.scrollTop ?? 0;
    s.scrolled = 0;
    this.refresh(s);
    this.animate(s, dir);
    if (s.layout.mode === "paged") this.emitLayout(s);
    return this.report(s, "read");
  }

  async next(): Promise<PositionReport | null> {
    return this.turn(1);
  }

  /** The start or the end of the section on screen, as a jump (ENG-41). */
  private async sectionEdge(s: OpenState, end: boolean): Promise<PositionReport | null> {
    const here = s.position?.sectionId;
    const blocks = here ? s.sectionBlocks.get(here) : undefined;
    const el = end ? blocks?.at(-1) : blocks?.[0];
    if (!el) return null;
    const blockId = el.getAttribute(BLOCK_ATTR)!;
    const len = s.text.block(blockId)?.text.length ?? 0;
    const loc = { blockId, offset: end ? Math.max(0, len - 1) : 0 };
    const visible = s.layout.visible();
    if (visible && s.text.compare(loc, visible.start) >= 0 && s.text.compare(loc, visible.end) < 0) return null;
    return this.jump(s, loc, "goto");
  }

  async previous(): Promise<PositionReport | null> {
    return this.turn(-1);
  }

  async back(): Promise<PositionReport | null> {
    const s = this.need();
    const to = s.backStack.pop();
    if (!to) return null;
    if (s.position) s.forwardStack.push(s.position.locator);
    return this.jump(s, to, "back", false);
  }

  async forward(): Promise<PositionReport | null> {
    const s = this.need();
    const to = s.forwardStack.pop();
    if (!to) return null;
    if (s.position) s.backStack.push(s.position.locator);
    return this.jump(s, to, "back", false);
  }

  async getPosition(): Promise<PositionReport | null> {
    return this.state?.position ?? null;
  }

  async progressModel(): Promise<ProgressModel> {
    const s = this.need();
    const f = s.context.frontier;
    return s.metrics.model(f && !s.text.check(f) ? f : undefined, (sec) => sec.title ?? null);
  }

  // ---- search ----

  async search(query: string, options: SearchOptions = {}): Promise<{ searchId: number }> {
    const s = this.need();
    if (typeof query !== "string" || query.length > 200) {
      throw new EngineError("invalid-request", "A search query is a string of at most 200 characters.");
    }
    if (!options || typeof options !== "object") throw new EngineError("invalid-request", "Options are an object.");
    if (s.search) s.search.cancelled = true;
    const run = { id: (s.search?.id ?? 0) + 1, cancelled: false };
    s.search = run;
    const context = { ...s.context };
    void (async () => {
      let shown = 0;
      let truncated = false;
      const bounded = !options.includeLater && context.policy !== "open";
      for await (const m of runSearch(s.text, query, options, context)) {
        if (run.cancelled || this.state !== s) break;
        if (shown >= MAX_HITS) {
          truncated = true;
          break;
        }
        shown++;
        const range = hitRange(m.block.id, m.start, m.end);
        this.events.emit("searchHit", {
          searchId: run.id,
          range,
          sectionId: m.block.sectionId,
          location: s.text.location(range.start),
          snippet: snippet(m.block, m.start, m.end, m.limitInBlock),
          later: m.later,
        });
      }
      if (this.state !== s) return;
      this.events.emit("searchDone", {
        searchId: run.id,
        shown,
        laterHidden: bounded,
        truncated,
        cancelled: run.cancelled,
      });
    })();
    return { searchId: run.id };
  }

  async cancelSearch(): Promise<void> {
    const s = this.need();
    if (s.search) s.search.cancelled = true;
  }

  private locateIn(s: OpenState, x: number, y: number): LocateResult | null {
    const el = s.doc.elementFromPoint?.(x, y);
    const block = el?.closest(`[${BLOCK_ATTR}]`);
    const marker = el?.closest<HTMLElement>("[data-decoration]");
    const markerHit = marker
      ? [{ id: marker.dataset["decoration"]!, group: marker.parentElement!.dataset["group"] as DecorationGroup }]
      : [];
    if (!block || !s.content.contains(block))
      return markerHit.length ? { locator: null, decorations: markerHit } : null;
    const d = s.doc as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let locator: Locator | null = null;
    const pos = d.caretPositionFromPoint?.(x, y);
    if (pos) locator = toLocator(s.content, pos.offsetNode, pos.offset, "start");
    else {
      const r = d.caretRangeFromPoint?.(x, y);
      if (r) locator = toLocator(s.content, r.startContainer, r.startOffset, "start");
    }
    if (locator?.blockId !== block.getAttribute(BLOCK_ATTR)) {
      locator = { blockId: block.getAttribute(BLOCK_ATTR)!, offset: 0 };
    }
    return { locator, decorations: [...markerHit, ...s.decorations.hitTest(x, y)] };
  }

  async locate(x: number, y: number): Promise<LocateResult | null> {
    const s = this.need();
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new EngineError("invalid-request", "x and y are numbers.");
    return this.locateIn(s, x, y);
  }

  private checkRange(s: OpenState, r: TextRange): TextRange {
    if (!r?.start || !r.end) throw new EngineError("invalid-request", "A range has a start and an end.");
    for (const l of [r.start, r.end]) {
      const bad = s.text.check(l);
      if (bad) throw new EngineError(bad, `A range end does not resolve (${bad}).`);
      if (!s.blockEls.has(l.blockId)) throw new EngineError("unknown-block", "That text is not laid out.");
    }
    return s.text.ordered(r);
  }

  private info(s: OpenState, r: TextRange): RangeInfo {
    return { range: r, text: s.text.textOf(r), quote: s.text.quote(r), rects: s.decorations.rangeRects(r) };
  }

  async rangeInfo(range: TextRange): Promise<RangeInfo> {
    const s = this.need();
    return this.info(s, this.checkRange(s, range));
  }

  async setSelection(range: TextRange): Promise<void> {
    const s = this.need();
    const r = this.checkRange(s, range);
    const dom = toDomRange(s.doc, s.blockEls.get(r.start.blockId)!, s.blockEls.get(r.end.blockId)!, r);
    s.selectionKey = JSON.stringify(r);
    const sel = s.doc.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(dom);
  }

  async clearSelection(): Promise<void> {
    const s = this.need();
    s.selectionKey = null;
    s.doc.getSelection()?.removeAllRanges();
  }

  // ---- decorations ----

  async decorate(group: DecorationGroup, items: DecorationItem[]): Promise<DecorateResult> {
    const s = this.need();
    hostGroup(group);
    if (!Array.isArray(items)) throw new EngineError("invalid-request", "decorate needs a list of items.");
    return s.decorations.set(group, items);
  }

  async clearDecorations(group: DecorationGroup): Promise<void> {
    const s = this.need();
    hostGroup(group);
    s.decorations.clear(group);
  }

  // ---- preferences, context, capabilities ----

  async setPreferences(preferences: EnginePreferences): Promise<ResolvedPreferences> {
    const s = this.need();
    checkPreferences(preferences);
    const before = s.preferences;
    s.preferences = mergePreferences(before, preferences);
    if (preferences.readingPaceWpm !== undefined && preferences.readingPaceWpm !== before.readingPaceWpm) {
      s.pace = new Pace(s.preferences.readingPaceWpm);
    }
    await this.loadFonts(s);
    if (this.state !== s) return { ...s.preferences };
    this.applyLook(s);
    // Only a change that moves text re-paginates; a theme or footnote change keeps the page as it is.
    const LOOK_ONLY = new Set(["theme", "warmth", "footnotes", "pageTurnAnimation", "readingPaceWpm"]);
    const moves = Object.keys(preferences).some(
      (k) =>
        !LOOK_ONLY.has(k) && (preferences as Record<string, unknown>)[k] !== (before as Record<string, unknown>)[k],
    );
    if (moves) this.reflow(s);
    else this.refresh(s);
    return { ...s.preferences };
  }

  async setReaderContext(context: ReaderContext): Promise<void> {
    const s = this.need();
    if (!context || typeof context !== "object")
      throw new EngineError("invalid-request", "A reader context is an object.");
    if (context.policy !== undefined && !["open", "progressive", "per-unit"].includes(context.policy)) {
      throw new EngineError("invalid-request", "Unknown reading policy.");
    }
    for (const l of [context.frontier, context.boundary]) {
      if (l !== undefined && (!l || typeof l.blockId !== "string")) {
        throw new EngineError("invalid-request", "A reader context point is a locator.");
      }
      if (l && s.text.check(l)) throw new EngineError(s.text.check(l)!, "A reader context point does not resolve.");
    }
    s.context = { ...context };
    // The boundary marker is engine-drawn from the context; search reads the context when it starts.
    if (context.boundary && context.policy !== "open") {
      s.decorations.set("boundary", [
        { id: "boundary", point: context.boundary, style: "marker", ariaLabel: s.strings.boundary },
      ]);
    } else s.decorations.clear("boundary");
  }

  private caps(s: OpenState | null): Capabilities {
    const hasLoader = !!s?.loaders.loadFont;
    return {
      apiVersion: ENGINE_API_VERSION,
      engineVersion: ENGINE_VERSION,
      painter: s?.decorations.painter ?? "overlay",
      spread: s?.layout.spread ?? false,
      fonts: FONT_IDS.filter((id: FontId) => hasLoader || !FONT_FAMILIES[id].faces.length),
    };
  }

  async nextDecoration(options: NextDecorationOptions = {}): Promise<DecorationVisit | null> {
    const s = this.need();
    if (!options || typeof options !== "object") throw new EngineError("invalid-request", "Options are an object.");
    const dir = options.direction ?? 1;
    if (dir !== 1 && dir !== -1) throw new EngineError("invalid-request", "direction is 1 or -1.");
    const groups = options.groups;
    if (groups !== undefined && (!Array.isArray(groups) || !groups.every(isGroup))) {
      throw new EngineError("invalid-request", "groups lists decoration groups.");
    }
    const wanted = (g: DecorationGroup): boolean =>
      groups ? groups.includes(g) : !g.startsWith("read-along") && g !== "search";
    const items = s.decorations.list().filter((d) => wanted(d.group));
    // Ordered by place, then group and id, so decorations at one place are visited one by one.
    const key = (at: Locator, rest: string): [Locator, string] => [at, rest];
    const cmp = (a: [Locator, string], b: [Locator, string]): number =>
      s.text.compare(a[0], b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    items.sort((a, b) => cmp(key(a.at, `${a.group}\u0000${a.id}`), key(b.at, `${b.group}\u0000${b.id}`)));
    const visible = s.layout.visible() ?? s.position?.visibleRange ?? { start: s.anchor, end: s.anchor };
    const onPage = (at: Locator): boolean =>
      s.text.compare(at, visible.start) >= 0 && s.text.compare(at, visible.end) < 0;
    // From the decoration visited last while the reader has not moved since, else from the start of the page.
    const fromVisit = s.visited !== null && s.visited.report === s.position;
    const from: [Locator, string] = fromVisit ? key(s.visited!.at, s.visited!.key) : key(visible.start, "");
    const pick =
      dir > 0
        ? items.find((d) => {
            const c = cmp(key(d.at, `${d.group}\u0000${d.id}`), from);
            return fromVisit ? c > 0 : c >= 0;
          })
        : [...items].reverse().find((d) => cmp(key(d.at, `${d.group}\u0000${d.id}`), from) < 0);
    if (!pick) return null;
    const position = onPage(pick.at) && s.position ? s.position : this.jump(s, pick.at, "annotation");
    s.visited = { key: `${pick.group}\u0000${pick.id}`, at: pick.at, report: s.position };
    // A margin marker takes focus, so its button is the next thing a keyboard reaches.
    s.decorations.focus(pick.group, pick.id);
    const text = pick.range ? s.text.textOf(pick.range).slice(0, 200) : "";
    return {
      id: pick.id,
      group: pick.group,
      label: pick.label,
      ...(pick.range ? { range: pick.range } : {}),
      ...(pick.point ? { point: pick.point } : {}),
      text,
      position,
    };
  }

  // ---- read-along (ENG-33 to ENG-36) ----

  async readAlongLoad(sectionId: string, entries: TimingEntry[]): Promise<void> {
    const s = this.need();
    if (!s.sections.has(sectionId)) throw new EngineError("unknown-section", `No section "${sectionId}".`);
    if (!Array.isArray(entries)) throw new EngineError("invalid-request", "readAlongLoad needs timing entries.");
    for (const e of entries) {
      if (!s.text.block(e.blockId)) throw new EngineError("unknown-block", `No block "${e.blockId}".`);
    }
    const ra = s.readAlong;
    ra.entries = [...entries].sort((a, b) => a.startMs - b.startMs);
    ra.spoken = null;
    ra.active = true;
    this.paintReadAlong(s);
  }

  async readAlongClock(clock: ReadAlongClock): Promise<void> {
    const s = this.need();
    if (!Number.isFinite(clock?.positionMs) || !(clock.rate > 0)) {
      throw new EngineError("invalid-request", "A clock needs a position and a positive rate.");
    }
    s.readAlong.clock = { positionMs: clock.positionMs, rate: clock.rate, playing: !!clock.playing, at: now() };
    this.paintReadAlong(s);
  }

  async readAlongMode(mode: Partial<ReadAlongMode>): Promise<ReadAlongMode> {
    const s = this.need();
    const ra = s.readAlong;
    const g = mode.granularity;
    if (g !== undefined && !["word+sentence", "sentence", "word", "off"].includes(g)) {
      throw new EngineError("invalid-request", `Unknown granularity "${String(g)}".`);
    }
    if (g !== undefined) ra.mode.granularity = g;
    if (mode.follow !== undefined) {
      ra.mode.follow = !!mode.follow;
      // Turning follow on is the host's "back to audio": following resumes at once.
      if (mode.follow && ra.paused) {
        ra.paused = false;
        this.events.emit("followChanged", { following: true });
      }
    }
    ra.painted = "";
    this.paintReadAlong(s);
    return { ...ra.mode };
  }

  async readAlongSpeak(spoken: ReadAlongSpoken): Promise<void> {
    const s = this.need();
    // Text outside the laid-out window is allowed: following brings it on screen.
    const check = (r: TextRange | null | undefined): void => {
      if (!r) return;
      if (!r.start || !r.end) throw new EngineError("invalid-request", "A range has a start and an end.");
      for (const l of [r.start, r.end]) {
        const bad = s.text.check(l);
        if (bad) throw new EngineError(bad, `A range end does not resolve (${bad}).`);
      }
    };
    check(spoken?.word);
    check(spoken?.sentence);
    const ra = s.readAlong;
    ra.entries = null;
    ra.clock = null;
    ra.spoken = { word: spoken?.word ?? null, sentence: spoken?.sentence ?? null };
    ra.active = true;
    this.paintReadAlong(s);
  }

  async readAlongStop(): Promise<void> {
    const s = this.need();
    const ra = s.readAlong;
    if (ra.timer) clearTimeout(ra.timer);
    Object.assign(ra, {
      active: false,
      entries: null,
      clock: null,
      spoken: null,
      paused: false,
      timer: null,
      painted: "",
    });
    s.decorations.clear("read-along-word");
    s.decorations.clear("read-along-sentence");
  }

  /** The reader moved by hand: following pauses until the host resumes it (ENG-35). */
  private movedByHand(s: OpenState): void {
    const ra = s.readAlong;
    if (!ra.active || !ra.mode.follow || ra.paused) return;
    ra.paused = true;
    this.events.emit("followChanged", { following: false });
  }

  /** The start of the word at a locator (ENG-36). */
  private wordStart(s: OpenState, loc: Locator): Locator {
    const text = s.text.block(loc.blockId)?.text ?? "";
    const word = /[\p{L}\p{M}\p{N}'’]/u;
    let i = Math.min(loc.offset, text.length);
    // On a space or punctuation: the next word.
    while (i < text.length && !word.test(text[i]!)) i++;
    if (i >= text.length) i = Math.min(loc.offset, text.length);
    while (i > 0 && word.test(text[i - 1]!)) i--;
    return { blockId: loc.blockId, offset: i };
  }

  /** Paints the spoken word and sentence for the clock or the speech engine, then follows (ENG-33 to ENG-35). */
  private paintReadAlong(s: OpenState): void {
    if (this.state !== s) return;
    const ra = s.readAlong;
    if (ra.timer) clearTimeout(ra.timer);
    ra.timer = null;
    let word: TextRange | null = null;
    let sentence: TextRange | null = null;
    if (ra.entries && ra.clock) {
      const c = ra.clock;
      const ms = c.playing ? c.positionMs + (now() - c.at) * c.rate : c.positionMs;
      ({ word, sentence } = spokenAt(ra.entries, ms));
      // Interpolate locally: wake at the next moment the highlight can change (ENG-33).
      const next = c.playing ? nextChangeAfter(ra.entries, ms) : null;
      if (next !== null) ra.timer = setTimeout(() => this.paintReadAlong(s), Math.max(4, (next - ms) / c.rate + 1));
    } else if (ra.spoken) {
      word = ra.spoken.word ?? null;
      sentence = ra.spoken.sentence ?? null;
    }
    const g = ra.mode.granularity;
    if (g === "off" || g === "sentence") word = null;
    if (g === "off" || g === "word") sentence = null;
    const key = JSON.stringify([word, sentence]);
    if (key === ra.painted) return;
    ra.painted = key;
    const paint = (group: "read-along-word" | "read-along-sentence", r: TextRange | null): void => {
      if (r) s.decorations.set(group, [{ id: group, range: r, style: group }]);
      else s.decorations.clear(group);
    };
    // Follow first, so text in a section not yet laid out is on screen before it is painted.
    const target = word ?? sentence;
    if (target && ra.mode.follow && !ra.paused) this.followAudio(s, target);
    paint("read-along-sentence", sentence);
    paint("read-along-word", word);
  }

  /** Keeps the spoken text on screen (ENG-35), as a `follow-audio` movement. */
  private followAudio(s: OpenState, r: TextRange): void {
    const visible = s.layout.visible();
    if (!visible) return;
    const inside = s.text.compare(r.start, visible.start) >= 0 && s.text.compare(r.start, visible.end) < 0;
    if (inside) return;
    this.dismiss(s, false);
    this.showAt(s, r.start);
    if (s.layout.mode === "paged") this.emitLayout(s);
    this.report(s, "follow-audio");
  }

  async capabilities(): Promise<Capabilities> {
    return this.caps(this.state);
  }

  private need(): OpenState {
    if (!this.state) throw new EngineError("not-open", "No book is open.");
    return this.state;
  }
}

/**
 * Installs the engine's stylesheet in its frame as a constructed sheet where the browser has them, so a
 * host page whose content security policy forbids inline style elements (the web app's) still styles the
 * frame: the frame inherits that policy, and constructed sheets are not inline markup.
 */
function installStyles(doc: Document, win: Window, css: string): void {
  const Sheet = (win as unknown as { CSSStyleSheet?: { new (): CSSStyleSheet; prototype: CSSStyleSheet } })
    .CSSStyleSheet;
  if (Sheet && "replaceSync" in Sheet.prototype && "adoptedStyleSheets" in doc) {
    const sheet = new Sheet();
    sheet.replaceSync(css);
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    return;
  }
  const style = doc.createElement("style");
  style.textContent = css;
  doc.head.append(style);
}

/** Creates an engine that renders into `container` (ENG-1). */
export function createEngine(container: HTMLElement, options?: EngineOptions): Engine {
  return new InProcessEngine(container, options);
}

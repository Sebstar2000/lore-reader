// SPDX-License-Identifier: MPL-2.0
// The in-process Engine (spec/areas/reading-engine.md §6). It renders a book's canonical blocks into an
// isolated same-origin frame it creates inside the host's container, and speaks only through the Engine
// API: operations in, events out (ENG-1). It never opens a network connection (ENG-2, ENG-I4) and stores
// nothing (P7).
//
// Layout at M06 is one continuous column of every section, which is what decorations, selection and the
// offset mapping need. Paged and scroll modes, spreads, lazy section windows and full position reports are
// the web reader's (M07, ENG-15 onward); they plug into `layout()` without changing this API.
import type { Block, Locator, TextRange } from "@lore/api";
import { choosePainter, Decorations, isGroup } from "./decorations.ts";
import { type ResolvedHints, resolveHints } from "./hints.ts";
import { domPoint, mapped, toDomRange, toLocator } from "./mapping.ts";
import {
  BLOCK_ATTR,
  DISPLAY_ATTR,
  SECTION_ATTR,
  newRegistry,
  type RenderRegistry,
  renderBlock,
  renderSection,
} from "./render.ts";
import { BASE_CSS, themeCss } from "./styles.ts";
import { BookText } from "./text.ts";
import {
  type Capabilities,
  type DecorateResult,
  type DecorationGroup,
  type DecorationItem,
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
  type OpenOptions,
  type Painter,
  type PositionReport,
  type RangeInfo,
  type ReaderContext,
  type ReadyEvent,
  type SectionPayload,
  type Theme,
} from "./types.ts";

export const ENGINE_VERSION = "0.6.0";

const THEMES: readonly Theme[] = ["light", "sepia", "dark", "black", "contrast-light", "contrast-dark", "system"];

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

/** Validates preferences without applying them (ENG-27: the engine applies, never stores or merges). */
function checkPreferences(p: EnginePreferences): void {
  if (!p || typeof p !== "object") throw new EngineError("invalid-preferences", "Preferences are an object.");
  if (p.theme !== undefined && !THEMES.includes(p.theme)) {
    throw new EngineError("invalid-preferences", `Unknown theme "${String(p.theme)}".`);
  }
  if (p.footnotes !== undefined && p.footnotes !== "popover" && p.footnotes !== "jump") {
    throw new EngineError("invalid-preferences", "Footnotes are shown as a popover or by jumping.");
  }
}

// Refused even if a host lists them: these reach the network or run code. `data:` is refused so every byte
// arrives through a loader the host controls.
const NETWORK_SCHEMES = /^(https?|wss?|ftp|file|javascript|data):/i;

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
  hints: ResolvedHints;
  loaders: HostLoaders;
  frame: HTMLIFrameElement;
  doc: Document;
  win: Window;
  root: HTMLElement;
  content: HTMLElement;
  blockEls: Map<string, Element>;
  ordered: Element[];
  registry: RenderRegistry;
  decorations: Decorations;
  preferences: Required<EnginePreferences>;
  context: ReaderContext;
  position: PositionReport | null;
  /** The last selection the engine reported or the host set, so neither repeats. */
  selectionKey: string | null;
  cleanup: (() => void)[];
  popover?: { el: HTMLElement; returnTo: HTMLElement | null } | undefined;
}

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
    };
  }

  on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }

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

    const frame = this.container.ownerDocument.createElement("iframe");
    frame.setAttribute("title", "Book text");
    frame.style.cssText = "border:0;width:100%;height:100%;display:block;";
    this.container.append(frame);
    try {
      return await this.build(options, generation, frame, manifest, sections, payloads, hints);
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
  ): Promise<ReadyEvent> {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new EngineError("unsupported", "The engine could not create its frame.");
    if (!doc.head) doc.documentElement.prepend(doc.createElement("head"));
    if (!doc.body) doc.documentElement.append(doc.createElement("body"));
    // The frame's own content security policy (ENG-2), in addition to the host page's: no network sources;
    // images only from the host's schemes. The engine runs no script inside the frame.
    const csp = doc.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    const schemes = this.options.allowedSchemes.join(" ");
    csp.content = `default-src 'none'; img-src ${schemes}; font-src ${schemes}; style-src 'unsafe-inline'`;
    doc.head.append(csp);
    const style = doc.createElement("style");
    style.textContent = `${themeCss()}\n${BASE_CSS}`;
    doc.head.append(style);

    const root = doc.createElement("div");
    root.className = [
      "lore-root",
      `lore-script-${hints["script.layout"]}`,
      hints["script.stageStyle"] === "bracketed" ? "lore-stage-bracketed" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const overlay = doc.createElement("div");
    overlay.className = "lore-overlay";
    overlay.setAttribute("aria-hidden", "true");
    overlay.setAttribute(DISPLAY_ATTR, "");
    const content = doc.createElement("main");
    content.className = "lore-content";
    const margin = doc.createElement("div");
    margin.className = "lore-margin";
    margin.setAttribute(DISPLAY_ATTR, "");
    root.append(overlay, content, margin);
    doc.body.append(root);

    const registry = newRegistry();
    const unitStarts = new Set<number>(
      hints["units.startOnNewPage"] ? (manifest.units ?? []).map((u) => u.startSeq) : [],
    );
    const allBlocks: Block[] = [];
    sections.forEach((s, i) => {
      const blocks = payloads[i]!.blocks;
      allBlocks.push(...blocks);
      content.append(renderSection(doc, s, blocks, hints, registry, unitStarts));
    });
    const text = new BookText(allBlocks);
    const ordered = [...content.querySelectorAll(`[${BLOCK_ATTR}]`)];
    const blockEls = new Map(ordered.map((el) => [el.getAttribute(BLOCK_ATTR)!, el]));

    const state: OpenState = {
      manifest,
      sections: new Map(sections.map((s) => [s.id, s])),
      text,
      hints,
      loaders: options.loaders,
      frame,
      doc,
      win,
      root,
      content,
      blockEls,
      ordered,
      registry,
      decorations: undefined as unknown as Decorations,
      preferences: { theme: "light", footnotes: hints["notes.style"] },
      context: {},
      position: null,
      selectionKey: null,
      cleanup: [],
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
        activated: (id, group) => this.events.emit("decorationActivated", { id, group }),
      },
      choosePainter(win, this.options.painter),
    );
    if (generation !== this.generation) throw new EngineError("invalid-request", "A later open replaced this open.");
    this.state = state;
    this.applyPreferences(state, options.preferences ?? {});
    this.wire(state);
    this.loadFigures(state);
    this.layout(state);

    const start = options.locator ?? this.firstLocator(state);
    const bad = text.check(start);
    if (bad) throw new EngineError(bad, `The initial locator does not resolve (${bad}).`);
    if (options.readerContext) await this.setReaderContext(options.readerContext);
    this.scrollTo(state, start);
    const ready: ReadyEvent = { locations: text.locationCount, capabilities: this.caps(state) };
    this.events.emit("ready", ready);
    this.report(state, start, options.restoring ? "restore" : "open");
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
        alt.textContent = f.alt || "Image unavailable";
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

  private wire(s: OpenState): void {
    const listen = <K extends keyof DocumentEventMap>(
      target: Document | Window,
      type: K,
      fn: (e: DocumentEventMap[K]) => void,
    ): void => {
      target.addEventListener(type, fn as EventListener);
      s.cleanup.push(() => target.removeEventListener(type, fn as EventListener));
    };
    listen(s.doc, "click", (e) => this.onClick(s, e));
    listen(s.doc, "keydown", (e) => {
      if (e.key === "Escape") this.dismiss(s);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    listen(s.doc, "selectionchange", () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.onSelection(s), 120);
    });
    s.cleanup.push(() => clearTimeout(timer));
    const RO = (s.win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (RO) {
      let frame = 0;
      const ro = new RO(() => {
        s.win.cancelAnimationFrame(frame);
        frame = s.win.requestAnimationFrame(() => {
          if (this.state === s) this.layout(s);
        });
      });
      ro.observe(s.root);
      s.cleanup.push(() => {
        s.win.cancelAnimationFrame(frame);
        ro.disconnect();
      });
    }
  }

  /** Everything that depends on layout: verse continuations (ENG-8), then the overlay and margin. */
  private layout(s: OpenState): void {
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
    this.events.emit("layout", { painter: s.decorations.painter });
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
    this.events.emit("tap", {
      zone,
      x: e.clientX,
      y: e.clientY,
      ...(hit?.locator ? { locator: hit.locator } : {}),
    });
    const top = hit?.decorations[0];
    if (top) this.events.emit("decorationActivated", top);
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
    pop.setAttribute("aria-label", note.attrs.note?.label ? `Note ${note.attrs.note.label}` : "Note");
    const section = s.sections.get(note.sectionId)!;
    const body = renderBlock(s.doc, note, section, s.hints, newRegistry());
    body.removeAttribute(BLOCK_ATTR);
    body.removeAttribute("role");
    for (const a of body.querySelectorAll("a")) a.replaceWith(...a.childNodes);
    const actions = s.doc.createElement("div");
    actions.className = "lore-popover-actions";
    const go = s.doc.createElement("button");
    go.type = "button";
    go.textContent = "Go to note";
    go.addEventListener("click", () => {
      this.dismiss(s, false);
      this.jumpTo(s, { blockId: noteId, offset: 0 }, "footnote").catch(() => {});
    });
    const done = s.doc.createElement("button");
    done.type = "button";
    done.textContent = "Close";
    done.addEventListener("click", () => this.dismiss(s));
    actions.append(go, done);
    pop.append(body, actions);
    const origin = s.root.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(0, at.left - origin.left - 40)}px`;
    pop.style.top = `${at.bottom - origin.top + 6}px`;
    s.root.append(pop);
    s.popover = { el: pop, returnTo: anchor };
    done.focus();
  }

  private zoom(s: OpenState, holder: HTMLElement): void {
    const img = holder.querySelector("img");
    if (!img) return;
    this.dismiss(s);
    const view = s.doc.createElement("div");
    view.className = "lore-zoom";
    view.setAttribute(DISPLAY_ATTR, "");
    view.setAttribute("role", "dialog");
    view.setAttribute("aria-label", img.alt || "Figure");
    const big = s.doc.createElement("img");
    big.src = img.src;
    big.alt = img.alt;
    const close = s.doc.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.addEventListener("click", () => this.dismiss(s));
    view.append(big, close);
    s.root.append(view);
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

  private firstLocator(s: OpenState): Locator {
    const b = s.text.blocks[0];
    if (!b) throw new EngineError("invalid-request", "The book has no blocks.");
    return { blockId: b.id, offset: 0 };
  }

  private scrollTo(s: OpenState, loc: Locator): void {
    const el = s.blockEls.get(loc.blockId);
    if (!el) return;
    let top = el.getBoundingClientRect().top;
    const p = domPoint(el, loc.offset, "start");
    if (p.node.nodeType === 3 && typeof Range.prototype.getClientRects === "function") {
      const r = s.doc.createRange();
      r.setStart(p.node, p.offset);
      r.setEnd(p.node, Math.min(p.offset + 1, (p.node as Text).data.length));
      const rect = r.getClientRects()[0];
      if (rect) top = rect.top;
    }
    // Without layout (a DOM without rendering) there is nothing to scroll.
    if (!s.root.getBoundingClientRect().height) return;
    s.win.scrollTo({ top: Math.max(0, top + s.win.scrollY - 16), behavior: "instant" as ScrollBehavior });
  }

  private report(s: OpenState, loc: Locator, movement: Movement, jumpSource?: JumpSource): PositionReport {
    const block = s.text.block(loc.blockId)!;
    const section = s.sections.get(block.sectionId)!;
    const report: PositionReport = {
      locator: loc,
      sectionId: section.id,
      sectionRole: section.role,
      counts: section.counts,
      location: { current: s.text.location(loc), total: s.text.locationCount },
      movement,
      ...(jumpSource ? { jumpSource } : {}),
    };
    const sectionChanged = s.position?.sectionId !== section.id;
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

  private async jumpTo(s: OpenState, loc: Locator, source: JumpSource): Promise<PositionReport> {
    const bad = s.text.check(loc);
    if (bad) {
      this.events.emit("error", { code: bad, message: "A link points to text that is not in this book." });
      throw new EngineError(bad, "The target does not resolve.");
    }
    this.scrollTo(s, loc);
    return this.report(s, loc, "jump", source);
  }

  async goTo(target: GoToTarget): Promise<PositionReport> {
    const s = this.need();
    let loc: Locator;
    if (target?.locator) {
      loc = target.locator;
    } else if (typeof target?.location === "number") {
      loc = s.text.locatorOfLocation(target.location);
    } else if (typeof target?.sectionId === "string") {
      if (!s.sections.has(target.sectionId)) throw new EngineError("unknown-section", "No such section.");
      const sectionEl = [...s.content.children].find((c) => c.getAttribute(SECTION_ATTR) === target.sectionId);
      const first = sectionEl?.querySelector(`[${BLOCK_ATTR}]`);
      const next = first ?? this.nextBlockAfterSection(s, target.sectionId);
      if (!next) throw new EngineError("unknown-section", "The section has no text.");
      loc = { blockId: next.getAttribute(BLOCK_ATTR)!, offset: 0 };
    } else {
      throw new EngineError("invalid-request", "goTo needs a locator, location or section id.");
    }
    if (!loc || typeof loc.blockId !== "string") throw new EngineError("invalid-request", "A locator has a block id.");
    const bad = s.text.check(loc);
    if (bad) throw new EngineError(bad, `The locator does not resolve (${bad}).`);
    if (target.source !== undefined && !JUMP_SOURCES.includes(target.source)) {
      throw new EngineError("invalid-request", "Unknown jump source.");
    }
    this.scrollTo(s, loc);
    return this.report(s, loc, "jump", target.source ?? "goto");
  }

  private nextBlockAfterSection(s: OpenState, sectionId: string): Element | undefined {
    const ordinal = s.sections.get(sectionId)!.ordinal;
    return s.ordered.find((el) => {
      const b = s.text.block(el.getAttribute(BLOCK_ATTR)!)!;
      return s.sections.get(b.sectionId)!.ordinal > ordinal;
    });
  }

  async getPosition(): Promise<PositionReport | null> {
    return this.state?.position ?? null;
  }

  // ---- locate, ranges, selection ----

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

  private applyPreferences(s: OpenState, p: EnginePreferences): void {
    checkPreferences(p);
    s.preferences = {
      ...s.preferences,
      ...(p.theme !== undefined ? { theme: p.theme } : {}),
      ...(p.footnotes !== undefined ? { footnotes: p.footnotes } : {}),
    };
    s.doc.documentElement.dataset["loreTheme"] = s.preferences.theme;
  }

  async setPreferences(preferences: EnginePreferences): Promise<EnginePreferences> {
    const s = this.need();
    this.applyPreferences(s, preferences);
    this.layout(s);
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
    // The boundary marker is engine-drawn from the context; search filtering arrives with search (M07).
    if (context.boundary && context.policy !== "open") {
      s.decorations.set("boundary", [
        { id: "boundary", point: context.boundary, style: "marker", ariaLabel: "Book knowledge stops here" },
      ]);
    } else s.decorations.clear("boundary");
  }

  private caps(s: OpenState | null): Capabilities {
    return {
      apiVersion: ENGINE_API_VERSION,
      engineVersion: ENGINE_VERSION,
      painter: s?.decorations.painter ?? "overlay",
      spread: false,
      fonts: [],
    };
  }

  async capabilities(): Promise<Capabilities> {
    return this.caps(this.state);
  }

  private need(): OpenState {
    if (!this.state) throw new EngineError("not-open", "No book is open.");
    return this.state;
  }
}

/** Creates an engine that renders into `container` (ENG-1). */
export function createEngine(container: HTMLElement, options?: EngineOptions): Engine {
  return new InProcessEngine(container, options);
}

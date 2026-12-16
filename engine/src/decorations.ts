// SPDX-License-Identifier: MPL-2.0
// Decorations (ENG-29, ENG-30, ENG-32; D-ENG-2). One decoration layer with two painters: the CSS Custom
// Highlight API, and an overlay of absolutely positioned rectangles from `Range.getClientRects`. Neither
// touches content DOM (ENG-I3): the highlight painter registers ranges, the overlay paints in its own
// layer behind the text. Margin items (note markers, bookmarks, the boundary marker, facet cues) always use
// the overlay's margin layer, as buttons, so they are reachable without a pointer.
import type { Locator, TextRange } from "@lore/api";
import { segments } from "./mapping.ts";
import { highlightRule, isStyleToken, type StyleToken } from "./styles.ts";
import type { BookText } from "./text.ts";
import type { DecorateResult, DecorationGroup, DecorationItem, Painter, Rect } from "./types.ts";

type Segment = { node: Text; start: number; end: number };

interface Stored {
  item: DecorationItem;
  group: DecorationGroup;
  token: StyleToken;
  segs: Segment[];
  /** Where a margin marker goes: the point, or the range's start. */
  anchor?: Locator;
}

/** Groups painted as margin markers rather than as ranges. */
export function isMarginGroup(group: DecorationGroup): boolean {
  return group === "note" || group === "bookmark" || group === "boundary" || group.startsWith("facet:");
}

const PRIORITY: Partial<Record<string, number>> = {
  search: 1,
  citation: 2,
  "read-along-sentence": 3,
  "read-along-word": 4,
};

const GROUP_PATTERN =
  /^(highlight|note|bookmark|read-along-word|read-along-sentence|boundary|search|citation|facet:[a-z0-9-]{1,40})$/;

export function isGroup(g: unknown): g is DecorationGroup {
  return typeof g === "string" && GROUP_PATTERN.test(g);
}

/** Picks the painter for a window: the Highlight API where it is reliable, the overlay otherwise (D-ENG-2). */
export function choosePainter(win: Window, requested: "auto" | Painter): Painter {
  const hasApi = "Highlight" in win && !!(win as unknown as { CSS?: { highlights?: unknown } }).CSS?.highlights;
  if (requested === "overlay" || !hasApi) return "overlay";
  if (requested === "highlight-api") return "highlight-api";
  // Known defects: WebKit can leave a deleted custom highlight painted (lesson from v1), so WebKit
  // (Safari and WKWebView) starts on the overlay until a device test proves otherwise.
  const ua = win.navigator.userAgent;
  const webkit = /AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg|Android/.test(ua);
  return webkit ? "overlay" : "highlight-api";
}

export interface DecorationHost {
  doc: Document;
  win: Window;
  /** The positioned element the overlay and margin layers cover. */
  root: HTMLElement;
  overlay: HTMLElement;
  margin: HTMLElement;
  text: BookText;
  blockEl(id: string): Element | undefined;
  blocksInOrder(): Element[];
  activated(id: string, group: DecorationGroup): void;
  /** The left edge of the text column holding an x position (paged mode has several). */
  columnLeft?(x: number): number;
}

export class Decorations {
  readonly painter: Painter;
  private readonly host: DecorationHost;
  private readonly groups = new Map<DecorationGroup, Map<string, Stored>>();
  private readonly groupIds = new Map<DecorationGroup, number>();
  private readonly names = new Set<string>();
  private readonly sheet: CSSStyleSheet | null;

  constructor(host: DecorationHost, painter: Painter) {
    this.host = host;
    this.painter = painter;
    // A constructed sheet where the browser has them: the host page's policy may forbid inline styles.
    const Sheet = (host.win as unknown as { CSSStyleSheet?: { new (): CSSStyleSheet; prototype: CSSStyleSheet } })
      .CSSStyleSheet;
    if (Sheet && "replaceSync" in Sheet.prototype && "adoptedStyleSheets" in host.doc) {
      const sheet = new Sheet();
      host.doc.adoptedStyleSheets = [...host.doc.adoptedStyleSheets, sheet];
      this.sheet = sheet;
    } else {
      const style = host.doc.createElement("style");
      style.dataset["lore"] = "highlights";
      host.doc.head.append(style);
      this.sheet = style.sheet;
    }
  }

  set(group: DecorationGroup, items: DecorationItem[]): DecorateResult {
    const skipped: DecorateResult["skipped"] = [];
    const stored = new Map<string, Stored>();
    const t = this.host.text;
    for (const item of items) {
      if (!item || typeof item.id !== "string" || (!item.range && !item.point)) {
        skipped.push({ id: String(item?.id ?? ""), code: "invalid-item" });
        continue;
      }
      if (!isStyleToken(item.style)) {
        skipped.push({ id: item.id, code: "unknown-style" });
        continue;
      }
      if (!item.range && !isMarginGroup(group)) {
        // Only margin groups place markers at a point; other groups paint ranges.
        skipped.push({ id: item.id, code: "invalid-item" });
        continue;
      }
      const locs = item.range ? [item.range.start, item.range.end] : [item.point!];
      const bad = locs.map((l) => t.check(l)).find((c) => c !== null);
      if (bad) {
        skipped.push({ id: item.id, code: bad });
        continue;
      }
      if (locs.some((l) => !this.host.blockEl(l.blockId))) {
        // Known to the book but not rendered: the engine cannot paint what it has not laid out.
        skipped.push({ id: item.id, code: "unknown-block" });
        continue;
      }
      const range = item.range ? t.ordered(item.range) : undefined;
      const s: Stored = {
        item,
        group,
        token: item.style,
        segs: range ? segments(this.host.blocksInOrder(), range) : [],
      };
      const anchor = item.point ?? range?.start;
      if (anchor) s.anchor = anchor;
      stored.set(item.id, s);
    }
    this.unpaint(group);
    this.groups.set(group, stored);
    this.paint(group);
    return { skipped };
  }

  clear(group: DecorationGroup): void {
    this.unpaint(group);
    this.groups.delete(group);
  }

  clearAll(): void {
    for (const g of [...this.groups.keys()]) this.clear(g);
  }

  /** Repaints everything positioned by layout (the overlay and margin). Called after any reflow. */
  relayout(): void {
    for (const group of this.groups.keys()) {
      // Margin buttons stay in place and only move, so a reflow never drops keyboard focus from one.
      if (isMarginGroup(group) && this.marginLayer(group)) this.placeMargin(group);
      else if (this.painter === "overlay" || isMarginGroup(group)) {
        this.unpaint(group);
        this.paint(group);
      }
    }
  }

  /** Every decoration with its place and label (ENG-45): a range's start, or a marker's point. */
  list(): { id: string; group: DecorationGroup; label: string; at: Locator; range?: TextRange; point?: Locator }[] {
    const out: ReturnType<Decorations["list"]> = [];
    for (const [group, items] of this.groups) {
      for (const s of items.values()) {
        const at = s.anchor;
        if (!at) continue;
        const range = s.item.range ? this.host.text.ordered(s.item.range) : undefined;
        out.push({
          id: s.item.id,
          group,
          label: s.item.ariaLabel ?? s.item.label ?? group,
          at,
          ...(range ? { range } : {}),
          ...(s.item.point ? { point: s.item.point } : {}),
        });
      }
    }
    return out;
  }

  /** Where a decoration sits, or null when there is no such decoration. */
  anchorOf(group: DecorationGroup, id: string): Locator | null {
    return this.groups.get(group)?.get(id)?.anchor ?? null;
  }

  /** Moves keyboard focus to a margin marker's button, if the decoration has one. */
  focus(group: DecorationGroup, id: string): void {
    for (const b of this.marginLayer(group)?.querySelectorAll<HTMLElement>(":scope > button") ?? []) {
      if (b.dataset["decoration"] === id) b.focus({ preventScroll: true });
    }
  }

  /** The decorations under a point, topmost group first. */
  hitTest(x: number, y: number): { id: string; group: DecorationGroup }[] {
    const out: { id: string; group: DecorationGroup; p: number }[] = [];
    for (const [group, items] of this.groups) {
      if (isMarginGroup(group)) continue;
      for (const s of items.values()) {
        if (this.rects(s.segs).some((r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height)) {
          out.push({ id: s.item.id, group, p: PRIORITY[group] ?? 0 });
        }
      }
    }
    return out.sort((a, b) => b.p - a.p).map(({ id, group }) => ({ id, group }));
  }

  /** Client rects of segments, in engine (viewport) coordinates. */
  rects(segs: Segment[]): Rect[] {
    const out: Rect[] = [];
    const range = this.host.doc.createRange();
    for (const s of segs) {
      range.setStart(s.node, s.start);
      range.setEnd(s.node, s.end);
      // Layout-free environments (jsdom) have no range rects: nothing to paint there.
      if (typeof range.getClientRects !== "function") return out;
      for (const r of range.getClientRects()) {
        if (r.width > 0 && r.height > 0) out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
      }
    }
    return out;
  }

  rangeRects(r: TextRange): Rect[] {
    return this.rects(segments(this.host.blocksInOrder(), this.host.text.ordered(r)));
  }

  private groupId(group: DecorationGroup): number {
    let id = this.groupIds.get(group);
    if (id === undefined) {
      id = this.groupIds.size;
      this.groupIds.set(group, id);
    }
    return id;
  }

  private highlightName(group: DecorationGroup, token: StyleToken): string {
    const name = `lore-${this.groupId(group)}-${token}`;
    if (!this.names.has(name)) {
      this.names.add(name);
      this.sheet?.insertRule(highlightRule(name, token), this.sheet.cssRules.length);
    }
    return name;
  }

  private paint(group: DecorationGroup): void {
    const items = this.groups.get(group);
    if (!items) return;
    if (isMarginGroup(group)) return this.paintMargin(group, items);
    if (this.painter === "highlight-api") {
      const win = this.host.win as unknown as {
        Highlight: new (...r: AbstractRange[]) => { priority: number; add(r: AbstractRange): void };
        StaticRange: new (init: StaticRangeInit) => StaticRange;
        CSS: { highlights: Map<string, unknown> };
      };
      const byToken = new Map<StyleToken, AbstractRange[]>();
      for (const s of items.values()) {
        const list = byToken.get(s.token) ?? [];
        for (const seg of s.segs) {
          list.push(
            new win.StaticRange({
              startContainer: seg.node,
              startOffset: seg.start,
              endContainer: seg.node,
              endOffset: seg.end,
            }),
          );
        }
        byToken.set(s.token, list);
      }
      for (const [token, ranges] of byToken) {
        const h = new win.Highlight(...ranges);
        h.priority = PRIORITY[group] ?? 0;
        win.CSS.highlights.set(this.highlightName(group, token), h);
      }
      return;
    }
    const origin = this.host.root.getBoundingClientRect();
    const layer = this.host.doc.createElement("div");
    layer.dataset["group"] = group;
    layer.style.zIndex = String(PRIORITY[group] ?? 0);
    for (const s of items.values()) {
      for (const r of this.rects(s.segs)) {
        const d = this.host.doc.createElement("div");
        d.style.cssText =
          `left:${r.x - origin.left}px;top:${r.y - origin.top}px;width:${r.width}px;height:${r.height}px;` +
          `background:var(--lore-tok-${s.token}-bg);box-shadow:inset 0 -2px 0 var(--lore-tok-${s.token}-ul);`;
        layer.append(d);
      }
    }
    this.host.overlay.append(layer);
  }

  private paintMargin(group: DecorationGroup, items: Map<string, Stored>): void {
    const layer = this.host.doc.createElement("div");
    layer.dataset["group"] = group;
    for (const s of items.values()) {
      const b = this.host.doc.createElement("button");
      b.type = "button";
      b.dataset["decoration"] = s.item.id;
      b.setAttribute("aria-label", s.item.ariaLabel ?? s.item.label ?? group);
      b.textContent = Array.from(s.item.label ?? "")
        .slice(0, 2)
        .join("");
      b.style.background = `var(--lore-tok-${s.token}-bg)`;
      // Pale tokens carry the text colour; the dark marker token carries the page colour (ENG-44).
      if (s.token === "marker") b.classList.add("lore-marker-dark");
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this.host.activated(s.item.id, group);
      });
      layer.append(b);
    }
    this.host.margin.append(layer);
    this.placeMargin(group);
  }

  /** Moves a margin group's buttons beside their points, measuring all before writing any. */
  private placeMargin(group: DecorationGroup): void {
    const items = this.groups.get(group);
    const layer = this.marginLayer(group);
    if (!items || !layer) return;
    const origin = this.host.root.getBoundingClientRect();
    const content = this.host.root.querySelector(".lore-content")?.getBoundingClientRect() ?? origin;
    const places: [HTMLElement, string, string][] = [];
    for (const b of layer.querySelectorAll<HTMLElement>(":scope > button")) {
      const s = items.get(b.dataset["decoration"] ?? "");
      if (!s) continue;
      const el = this.host.blockEl(s.anchor!.blockId)!;
      const point = this.rects(
        segments([el], { start: s.anchor!, end: { ...s.anchor!, offset: s.anchor!.offset + 1 } }),
      );
      // Beside the column the point is in: paged layouts have several.
      const x = point[0]?.x ?? el.getBoundingClientRect().left;
      const column = this.host.columnLeft?.(x) ?? content.left;
      places.push([
        b,
        `${column - origin.left - 28}px`,
        `${(point[0]?.y ?? el.getBoundingClientRect().top) - origin.top}px`,
      ]);
    }
    for (const [b, left, top] of places) {
      b.style.left = left;
      b.style.top = top;
    }
  }

  private marginLayer(group: DecorationGroup): HTMLElement | undefined {
    for (const el of this.host.margin.querySelectorAll<HTMLElement>(":scope > [data-group]")) {
      if (el.dataset["group"] === group) return el;
    }
    return undefined;
  }

  private unpaint(group: DecorationGroup): void {
    for (const layer of [this.host.overlay, this.host.margin]) {
      for (const el of layer.querySelectorAll(":scope > [data-group]")) {
        if ((el as HTMLElement).dataset["group"] === group) el.remove();
      }
    }
    if (this.painter === "highlight-api") {
      const highlights = (this.host.win as unknown as { CSS: { highlights: Map<string, unknown> } }).CSS.highlights;
      const prefix = `lore-${this.groupId(group)}-`;
      for (const name of [...highlights.keys()]) if (name.startsWith(prefix)) highlights.delete(name);
    }
  }
}

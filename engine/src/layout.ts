// SPDX-License-Identifier: MPL-2.0
// Paged and scroll layouts (ENG-15 to ENG-17, ENG-23, ENG-24). Every section is rendered once at open into
// a detached element, so the offset mapping and decorations hold stable nodes; only a window of sections
// is attached to the frame at a time. Paged mode attaches the current section alone and pages it with CSS
// multi-column, one or two columns per page, moving the page by translating the root (no scrolling, so the
// last page is always reachable); crossing a section edge swaps the section in, so the last page of a
// section is followed by the first page of the next. Scroll mode attaches the current section and its
// neighbours and adds or drops them as the reader scrolls, keeping the text under the reader still.
//
// Positions are measured from character rectangles: the visible range starts at the first character whose
// line is on the page and ends before the first character past it. Pagination depends only on the text,
// preferences, viewport and fonts, so it is deterministic (ENG-24); the CSS keeps verse lines, figures and
// short speeches whole and never leaves a heading or speaker label at the foot of a column.
import type { Locator, TextRange } from "@lore/api";
import { domPoint, mapped } from "./mapping.ts";
import { MARGIN_PX, MEASURE_EM, type ResolvedPreferences } from "./preferences.ts";

export interface LayoutParts {
  doc: Document;
  win: Window;
  root: HTMLElement;
  content: HTMLElement;
  /** Section ids in reading order (only sections with blocks). */
  order: string[];
  sectionEl(id: string): HTMLElement;
  blocksOf(sectionId: string): Element[];
  sectionOf(blockId: string): string;
  blockEl(id: string): Element | undefined;
}

type Pred = (r: DOMRect) => boolean;

export class Layout {
  mode: "paged" | "scroll" = "paged";
  spread = false;
  private readonly p: LayoutParts;
  private attached: string[] = [];
  private page = 0;
  private pages = 1;
  /** Page width (the frame's width), column period, margin and the frame's height, in CSS pixels. */
  private width = 0;
  private height = 0;
  private margin = 0;
  private period = 0;
  private readonly range: Range;

  constructor(parts: LayoutParts) {
    this.p = parts;
    this.range = parts.doc.createRange();
  }

  /** Whether the frame's size differs from the one the layout was configured for. */
  get resized(): boolean {
    const html = this.p.doc.documentElement;
    return html.clientWidth !== this.width || html.clientHeight !== this.height;
  }

  /** Whether there is real layout (jsdom has none). */
  get measurable(): boolean {
    return typeof this.range.getClientRects === "function" && this.p.doc.documentElement.clientWidth > 0;
  }

  get sections(): readonly string[] {
    return this.attached;
  }

  /** The current page and page count, in paged mode. */
  get pageInfo(): { index: number; count: number } | undefined {
    return this.mode === "paged" ? { index: this.page, count: this.pages } : undefined;
  }

  /** Applies the layout preferences; the caller re-shows its anchor afterwards (ENG-23). */
  configure(prefs: ResolvedPreferences, fontPx: number): void {
    const html = this.p.doc.documentElement;
    const V = html.clientWidth;
    const H = html.clientHeight;
    this.width = V;
    this.height = H;
    this.mode = prefs.mode;
    html.classList.toggle("lore-paged", this.mode === "paged");
    html.classList.toggle("lore-scroll", this.mode === "scroll");
    const measure = MEASURE_EM[prefs.maxLineLength] * fontPx;
    let m = Math.round(Math.min(MARGIN_PX[prefs.margins], Math.max(12, V * 0.07)));
    // Two columns when there is room for two comfortable measures side by side (ENG-17).
    const comfortable = 26 * fontPx;
    this.spread =
      this.mode === "paged" &&
      (prefs.spread === "always" ? V >= 560 : prefs.spread === "auto" && V >= 2 * comfortable + 4 * m && V > H * 1.1);
    const cols = this.spread ? 2 : 1;
    // Widen the margins so a column is never wider than the maximum line length.
    if ((V - 2 * m * cols) / cols > measure) m = Math.floor((V - cols * measure) / (2 * cols));
    this.margin = m;
    this.period = (V - 2 * m * cols) / cols + 2 * m;
    const s = this.p.root.style;
    s.setProperty("--lore-m", `${m}px`);
    s.setProperty("--lore-cols", String(cols));
    s.setProperty("--lore-measure", Number.isFinite(measure) ? `${measure}px` : "none");
    s.setProperty("--lore-page-h", `${H}px`);
    s.transform = "";
    this.page = 0;
    if (this.mode === "scroll") this.p.doc.scrollingElement?.scrollTo(0, 0);
  }

  // ---- the section window ----

  private attach(ids: string[]): void {
    const want = ids.filter((id, i) => ids.indexOf(id) === i);
    if (want.length === this.attached.length && want.every((id, i) => id === this.attached[i])) return;
    const els = want.map((id) => this.p.sectionEl(id));
    this.p.content.replaceChildren(...els);
    this.attached = want;
  }

  private neighbours(id: string): string[] {
    const i = this.p.order.indexOf(id);
    return this.p.order.slice(Math.max(0, i - 1), i + 2);
  }

  /** Attaches what is needed to show a point and moves there. */
  show(loc: Locator): void {
    const section = this.p.sectionOf(loc.blockId);
    if (this.mode === "paged") {
      this.attach([section]);
      this.measurePages();
      this.setPage(this.measurable ? this.pageOf(loc) : 0);
      return;
    }
    this.attach(this.neighbours(section));
    const se = this.p.doc.scrollingElement;
    const r = this.charRect(loc);
    if (se && r) se.scrollTop = Math.max(0, se.scrollTop + r.top - 8);
  }

  private measurePages(): void {
    const last = this.lastPoint();
    this.pages = last && this.measurable ? this.pageOf(last) + 1 : 1;
  }

  private setPage(n: number): void {
    this.page = Math.max(0, Math.min(n, this.pages - 1));
    this.p.root.style.transform = this.page ? `translateX(${-this.page * this.width}px)` : "";
  }

  private pageOf(loc: Locator): number {
    const r = this.charRect(loc);
    if (!r) return 0;
    const shift = this.page * this.width;
    return Math.max(0, Math.floor((r.left + shift + 1) / this.width));
  }

  /** Paged mode: moves by whole pages within the section. False when that changes nothing. */
  turnBy(pages: number): boolean {
    if (this.mode !== "paged") return false;
    const before = this.page;
    this.setPage(this.page + pages);
    return this.page !== before;
  }

  /** Turns one page (paged) or one viewport (scroll). False at the end of the book. */
  next(): boolean {
    if (this.mode === "scroll") return this.scrollBy(1);
    if (this.page < this.pages - 1) {
      this.setPage(this.page + 1);
      return true;
    }
    const i = this.p.order.indexOf(this.attached[0]!);
    const nextId = this.p.order[i + 1];
    if (!nextId) return false;
    this.attach([nextId]);
    this.measurePages();
    this.setPage(0);
    return true;
  }

  previous(): boolean {
    if (this.mode === "scroll") return this.scrollBy(-1);
    if (this.page > 0) {
      this.setPage(this.page - 1);
      return true;
    }
    const i = this.p.order.indexOf(this.attached[0]!);
    const prevId = i > 0 ? this.p.order[i - 1] : undefined;
    if (!prevId) return false;
    this.attach([prevId]);
    this.measurePages();
    this.setPage(this.pages - 1);
    return true;
  }

  private scrollBy(dir: 1 | -1): boolean {
    const se = this.p.doc.scrollingElement;
    if (!se) return false;
    const before = se.scrollTop;
    const line = parseFloat(this.p.win.getComputedStyle(this.p.content).lineHeight) || 24;
    se.scrollTop = before + dir * Math.max(line, this.height - 2 * line);
    // Measured before keepWindow, which shifts scrollTop when it detaches sections above.
    const moved = Math.abs(se.scrollTop - before) > 1;
    this.keepWindow();
    return moved;
  }

  /**
   * Scroll mode: keeps the section at the top of the viewport and its neighbours attached, holding the
   * text under the reader still. Returns the scroll offset change it made, so callers can discount it.
   */
  keepWindow(): number {
    if (this.mode !== "scroll" || !this.attached.length) return 0;
    const se = this.p.doc.scrollingElement;
    if (!se) return 0;
    const current =
      this.attached.find((id) => this.p.sectionEl(id).getBoundingClientRect().bottom > 1) ?? this.attached.at(-1)!;
    const want = this.neighbours(current);
    if (want.length === this.attached.length && want.every((id, i) => id === this.attached[i])) return 0;
    const el = this.p.sectionEl(current);
    const before = el.getBoundingClientRect().top;
    this.attach(want);
    const delta = el.getBoundingClientRect().top - before;
    if (delta) se.scrollTop += delta;
    return delta;
  }

  // ---- measuring ----

  /** The visible range of the page, spread or viewport, or null without layout. */
  visible(): TextRange | null {
    if (!this.measurable || !this.attached.length) return null;
    const W = this.width;
    const H = this.height;
    const startPred: Pred = this.mode === "paged" ? (r) => r.left >= -1 : (r) => r.top >= -2;
    const endPred: Pred = this.mode === "paged" ? (r) => r.left >= W - 1 : (r) => r.bottom > H + 2;
    const end = this.firstWhere(endPred) ?? this.lastPoint();
    const start = this.firstWhere(startPred) ?? end;
    if (!start || !end) return null;
    return { start, end };
  }

  private blocks(): Element[] {
    return this.attached.flatMap((id) => this.p.blocksOf(id));
  }

  private lastPoint(): Locator | null {
    const el = this.blocks().at(-1);
    if (!el) return null;
    return { blockId: el.getAttribute("data-lore-block")!, offset: mapped(el).length };
  }

  /** The first character (in reading order, among attached blocks) whose rectangle satisfies `pred`. */
  private firstWhere(pred: Pred): Locator | null {
    const blocks = this.blocks();
    const lastOk = (el: Element): boolean => {
      const len = mapped(el).length;
      const r = this.rectAt(el, Math.max(0, len - 1));
      return r ? pred(r) : false;
    };
    let lo = 0;
    let hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lastOk(blocks[mid]!)) hi = mid;
      else lo = mid + 1;
    }
    const el = blocks[lo];
    if (!el) return null;
    const len = mapped(el).length;
    let a = 0;
    let b = Math.max(0, len - 1);
    while (a < b) {
      const mid = (a + b) >> 1;
      const r = this.rectAt(el, mid);
      if (r && pred(r)) b = mid;
      else a = mid + 1;
    }
    return { blockId: el.getAttribute("data-lore-block")!, offset: a };
  }

  private charRect(loc: Locator): DOMRect | null {
    const el = this.p.blockEl(loc.blockId);
    if (!el) return null;
    const len = mapped(el).length;
    return this.rectAt(el, Math.min(loc.offset, Math.max(0, len - 1)));
  }

  /**
   * The rectangle of the character at an offset; collapsed whitespace has none, so the nearest following
   * (then preceding) character stands in, and an empty block uses its element's last box.
   */
  private rectAt(el: Element, offset: number): DOMRect | null {
    const m = mapped(el);
    if (!m.length) return lastBox(el);
    for (const k of [0, 1, 2, 3, 4, 5, 6, 7, -1, -2, -3]) {
      const o = offset + k;
      if (o < 0 || o >= m.length) continue;
      const p = domPoint(el, o, "start");
      if (p.node.nodeType !== 3) continue;
      const t = p.node as Text;
      this.range.setStart(t, p.offset);
      this.range.setEnd(t, Math.min(t.data.length, p.offset + 1));
      for (const r of this.range.getClientRects()) if (r.width || r.height) return r;
    }
    return lastBox(el);
  }

  /** The left edge of the column holding an x position, for margin markers. */
  columnLeft(x: number): number {
    const left = this.p.content.getBoundingClientRect().left;
    if (this.mode !== "paged" || !this.period) return left;
    const i = Math.floor((x - left + this.margin) / this.period);
    return left + Math.max(0, i) * this.period;
  }
}

function lastBox(el: Element): DOMRect | null {
  const rects = el.getClientRects();
  for (let i = rects.length - 1; i >= 0; i--) if (rects[i]!.width || rects[i]!.height) return rects[i]!;
  return null;
}

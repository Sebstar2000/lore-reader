// SPDX-License-Identifier: AGPL-3.0-only
// When the reader offers "Mark as read up to here?" (SYNC-24, SO2). The checkpoint found the first version
// too eager: it asked the moment a jump landed past the frontier, including a quick scroll in scroll mode.
// Now an offer waits until the reader is actually reading ahead:
//
// - a jump only starts watching when it lands in a later section than the frontier's (a fling or a search
//   hit inside the chapter being read never asks); sustained reading past the frontier (the server applied
//   spans that did not advance it) starts watching too;
// - the offer appears once the reader has moved a few screens forward there, or stayed there a while, and
//   is still past the frontier. A screen counts once the page on screen starts at or after the end of the
//   one that started the count: one page turn in paged mode, a whole viewport of scrolling in scroll mode
//   (small scrolls add up, they do not each count). Going back behind the frontier cancels; another jump
//   starts over, waiting time included;
// - it asks at most once per section, and never when the reader chose "Don't ask again". The footer's
//   "Mark as read up to here" stays available either way.
//
// Pure apart from the timer, so it is tested without a browser.
import type { Locator } from "@lore/api";
import type { PositionReport } from "@lore/engine";

export interface OfferDeps {
  /** Whether the reader still wants offers ("Don't ask again" turns this off). */
  enabled: () => boolean;
  /** Whether a position is past the frontier by more than the tolerance. */
  ahead: (r: PositionReport) => boolean;
  /** The section index of the frontier, and of a section (reading order). */
  frontierSection: () => number;
  sectionIndex: (sectionId: string) => number;
  /** Reading order of a point. */
  order: (l: Locator) => number;
  /** Show the offer for where the reader is now. */
  show: (r: PositionReport) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export class MarkReadOffer {
  /** Screens moved forward past the frontier before offering. */
  static readonly turns = 3;
  /** Or this long spent past the frontier. */
  static readonly dwellMs = 45_000;

  /** Screens counted so far, and where the next one is reached (the end of the last counted screen). */
  private watching: { turns: number; next: number; timer: unknown } | null = null;
  private latest: PositionReport | null = null;
  private readonly asked = new Set<string>();
  private readonly d: OfferDeps;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(d: OfferDeps) {
    this.d = d;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  /** Every position report from the engine. */
  position(r: PositionReport): void {
    this.latest = r;
    if (!this.d.ahead(r)) {
      this.cancel();
      return;
    }
    if (r.movement === "jump") {
      // Somewhere new: any count or wait so far belonged to the place the reader left.
      this.cancel();
      if (r.pastFrontier && this.d.sectionIndex(r.sectionId) > this.d.frontierSection()) this.watch();
      return;
    }
    const w = this.watching;
    if (!w || r.movement !== "read") return;
    if (this.d.order(r.visibleRange.start) >= w.next) {
      w.turns++;
      w.next = this.d.order(r.visibleRange.end);
      if (w.turns >= MarkReadOffer.turns) this.fire();
    }
  }

  /** The server applied reading spans that did not move the frontier: the reader is reading ahead. */
  stalled(): void {
    if (this.latest && this.d.ahead(this.latest) && !this.watching) this.watch();
  }

  /** Stop watching (the reader answered, or the reader closed). */
  cancel(): void {
    if (this.watching) this.clearTimer(this.watching.timer);
    this.watching = null;
  }

  private watch(): void {
    if (!this.d.enabled() || !this.latest || this.asked.has(this.latest.sectionId)) return;
    const timer = this.setTimer(() => this.fire(), MarkReadOffer.dwellMs);
    this.watching = { turns: 0, next: this.d.order(this.latest.visibleRange.end), timer };
  }

  private fire(): void {
    const r = this.latest;
    this.cancel();
    if (!r || !this.d.enabled() || !this.d.ahead(r) || this.asked.has(r.sectionId)) return;
    this.asked.add(r.sectionId);
    this.d.show(r);
  }
}

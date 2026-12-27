// SPDX-License-Identifier: AGPL-3.0-only
// Whether the reader's place moved, for what is on screen beside the text (WEB-31, WEB-58, EXP-18). The server
// decides what may be said at a place; this only says when what it said is out of date, and when it must go
// before anything else happens: a card, a recap or an answer from later in the book must not stay beside an
// earlier page (B5).
import type { PositionReport } from "@lore/engine";

/** `back`: what was said there may be from later than here. `on`: it still holds, and there may be more. */
export type Moved = "back" | "on" | null;

export class PlaceWatch {
  /** The end of the page on screen, which is as far as the server goes when the reader turns back (BND-2). */
  private page: number | null = null;
  /** Passages looked at one after another from what is open, each a step the reader can go back over. */
  private looks = 0;
  private frontier: number | null = null;
  private pass: string | null = null;

  /**
   * The page on screen changed. Going to a passage from a card or an answer is a look at what it rests on, not
   * a turn back: what led there stays until the reader reads on from it or goes elsewhere. A page laid out
   * again is the same place.
   */
  turned(r: Pick<PositionReport, "movement" | "jumpSource">, end: number): Moved {
    const was = this.page;
    if (was !== null) {
      if (r.jumpSource === "citation") {
        this.looks += 1;
        return null;
      }
      const returned = r.jumpSource === "back" && this.looks > 0;
      if (returned) this.looks -= 1;
      if (returned || ["open", "restore", "reflow"].includes(r.movement)) {
        // The same place, though the page may end elsewhere now that it is laid out beside a panel.
        if (this.looks === 0) this.page = end;
        return null;
      }
    }
    this.looks = 0;
    this.page = end;
    return was === null || end === was ? null : end < was ? "back" : "on";
  }

  /** The server's reading state changed: how far the reader has read, and in which reading of the book. */
  read(frontier: number, pass: string): Moved {
    const was = { frontier: this.frontier, pass: this.pass };
    this.frontier = frontier;
    this.pass = pass;
    if (was.frontier === null || (was.frontier === frontier && was.pass === pass)) return null;
    return was.pass !== pass || frontier < was.frontier ? "back" : "on";
  }
}

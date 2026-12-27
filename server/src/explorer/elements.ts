// SPDX-License-Identifier: AGPL-3.0-only
// What every view of book knowledge is made of (explorer-views EXP-2 to EXP-5, EXP-14): statements read
// through the bounded data layer, each with the in-bounds places that say it, and none that would name
// something from later in the book. No model is called (EXP-3) and no genre is named (EXP-1): the facets
// say which facts are about someone and which snapshots describe them.
import { comparePoints, type Locator, type Point } from "@lore/api";
import type { BoundedData, Flags } from "../boundary/layer.ts";
import type { Boundary } from "../boundary/service.ts";
import type { Logger } from "../log/logger.ts";

export interface ElementCitation {
  start: Locator;
  end: Locator;
}

/** One statement about the book, with where the book says it. */
export interface Element {
  text: string;
  /** Never empty: a statement with nowhere to point is left out (EXP-4). */
  citations: ElementCitation[];
  /** Past the reader's place in an open book: "later in the book" (EXP-8). */
  later: boolean;
}

export interface ElementDeps {
  bounded: BoundedData;
  toLocator(bookId: string, p: Point, version: string): Locator | null;
  /** Fact types that say something about the entities they name, for "about this" lists. */
  aboutTypes(): string[];
  /** Snapshot kinds the book speaks from: about the book itself, and about one entity. */
  snapshotKinds(): { book: string[]; named: string[] };
  log: Logger;
}

interface Source {
  bookId: string;
  contentVersion: string;
  stamp: Point;
  citations: { start: Point; end: Point }[];
  flags: Flags;
  item: { id: string; text: string };
}

/** Makes elements for one request: one boundary, one screen. */
export class Elements {
  private readonly d: ElementDeps;
  readonly boundary: Boundary;
  private readonly screen: ReturnType<BoundedData["screen"]>;

  constructor(d: ElementDeps, boundary: Boundary) {
    this.d = d;
    this.boundary = boundary;
    this.screen = d.bounded.screen(boundary);
  }

  /** The element for a served item, or null when it cites nothing or names what is still to come (EXP-14). */
  of(x: Source): Element | null {
    const text = x.item.text.trim();
    const citations = x.citations.flatMap((c) => {
      const start = this.d.toLocator(x.bookId, c.start, x.contentVersion);
      const end = this.d.toLocator(x.bookId, c.end, x.contentVersion);
      return start && end ? [{ start, end }] : [];
    });
    if (!text || citations.length === 0) return null;
    if (this.screen) {
      const s = this.screen();
      const held = s.push(text).hit ?? s.end().hit;
      if (held) {
        // The id only: the text could be the very thing withheld.
        this.d.log.warn("view element withheld", { code: "view.withheld", item: x.item.id });
        return null;
      }
    }
    return { text, citations, later: x.flags.forward };
  }

  /** The latest statements about an entity, or about anyone since a place, in reading order. */
  facts(q: { entityId?: string; after?: Point | null; count: number }): Element[] {
    const types = this.d.aboutTypes();
    if (types.length === 0) return [];
    const out: Element[] = [];
    const found = this.d.bounded
      .facts(this.boundary, { types, ...(q.entityId ? { entityIds: [q.entityId] } : {}) })
      .filter((f) => !f.flags.outside && !f.flags.hindsight)
      .filter((f) => !q.after || comparePoints(f.stamp, q.after) > 0)
      .sort((a, b) => comparePoints(b.stamp, a.stamp) || (a.item.id < b.item.id ? -1 : 1));
    for (const f of found) {
      if (out.length >= q.count) break;
      const e = this.of(f);
      if (e && !out.some((o) => o.text === e.text)) out.push(e);
    }
    return out.reverse();
  }

  /** The latest snapshot about a subject, of the kinds given, with the place it was written for. */
  latest(kinds: readonly string[], subjectId: string): { element: Element; asOf: Point } | null {
    const all = kinds
      .flatMap((k) => this.d.bounded.snapshot(this.boundary, k, subjectId))
      .sort((a, b) => comparePoints(b.stamp, a.stamp));
    for (const s of all) {
      const element = this.of(s);
      if (element) return { element, asOf: s.stamp };
    }
    return null;
  }
}

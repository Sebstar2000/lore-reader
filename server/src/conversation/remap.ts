// SPDX-License-Identifier: AGPL-3.0-only
// Carrying turns to a book's new content version (conversation §7, LIB-45). A turn's `boundaryAt` stamp
// rounds up, so a turn never becomes visible earlier than it was; a stamp that cannot be carried keeps
// the turn collapsed (its content version is left as it was, which no Boundary contains). Selections
// and citations are text the reader saw, so they are found again by their text and context with the
// notebook's anchor remapper (LIB-44): rounding each end on its own could stretch a deleted passage over
// the text around it. One that cannot be found is marked orphaned and kept, never dropped (P3).
import type { Point } from "@lore/api";
import type { BoundaryStamp } from "../boundary/layer.ts";
import type { ConversationStore, Selection, TurnCitation } from "./store.ts";

export interface Remapper {
  remapPoint(bookId: string, from: string, to: string, point: Point, direction: "down" | "up"): Point | undefined;
  /** A range found again by its text and context in the new version, or undefined when it is gone. */
  remapRange(
    bookId: string,
    from: string,
    to: string,
    range: { start: Point; end: Point },
  ): { start: Point; end: Point } | undefined;
}

export function remapConversations(d: {
  store: ConversationStore;
  text: Remapper;
  bookId: string;
  from: string;
  to: string;
}): number {
  const { store, text, bookId, from, to } = d;
  const carry = (p: Point, dir: "down" | "up"): Point | undefined => {
    try {
      return text.remapPoint(bookId, from, to, p, dir);
    } catch {
      return undefined;
    }
  };
  const find = (r: { start: Point; end: Point }): { start: Point; end: Point } | undefined => {
    try {
      return text.remapRange(bookId, from, to, r);
    } catch {
      return undefined;
    }
  };
  let changed = 0;
  for (const t of store.turnsForBook(bookId)) {
    let touched = false;
    const stamps: BoundaryStamp[] = t.boundaryAt.map((s) => {
      if (s.bookId !== bookId || s.contentVersion !== from) return s;
      touched = true;
      if (!s.point) return { ...s, contentVersion: to };
      const p = carry(s.point, "up");
      return p ? { ...s, contentVersion: to, point: p } : s;
    });
    let selection: Selection | null = t.selection;
    if (selection && selection.bookId === bookId && selection.contentVersion === from) {
      touched = true;
      const r = find(selection);
      selection = r ? { ...selection, contentVersion: to, ...r } : { ...selection, orphaned: true };
    }
    const citations: TurnCitation[] = t.citations.map((c) => {
      if (c.bookId !== bookId || c.contentVersion !== from) return c;
      touched = true;
      const r = find(c);
      return r ? { ...c, contentVersion: to, ...r } : { ...c, orphaned: true };
    });
    if (!touched) continue;
    store.rewriteAnchors(t.id, { boundaryAt: stamps, selection, citations });
    changed++;
  }
  return changed;
}

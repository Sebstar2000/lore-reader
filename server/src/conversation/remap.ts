// SPDX-License-Identifier: AGPL-3.0-only
// Carrying turns to a book's new content version (conversation §7, LIB-45). A turn's `boundaryAt` stamp
// rounds up, so a turn never becomes visible earlier than it was; a stamp that cannot be carried keeps
// the turn collapsed (its content version is left as it was, which no Boundary contains). Selections
// and citations carry their ranges (start down, end up); one that cannot be carried is marked orphaned
// and kept, never dropped (P3).
import type { Point } from "@lore/api";
import type { BoundaryStamp } from "../boundary/layer.ts";
import type { ConversationStore, Selection, TurnCitation } from "./store.ts";

export interface Remapper {
  remapPoint(bookId: string, from: string, to: string, point: Point, direction: "down" | "up"): Point | undefined;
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
      const a = carry(selection.start, "down");
      const b = carry(selection.end, "up");
      selection = a && b ? { ...selection, contentVersion: to, start: a, end: b } : { ...selection, orphaned: true };
    }
    const citations: TurnCitation[] = t.citations.map((c) => {
      if (c.bookId !== bookId || c.contentVersion !== from) return c;
      touched = true;
      const a = carry(c.start, "down");
      const b = carry(c.end, "up");
      return a && b ? { ...c, contentVersion: to, start: a, end: b } : { ...c, orphaned: true };
    });
    if (!touched) continue;
    store.rewriteAnchors(t.id, { boundaryAt: stamps, selection, citations });
    changed++;
  }
  return changed;
}

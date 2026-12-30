// SPDX-License-Identifier: AGPL-3.0-only
// "Who is this?" and "Where was I?" in the browser (EXP-18, WEB-58): what the server has already worked out
// about the book so far. The client sends the selected words and the page on screen, never a boundary, and
// neither request calls a model.
import type { Locator } from "@lore/api";
import type { Problem } from "#lib/types.ts";
import { formatRange, type Visible } from "../conversation/client.ts";

export interface Range {
  start: Locator;
  end: Locator;
}

export interface ViewElement {
  text: string;
  citations: Range[];
  /** Past the reader's place in an open book (EXP-8). */
  later: boolean;
}

export interface WhoCard {
  entityId: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: ViewElement | null;
  facts: ViewElement[];
  voiceId: string | null;
}

export interface Who {
  label: string;
  matches: WhoCard[];
}

export interface Recap {
  label: string;
  summary: ViewElement | null;
  since: ViewElement[];
  notes: { id: string; kind: "highlight" | "note"; quote: string; note: string | null; range: Range }[];
}

export type Answer<T> = { ok: true; data: T } | { ok: false; problem: Problem };

async function ask<T>(path: string, init: RequestInit): Promise<Answer<T>> {
  try {
    const res = await fetch(path, { credentials: "same-origin", ...init });
    const body: unknown = await res.json();
    return res.ok ? { ok: true, data: body as T } : { ok: false, problem: body as Problem };
  } catch {
    return { ok: false, problem: { code: "server.unavailable", title: "", status: 0 } };
  }
}

export const whoIs = (bookId: string, text: string, visible: Visible | null): Promise<Answer<Who>> =>
  ask(`/api/v1/books/${encodeURIComponent(bookId)}/who-is`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ text, ...(visible ? { position: visible } : {}) }),
  });

export function getRecap(bookId: string, visible: Visible | null): Promise<Answer<Recap>> {
  const q = visible
    ? `?${new URLSearchParams({ version: visible.contentVersion, range: formatRange(visible.range) })}`
    : "";
  return ask(`/api/v1/books/${encodeURIComponent(bookId)}/recap${q}`, { headers: { accept: "application/json" } });
}

/** Selections longer than this are passages, not names: "Who is this?" is not offered for them. */
export const NAME_LENGTH = 80;

export const looksLikeName = (text: string): boolean => {
  const t = text.trim();
  return t.length > 0 && t.length <= NAME_LENGTH && !/[\n\r]/.test(t);
};

/** "Explain this" is for a word, a phrase or about a sentence (CONV-47); the server holds to the same rule. */
export const EXPLAIN_LENGTH = 300;

/** Words inside one paragraph, by the book's own blocks: a line break in a poem's one block is still one. */
export const explainable = (s: { text: string; range: { start: Locator; end: Locator } }): boolean => {
  const n = s.text.trim().length;
  return n > 0 && n <= EXPLAIN_LENGTH && s.range.start.blockId === s.range.end.blockId;
};

export const emptyRecap = (r: Recap): boolean => !r.summary && r.since.length === 0 && r.notes.length === 0;

/** Whether to offer the recap: the reader was last in the book at least `days` ago; 0 turns the offer off. */
export function recapDue(lastReadAt: string | null, days: number, now: number): boolean {
  if (!lastReadAt || !(days > 0)) return false;
  const last = Date.parse(lastReadAt);
  return Number.isFinite(last) && now - last >= days * 86_400_000;
}

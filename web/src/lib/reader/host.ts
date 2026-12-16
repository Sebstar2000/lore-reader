// SPDX-License-Identifier: AGPL-3.0-only
// The web host side of the engine API (web-app §6.2): loaders that fetch canonical text and assets from the
// public API (WEB-1) and hand them to the engine, which has no network access (ENG-2), and the reader
// state the host owns: the local reader point, the boundary for search, and which sections are reached.
import type { EngineManifest, HostLoaders, Locator, PositionReport, ReaderContext, SectionPayload } from "@lore/engine";
import { FONT_URLS } from "./font-files.ts";

export type Policy = "progressive" | "per-unit" | "open";

/** The parts of the text manifest the reader uses (GET /api/v1/books/{id}/text). */
export interface TextManifest extends EngineManifest {
  bookId: string;
  units: { id: string; kind: string; label: string | null; startSeq: number; endSeq: number }[];
}

const enc = encodeURIComponent;

/**
 * Loaders over the public API. Sections arrive as data (the page's policy allows no `blob:` connections),
 * images as blob URLs, fonts as bytes from the app's own origin. Blob URLs are revoked on `dispose`.
 */
export function apiLoaders(bookId: string, contentVersion: string): HostLoaders & { dispose(): void } {
  const urls: string[] = [];
  const get = async (path: string): Promise<Response> => {
    const res = await fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`${res.status}`);
    return res;
  };
  return {
    async loadSection(sectionId) {
      const res = await get(
        `/api/v1/books/${enc(bookId)}/text/sections/${enc(sectionId)}?version=${enc(contentVersion)}`,
      );
      return (await res.json()) as SectionPayload;
    },
    async loadAsset(assetId) {
      const res = await fetch(`/api/v1/books/${enc(bookId)}/assets/${enc(assetId)}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      urls.push(url);
      return url;
    },
    async loadFont(key) {
      const url = FONT_URLS[key];
      if (!url) throw new Error("not bundled");
      return (await fetch(url)).arrayBuffer();
    },
    dispose() {
      for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    },
  };
}

/** A position in the book's joined text, for ordering locators (blocks in seq order). */
export type Order = (loc: Locator) => number;

/**
 * The reader's local point until the sync protocol keeps reading state on the server (M08). The frontier starts
 * at the start of the book, moves with in-order reading spans (a page turn that starts at or before it,
 * SYNC-23), and moves to a jump target only when the reader answers "Mark as read up to here?" (WEB-24,
 * SYNC-24, B6). The tolerance is the page on screen: a turn from the page holding the frontier starts at or
 * before it. Kept in memory only (WEB-3, WEB-I4).
 */
export class ReaderPoint {
  frontier: Locator;
  private readonly order: Order;

  constructor(start: Locator, order: Order) {
    this.frontier = start;
    this.order = order;
  }

  /** Moves the frontier for a report; returns true when it moved. Only in-order reading spans move it. */
  advance(report: PositionReport): boolean {
    const span = report.readingSpan;
    if (!span) return false;
    if (this.order(span.start) > this.order(this.frontier)) return false;
    if (this.order(span.end) <= this.order(this.frontier)) return false;
    this.frontier = span.end;
    return true;
  }

  markReadTo(loc: Locator): void {
    if (this.order(loc) > this.order(this.frontier)) this.frontier = loc;
  }

  /**
   * The reader point (BND-2, glossary): the end of the page on screen when the page starts at or before the
   * frontier (reading it, or gone back to re-read), otherwise the frontier (jumped ahead).
   */
  readerPoint(visible: PositionReport["visibleRange"] | undefined): Locator {
    if (!visible) return this.frontier;
    return this.order(visible.start) <= this.order(this.frontier) ? visible.end : this.frontier;
  }

  /**
   * The context while reading. The marker shows only when the reader has jumped ahead of their frontier, at
   * the frontier; on the pages they are reading or re-reading it would only mark the page end.
   */
  context(policy: Policy, visible: PositionReport["visibleRange"] | undefined): ReaderContext {
    const ahead = visible && this.order(visible.start) > this.order(this.frontier);
    return ahead ? { policy, frontier: this.frontier, boundary: this.frontier } : { policy, frontier: this.frontier };
  }

  /**
   * The context for a search, bounded at the reader point (BND-2, D-ENG-5). Under a per-unit policy the
   * boundary is the end of the unit holding the reader point (B2); `unitEnd` gives it.
   */
  searchContext(
    policy: Policy,
    visible: PositionReport["visibleRange"] | undefined,
    unitEnd?: (at: Locator) => Locator | undefined,
  ): ReaderContext {
    const at = this.readerPoint(visible);
    const boundary = (policy === "per-unit" && unitEnd?.(at)) || at;
    return { policy, frontier: this.frontier, boundary };
  }
}

/** Parses `?at={blockId}.{offset}` (web-app §6.1). */
export function parseAt(value: string | null): Locator | undefined {
  if (!value) return undefined;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const offset = Number(value.slice(dot + 1));
  if (!Number.isInteger(offset) || offset < 0) return undefined;
  return { blockId: value.slice(0, dot), offset };
}

export function formatAt(loc: Locator): string {
  return `${loc.blockId}.${loc.offset}`;
}

/**
 * How a section is named in the contents, running head, search results and announcements (WEB-21): by
 * title, or by number only when "hide chapter titles I have not reached" is on and the reader has not
 * reached it. Titles are public structure; nothing extracted is ever shown.
 */
export function sectionLabel(
  section: { title?: string | null; ordinal: number },
  number: number,
  reached: boolean,
  hideUnreached: boolean,
  untitled: (n: number) => string,
): string {
  if (!section.title || (hideUnreached && !reached)) return untitled(number);
  return section.title;
}

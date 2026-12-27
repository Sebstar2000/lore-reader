// SPDX-License-Identifier: AGPL-3.0-only
// The web host side of the engine API (web-app §6.2): loaders that fetch canonical text and assets from the
// public API (WEB-1) and hand them to the engine, which has no network access (ENG-2), and the reader
// state the host owns: the local reader point, the boundary for search, and which sections are reached.
import type { EngineManifest, HostLoaders, Locator, PositionReport, ReaderContext, SectionPayload } from "@lore/engine";
import type { SeqRange } from "@lore/api";
import { FONT_URLS } from "./font-files.ts";

export type Policy = "progressive" | "per-unit" | "open";

/** The parts of the text manifest the reader uses (GET /api/v1/books/{id}/text). */
export interface TextManifest extends EngineManifest {
  bookId: string;
  sections: (EngineManifest["sections"][number] & { firstSeq: number; lastSeq: number; unitIds?: string[] })[];
  /** A unit that is a whole section (an essay) carries the section's title. */
  units: { id: string; kind: string; label: string | null; title?: string | null; startSeq: number; endSeq: number }[];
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
 * The reader's point (BND-2) as the reader shows it. The server computes the frontier from reading reports
 * (M08, B1) and the reader sets it from every state the server returns; until an answer arrives the point
 * runs ahead locally by the same rule, an in-order span that starts at or before it (SYNC-23), so the
 * boundary marker and hidden titles follow the reading without waiting. Kept in memory only (WEB-I4).
 */
export class ReaderPoint {
  frontier: Locator;
  /** The start of the book's counting text, where a reader who has read nothing stands (B6). */
  readonly start: Locator;
  private readonly order: Order;

  constructor(start: Locator, order: Order) {
    this.frontier = start;
    this.start = start;
    this.order = order;
  }

  /**
   * Moves the frontier for a report; returns true when it moved. Only reading spans that start in reach move
   * it, and only from reading (read-aloud reports its own spans): assistive movement is a jump, as the server counts it (B6).
   */
  advance(report: PositionReport): boolean {
    const span = report.readingSpan;
    if (!span || report.movement !== "read") return false;
    return this.advanceSpan(span.start, span.end);
  }

  /** The same rule for a span read aloud (AUD-44). */
  advanceSpan(from: Locator, to: Locator): boolean {
    if (this.order(from) > this.order(this.frontier)) return false;
    if (this.order(to) <= this.order(this.frontier)) return false;
    this.frontier = to;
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
   * units in bounds travel with it (ENG-38, BND-3): `eligible` is the reached units' ranges and the unit of
   * the stored position, from `eligibleUnitRanges`, exactly as the server counts them. The reader point
   * bounds only the text outside units; it never opens a unit.
   */
  searchContext(
    policy: Policy,
    visible: PositionReport["visibleRange"] | undefined,
    eligible?: SeqRange[],
  ): ReaderContext {
    const boundary = this.readerPoint(visible);
    return policy === "per-unit" && eligible
      ? { policy, frontier: this.frontier, boundary, eligible }
      : { policy, frontier: this.frontier, boundary };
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

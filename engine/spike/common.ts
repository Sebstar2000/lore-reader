// SPDX-License-Identifier: MPL-2.0
// Shared by the D13 spike adapters: a fixture book, the engine's own generated DOM per section serialised as
// XHTML (the form both EPUB-oriented bases load), and the measurements every adapter is scored on.
import type { Block } from "@lore/api";
import { DEFAULT_HINTS } from "../src/hints.ts";
import { newRegistry, renderSection } from "../src/render.ts";
import { BASE_CSS, themeCss } from "../src/styles.ts";
import type { ManifestSection } from "../src/types.ts";

export interface Book {
  id: string;
  contentVersion: string;
  sections: ManifestSection[];
  blocks: Block[];
}

export function sectionBlocks(book: Book, id: string): Block[] {
  return book.blocks.filter((b) => b.sectionId === id);
}

/** One section as a standalone XHTML document built from the engine's generated DOM (D-ENG-1). */
export function sectionXhtml(book: Book, section: ManifestSection): string {
  const doc = document.implementation.createHTMLDocument("");
  const el = renderSection(doc, section, sectionBlocks(book, section.id), DEFAULT_HINTS, newRegistry(), new Set());
  const body = new XMLSerializer().serializeToString(el);
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" data-lore-theme="light" lang="en"><head><title>${section.id}</title>
<style><![CDATA[${themeCss()}\n${BASE_CSS}\n.lore-root{max-width:none;padding:0}]]></style></head>
<body><div class="lore-root"><main class="lore-content">${body}</main></div></body></html>`;
}

/** What every adapter offers the measuring script. */
export interface SpikeAdapter {
  name: string;
  next(): Promise<boolean>;
  /** The documents of the frames that hold text, and the visible reading area in top-window coordinates. */
  frames(): { doc: Document; frame: HTMLIFrameElement }[];
  area(): DOMRect;
  /** Paints n highlights through the base's own decoration API; resolves when painted. */
  highlight(n: number): Promise<void>;
}

export const twoFrames = (): Promise<void> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/**
 * Pagination quality on the visible page: line boxes cut by the edges of the reading area (a line that is
 * partly visible), and headings or speaker labels left at the foot of a page with what follows them
 * on the next.
 */
export function pageQuality(a: SpikeAdapter): {
  lines: number;
  clipped: number;
  stranded: number;
  visibleText: number;
} {
  const area = a.area();
  let lines = 0;
  let clipped = 0;
  let stranded = 0;
  let visibleText = 0;
  for (const { doc, frame } of a.frames()) {
    const off = frame.getBoundingClientRect();
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent?.trim()) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        const x0 = r.left + off.left;
        const x1 = r.right + off.left;
        const y0 = r.top + off.top;
        const y1 = r.bottom + off.top;
        const inX = x1 > area.left + 1 && x0 < area.right - 1;
        const inY = y1 > area.top + 1 && y0 < area.bottom - 1;
        if (!inX || !inY) continue;
        lines++;
        visibleText += r.width;
        // Line boxes, not glyph overhang: allow 2px.
        if (y0 < area.top - 2 || y1 > area.bottom + 2 || x0 < area.left - 2 || x1 > area.right + 2) clipped++;
      }
    }
    for (const h of doc.querySelectorAll("h1,h2,h3,h4,h5,h6,.lore-speaker")) {
      const r = h.getBoundingClientRect();
      const next = h.nextElementSibling ?? h.parentElement?.nextElementSibling;
      if (!next) continue;
      const nr = next.getBoundingClientRect();
      const visible = (x: DOMRect): boolean =>
        x.right + off.left > area.left &&
        x.left + off.left < area.right &&
        x.bottom + off.top > area.top &&
        x.top + off.top < area.bottom;
      if (visible(r) && !visible(nr)) stranded++;
    }
  }
  return { lines, clipped, stranded, visibleText: Math.round(visibleText) };
}

/** Elements in a document including open shadow roots (decorators draw into shadow DOM). */
export function deepCount(root: Document | ShadowRoot | Element): number {
  let n = 0;
  for (const el of root.querySelectorAll("*")) {
    n++;
    if (el.shadowRoot) n += deepCount(el.shadowRoot);
  }
  return n;
}

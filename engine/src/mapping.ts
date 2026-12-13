// SPDX-License-Identifier: MPL-2.0
// The offset mapping between locators and the DOM (ENG-I1, ENG-I2). A block's mapped text nodes are the
// text nodes under its element that are not under a `data-lore-display` element; their concatenation is
// the block's text. Content is never mutated after rendering (ENG-I3), so the mapping is cached per block.
import type { Locator, TextRange } from "@lore/api";
import { BLOCK_ATTR, DISPLAY_ATTR } from "./render.ts";

interface Mapped {
  nodes: Text[];
  /** Offset in the block's text where each node starts. */
  starts: number[];
  length: number;
}

const cache = new WeakMap<Element, Mapped>();

export function mapped(blockEl: Element): Mapped {
  let m = cache.get(blockEl);
  if (m) return m;
  const doc = blockEl.ownerDocument;
  const walker = doc.createTreeWalker(blockEl, 4 /* NodeFilter.SHOW_TEXT */, {
    acceptNode: (n) => (n.parentElement?.closest(`[${DISPLAY_ATTR}]`) ? 2 /* FILTER_REJECT */ : 1 /* FILTER_ACCEPT */),
  });
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    nodes.push(t);
    starts.push(length);
    length += t.data.length;
  }
  m = { nodes, starts, length };
  cache.set(blockEl, m);
  return m;
}

/** The text the engine renders for a block, as the mapping sees it (ENG-I2). */
export function renderedText(blockEl: Element): string {
  return mapped(blockEl)
    .nodes.map((n) => n.data)
    .join("");
}

/**
 * A DOM point for an offset into a block. At a boundary between two text nodes, `end` bias keeps the point
 * in the earlier node and `start` bias moves it into the later one, so a range never starts or ends in a
 * node it does not cover.
 */
export function domPoint(blockEl: Element, offset: number, bias: "start" | "end"): { node: Node; offset: number } {
  const m = mapped(blockEl);
  if (!m.nodes.length) return { node: blockEl, offset: 0 };
  for (let i = 0; i < m.nodes.length; i++) {
    const start = m.starts[i]!;
    const end = start + m.nodes[i]!.data.length;
    const last = i === m.nodes.length - 1;
    if (offset < end || (offset === end && (bias === "end" || last))) {
      return { node: m.nodes[i]!, offset: Math.max(0, offset - start) };
    }
  }
  const last = m.nodes.at(-1)!;
  return { node: last, offset: last.data.length };
}

/** The offset into a block of a DOM point inside (or at the edges of) its element. */
export function blockOffset(blockEl: Element, node: Node, offset: number): number {
  const m = mapped(blockEl);
  const doc = blockEl.ownerDocument;
  const at = doc.createRange();
  at.setStart(node, offset);
  let total = 0;
  for (let i = 0; i < m.nodes.length; i++) {
    const t = m.nodes[i]!;
    if (t === node) return total + Math.min(offset, t.data.length);
    // Is the start of this text node at or after the point? Then the point is before it.
    if (at.comparePoint(t, 0) >= 0) return total;
    total += t.data.length;
  }
  return total;
}

/**
 * Converts a DOM point anywhere in the content to a locator. A point inside a block maps into it; a point
 * between blocks maps to the start of the next block (`start` bias) or the end of the previous one (`end`).
 */
export function toLocator(
  root: Element,
  node: Node,
  offset: number,
  bias: "start" | "end",
): Locator | null {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const block = el?.closest(`[${BLOCK_ATTR}]`);
  if (block && root.contains(block)) {
    return { blockId: block.getAttribute(BLOCK_ATTR)!, offset: blockOffset(block, node, offset) };
  }
  const doc = root.ownerDocument;
  const at = doc.createRange();
  at.setStart(node, offset);
  const blocks = [...root.querySelectorAll(`[${BLOCK_ATTR}]`)];
  // First block whose start is at or after the point.
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at.comparePoint(blocks[mid]!, 0) >= 0) hi = mid;
    else lo = mid + 1;
  }
  if (bias === "start") {
    const next = blocks[lo];
    return next ? { blockId: next.getAttribute(BLOCK_ATTR)!, offset: 0 } : null;
  }
  const prev = blocks[lo - 1];
  return prev ? { blockId: prev.getAttribute(BLOCK_ATTR)!, offset: mapped(prev).length } : null;
}

/** A DOM range for a text range; the caller has checked both locators. */
export function toDomRange(doc: Document, startEl: Element, endEl: Element, r: TextRange): Range {
  const s = domPoint(startEl, r.start.offset, "start");
  const e = domPoint(endEl, r.end.offset, "end");
  const range = doc.createRange();
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset);
  return range;
}

/**
 * The mapped text a text range covers, as pieces of text nodes in document order. Decorations paint these
 * pieces, never the whole range, so display-only nodes (line numbers, page labels) inside a range are not
 * painted and nothing inside the content changes (ENG-I3).
 */
export function segments(
  blocksInOrder: Element[],
  r: TextRange,
): { node: Text; start: number; end: number }[] {
  const out: { node: Text; start: number; end: number }[] = [];
  let inside = false;
  for (const el of blocksInOrder) {
    const id = el.getAttribute(BLOCK_ATTR);
    if (id === r.start.blockId) inside = true;
    if (!inside) continue;
    const m = mapped(el);
    const from = id === r.start.blockId ? r.start.offset : 0;
    const to = id === r.end.blockId ? r.end.offset : m.length;
    m.nodes.forEach((n, i) => {
      const a = Math.max(from - m.starts[i]!, 0);
      const b = Math.min(to - m.starts[i]!, n.data.length);
      if (b > a) out.push({ node: n, start: a, end: b });
    });
    if (id === r.end.blockId) break;
  }
  return out;
}

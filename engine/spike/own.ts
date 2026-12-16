// SPDX-License-Identifier: MPL-2.0
// Option 3, own engine: the M06 engine's frame paged with CSS multi-column, the way the web reader (M07)
// would page it. A prototype for measurement only.
import { createEngine } from "../src/index.ts";
import { type Book, sectionBlocks, type SpikeAdapter, twoFrames } from "./common.ts";

export async function openOwn(container: HTMLElement, book: Book): Promise<SpikeAdapter> {
  const engine = createEngine(container, { painter: "auto", warn: () => {} });
  await engine.open({
    manifest: { contentVersion: book.contentVersion, sections: book.sections },
    loaders: {
      loadSection: async (id) => ({
        contentVersion: book.contentVersion,
        section: { id },
        blocks: sectionBlocks(book, id),
      }),
      loadAsset: async () => {
        throw new Error("no assets");
      },
    },
  });
  const frame = container.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  const w = container.clientWidth;
  const m = Math.round(Math.min(48, w * 0.06));
  const style = doc.createElement("style");
  style.textContent = `html{height:100%;overflow:hidden}
body{margin:0 ${m}px;height:100vh;box-sizing:border-box;padding:28px 0;column-width:${w - 2 * m}px;column-gap:${2 * m}px;column-fill:auto;}
.lore-root{max-width:none;padding:0;margin:0}
.lore-content :is(p,.lore-line,figure,.lore-separator){orphans:2;widows:2}
.lore-section{break-before:column;margin:0}`;
  doc.head.append(style);
  await twoFrames();
  const scroller = doc.scrollingElement!;
  return {
    name: "own",
    async next() {
      const before = scroller.scrollLeft;
      scroller.scrollLeft = before + w;
      await twoFrames();
      return scroller.scrollLeft > before;
    },
    frames: () => [{ doc, frame }],
    area: () => {
      const r = container.getBoundingClientRect();
      return new DOMRect(r.left + m, r.top + 28, r.width - 2 * m, r.height - 56);
    },
    async highlight(n) {
      const first = scroller.scrollLeft;
      // Text on the current page: blocks whose first rect is in view.
      const ids: { id: string; len: number }[] = [];
      for (const el of doc.querySelectorAll("[data-lore-block]")) {
        const r = el.getBoundingClientRect();
        if (r.right > 0 && r.left < w && (el.textContent?.length ?? 0) > 10) {
          ids.push({ id: el.getAttribute("data-lore-block")!, len: el.textContent!.length });
        }
      }
      const items = Array.from({ length: n }, (_, i) => {
        const b = ids[i % ids.length]!;
        const a = (i * 7) % Math.max(1, b.len - 6);
        return {
          id: `h${i}`,
          range: { start: { blockId: b.id, offset: a }, end: { blockId: b.id, offset: a + 5 } },
          style: "yellow",
        };
      });
      await engine.decorate("highlight", items);
      await twoFrames();
      void first;
    },
  };
}

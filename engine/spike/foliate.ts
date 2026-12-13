// SPDX-License-Identifier: MPL-2.0
// Option 2, foliate-js: its paginator custom element over the engine's generated XHTML, with its overlayer
// for highlights.
import "foliate-js/paginator.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { type Book, sectionXhtml, type SpikeAdapter, twoFrames } from "./common.ts";

/** The parts of foliate-js's untyped paginator and overlayer the spike uses. */
interface Paginator extends HTMLElement {
  open(book: unknown): void;
  goTo(target: { index: number }): Promise<void>;
  next(): Promise<void>;
}
interface OverlayerLike {
  add(key: string, range: Range, draw: unknown, options: unknown): void;
}
type OverlayerEvent = CustomEvent<{ doc: Document; attach(o: OverlayerLike): void }>;

export async function openFoliate(container: HTMLElement, book: Book): Promise<SpikeAdapter> {
  const el = document.createElement("foliate-paginator") as Paginator;
  el.style.cssText = "display:block;width:100%;height:100%";
  container.append(el);
  let overlayer: OverlayerLike | null = null;
  let current: Document | null = null;
  // The paginator's shadow root is closed: reach its frame through the document it loads.
  el.addEventListener("create-overlayer", (event) => {
    const e = event as OverlayerEvent;
    overlayer = new Overlayer() as OverlayerLike;
    current = e.detail.doc;
    e.detail.attach(overlayer);
  });
  const frame = (): HTMLIFrameElement => current!.defaultView!.frameElement as HTMLIFrameElement;
  const sections = book.sections.map((s) => {
    let url: string | null = null;
    return {
      id: s.id,
      linear: "yes",
      size: 1000,
      load: async () =>
        (url = URL.createObjectURL(new Blob([sectionXhtml(book, s)], { type: "application/xhtml+xml" }))),
      unload: () => url && URL.revokeObjectURL(url),
    };
  });
  el.setAttribute("flow", "paginated");
  el.setAttribute("max-column-count", "1");
  el.setAttribute("margin", "28px");
  el.open({ dir: "ltr", sections, toc: [], metadata: {} });
  await el.goTo({ index: 0 });
  await twoFrames();
  return {
    name: "foliate-js",
    async next() {
      await el.next();
      await twoFrames();
      return true;
    },
    frames: () => [{ doc: current!, frame: frame() }],
    area: () => {
      // The visible page: the frame's box clipped to the paginator's scroll container (the frame's grandparent).
      const box = frame().parentElement!.parentElement!.getBoundingClientRect();
      const c = container.getBoundingClientRect();
      const left = Math.max(box.left, c.left);
      const top = Math.max(box.top, c.top);
      return new DOMRect(left, top, Math.min(box.right, c.right) - left, Math.min(box.bottom, c.bottom) - top);
    },
    async highlight(n) {
      const doc = current!;
      const texts = [...doc.querySelectorAll("[data-lore-block]")]
        .map((b) => b.firstChild)
        .filter((t): t is Text => !!t && t.nodeType === 3 && t.data.length > 10);
      for (let i = 0; i < n; i++) {
        const t = texts[i % texts.length]!;
        const a = (i * 7) % (t.data.length - 6);
        const r = doc.createRange();
        r.setStart(t, a);
        r.setEnd(t, a + 5);
        overlayer!.add(`h${i}`, r, Overlayer.highlight, { color: "#fde68a" });
      }
      // The overlayer draws synchronously on add, into its own SVG beside the frame.
      await twoFrames();
    },
  };
}

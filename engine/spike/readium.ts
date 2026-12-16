// SPDX-License-Identifier: MPL-2.0
// Option 1, Readium ts-toolkit: EpubNavigator with readium-css over the engine's generated XHTML, served
// from memory through a fetch-compatible client, with Readium's decorator for highlights.
import { EpubNavigator } from "@readium/navigator";
import { HttpFetcher, Locator, LocatorLocations, LocatorText, Manifest, Publication } from "@readium/shared";
import { type Book, deepCount, sectionBlocks, sectionXhtml, type SpikeAdapter, twoFrames } from "./common.ts";

export async function openReadium(container: HTMLElement, book: Book): Promise<SpikeAdapter> {
  const base = "https://publication.invalid/";
  const files = new Map<string, string>();
  const readingOrder = book.sections.map((s, i) => {
    files.set(`s${i}.xhtml`, sectionXhtml(book, s));
    return { href: `s${i}.xhtml`, type: "application/xhtml+xml", title: s.title ?? undefined };
  });
  const fetcher = new HttpFetcher(async (input: RequestInfo | URL) => {
    const name = String(input instanceof Request ? input.url : input).replace(base, "");
    const body = files.get(name);
    return body === undefined
      ? new Response("", { status: 404 })
      : new Response(body, { headers: { "content-type": "application/xhtml+xml" } });
  }, base);
  const manifest = Manifest.deserialize({
    "@context": "https://readium.org/webpub-manifest/context.jsonld",
    metadata: { title: "Spike", identifier: "urn:spike", language: "en", readingProgression: "ltr" },
    links: [{ href: `${base}manifest.json`, rel: "self", type: "application/webpub+json" }],
    readingOrder,
  })!;
  const pub = new Publication({ manifest, fetcher });
  const noop = (): void => {};
  const listeners = {
    frameLoaded: noop,
    positionChanged: noop,
    viewportChanged: noop,
    timelineItemChanged: noop,
    tap: () => false,
    click: () => false,
    zoom: noop,
    miscPointer: noop,
    scroll: noop,
    customEvent: noop,
    handleLocator: () => false,
    textSelected: noop,
    contentProtection: noop,
    contextMenu: noop,
    peripheral: noop,
  };
  // One position per resource; Readium can derive positions from resource lengths, which a generated
  // publication does not declare.
  const positions = readingOrder.map(
    (l, i) =>
      new Locator({
        href: l.href,
        type: l.type,
        locations: new LocatorLocations({ position: i + 1, progression: 0, totalProgression: i / readingOrder.length }),
      }),
  );
  const nav = new EpubNavigator(container, pub, listeners as never, positions, undefined, {
    preferences: {},
    defaults: {},
  } as never);
  await nav.load();
  await twoFrames();
  const visibleFrames = (): HTMLIFrameElement[] =>
    [...container.querySelectorAll("iframe")].filter(
      (f) =>
        getComputedStyle(f).visibility !== "hidden" && f.getBoundingClientRect().width > 0 && f.style.opacity !== "0",
    );
  return {
    name: "readium",
    next: () =>
      new Promise((resolve) =>
        nav.goForward(false, async (ok) => {
          await twoFrames();
          resolve(ok);
        }),
      ),
    frames: () => visibleFrames().map((frame) => ({ doc: frame.contentDocument!, frame })),
    area: () => container.getBoundingClientRect(),
    async highlight(n) {
      const frame = visibleFrames()[0]!;
      const doc = frame.contentDocument!;
      const href = nav.currentLocator.href;
      const idx = Number(/s(\d+)\.xhtml/.exec(href)?.[1] ?? 0);
      const blocks = sectionBlocks(book, book.sections[idx]!.id).filter((b) => b.text.length > 10);
      const decorations = Array.from({ length: n }, (_, i) => {
        const b = blocks[i % blocks.length]!;
        const a = (i * 7) % (b.text.length - 6);
        return {
          id: `h${i}`,
          locator: new Locator({
            href,
            type: "application/xhtml+xml",
            locations: new LocatorLocations({
              otherLocations: new Map([["cssSelector", `[data-lore-block="${b.id}"]`]]),
            }),
            text: new LocatorText({
              highlight: b.text.slice(a, a + 5),
              before: b.text.slice(Math.max(0, a - 32), a),
              after: b.text.slice(a + 5, a + 37),
            }),
          }),
          style: { type: "highlight", tint: "#fde68a" },
        };
      });
      const before = deepCount(doc);
      nav.applyDecorations(decorations as never, "spike");
      const t = performance.now();
      while (deepCount(doc) - before < 1 && performance.now() - t < 5000) await twoFrames();
    },
  };
}

// SPDX-License-Identifier: MPL-2.0
// The engine in real browsers (M06 "done when": a fixture renders and highlights through the API).
// Fixtures are the server's own canonical text for public-domain books (tools/engine/canonical.ts) plus the
// synthetic edge-case book. Every test serves only the harness page and script, and fails on any other
// request (ENG-2, ENG-I4).
import { expect, type Page, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type * as Harness from "./harness.ts";

// Event payloads are plain JSON checked by assertion.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Payload = any;
/** What the harness page exposes: the engine module, the open engine and every event it emitted. */
type Win = Window & { LoreTest: typeof Harness; engine: Harness.Engine; events: { name: string; p: Payload }[] };

const here = import.meta.dirname;
const ORIGIN = "http://engine.test";
const files: Record<string, { path: string; type: string }> = {
  "/harness.html": { path: path.join(here, "harness.html"), type: "text/html" },
  "/harness.js": { path: path.join(here, ".generated/harness/harness.js"), type: "text/javascript" },
  // A bundled font file, fetched by the host page (not the engine) and handed over as bytes.
  "/font.woff2": {
    path: path.join(here, "../node_modules/@fontsource-variable/literata/files/literata-latin-wght-normal.woff2"),
    type: "font/woff2",
  },
};

/** A fixture book as the Canonical Text API would serve it. */
interface Book {
  id: string;
  contentVersion: string;
  sections: { id: string; ordinal: number; role: string; counts: boolean; title: string | null }[];
  blocks: { id: string; sectionId: string; seq: number; type: string; text: string }[];
}

function fixture(id: string): Book {
  const file = path.join(here, ".generated", `${id}.json`);
  if (!existsSync(file)) throw new Error(`Missing ${file}: run node tools/engine/canonical.ts first.`);
  return JSON.parse(readFileSync(file, "utf8")) as Book;
}

const requests = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  requests.set(page, seen);
  // WebKit reports reads of blob URLs as requests; they stay in the page and never reach the network.
  page.on("request", (r) => {
    if (!r.url().startsWith("blob:")) seen.push(r.url());
  });
  await page.route("**/*", (route) => {
    if (route.request().url().startsWith("blob:")) return route.continue();
    const url = new URL(route.request().url());
    const f = url.origin === ORIGIN ? files[url.pathname] : undefined;
    if (!f) return route.abort();
    return route.fulfill({ body: readFileSync(f.path), contentType: f.type });
  });
  await page.goto(`${ORIGIN}/harness.html`);
});

test.afterEach(async ({ page }) => {
  // Zero network requests beyond the harness itself (ENG-2): blob URLs never reach the network.
  const extra = (requests.get(page) ?? []).filter((u) => !Object.keys(files).some((p) => u === ORIGIN + p));
  expect(extra).toEqual([]);
});

type OpenArgs = {
  book?: Book;
  painter?: "overlay" | "highlight-api";
  hints?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
};

/** Opens a book in the page. Sections load from blob URLs (the web host's path), assets as PNG blobs. */
async function open(page: Page, args: OpenArgs = {}): Promise<{ painter: string; locations: number }> {
  return page.evaluate(async ({ book, painter, hints, preferences }) => {
    const T = (window as unknown as Win).LoreTest;
    const w = window as unknown as Win;
    w.events = [];
    const engine = T.createEngine(document.getElementById("reader")!, { painter: painter ?? "auto", warn: () => {} });
    w.engine = engine;
    for (const name of T.BRIDGE_EVENTS) engine.on(name, (p: unknown) => w.events.push({ name, p }));
    const png = await new Promise<Blob>((resolve) => {
      const c = document.createElement("canvas");
      c.width = 120;
      c.height = 60;
      const g = c.getContext("2d")!;
      g.fillStyle = "#2a6";
      g.fillRect(0, 0, 120, 60);
      c.toBlob((b) => resolve(b!), "image/png");
    });
    let manifest: Harness.EngineManifest;
    let section: (id: string) => unknown;
    if (book) {
      manifest = { contentVersion: book.contentVersion, sections: book.sections as Harness.EngineManifest["sections"] };
      section = (id) => ({
        contentVersion: book.contentVersion,
        section: { id },
        blocks: book.blocks.filter((b) => b.sectionId === id),
      });
    } else {
      manifest = T.edgeManifest;
      section = (id) => T.edgeSection(id);
    }
    const ready = await engine.open({
      manifest,
      ...(hints ? { hints } : {}),
      ...(preferences ? { preferences } : {}),
      loaders: {
        loadSection: async (id: string) =>
          URL.createObjectURL(new Blob([JSON.stringify(section(id))], { type: "application/json" })),
        loadAsset: async (id: string) => {
          if (id === "asset-missing") throw new Error("no such asset");
          return URL.createObjectURL(png);
        },
        // Every face of the catalogue gets the one Latin file the harness serves.
        loadFont: async () => (await fetch("/font.woff2")).arrayBuffer(),
      },
    });
    return { painter: ready.capabilities.painter, locations: ready.locations };
  }, args);
}

const frame = (page: Page) => page.frameLocator("#reader iframe");

for (const id of ["stevenson-jekyll-hyde", "rossetti-goblin-market", "wilde-earnest", "meditations-long"]) {
  test(`renders ${id} with rendered text equal to canonical text (ENG-7, ENG-I2)`, async ({ page }) => {
    const book = fixture(id);
    await open(page, { book });
    // Sections are attached a window at a time: visit each and check its blocks.
    const mismatches = await page.evaluate(async (blocks) => {
      const T = (window as unknown as Win).LoreTest;
      const w = window as unknown as Win;
      const doc = (document.querySelector("#reader iframe") as HTMLIFrameElement).contentDocument!;
      const bad: string[] = [];
      let section = "";
      for (const b of blocks) {
        if (b.sectionId !== section) {
          section = b.sectionId;
          await w.engine.goTo({ sectionId: section });
        }
        const el = doc.querySelector(`[${T.BLOCK_ATTR}="${b.id}"]`);
        if (!el || T.renderedText(el) !== b.text) bad.push(b.id);
      }
      return bad;
    }, book.blocks);
    expect(mismatches).toEqual([]);
  });
}

for (const painter of ["highlight-api", "overlay"] as const) {
  test(`highlights a fixture through the API with the ${painter} painter, never touching content (ENG-29, ENG-I3)`, async ({
    page,
    browserName,
  }) => {
    test.skip(
      painter === "highlight-api" && browserName !== "chromium",
      "Highlight API painter is forced only where it is used",
    );
    const book = fixture("stevenson-jekyll-hyde");
    const target = book.blocks.find((b) => b.type === "paragraph" && b.text.length > 200)!;
    const used = await open(page, { book, painter });
    expect(used.painter).toBe(painter);
    await page.evaluate(
      (id) => (window as unknown as Win).engine.goTo({ locator: { blockId: id, offset: 0 } }),
      target.id,
    );
    const before = await frame(page).locator("main").innerHTML();
    const result = await page.evaluate(
      (id) =>
        (window as unknown as Win).engine.decorate("highlight", [
          { id: "h1", range: { start: { blockId: id, offset: 0 }, end: { blockId: id, offset: 80 } }, style: "yellow" },
        ]),
      target.id,
    );
    expect(result.skipped).toEqual([]);
    expect(await frame(page).locator("main").innerHTML()).toBe(before);
    // The painted pixels under the first rect are the theme's yellow, not the page background.
    const info = await page.evaluate(
      (id) =>
        (window as unknown as Win).engine.rangeInfo({
          start: { blockId: id, offset: 0 },
          end: { blockId: id, offset: 80 },
        }),
      target.id,
    );
    expect(info.rects.length).toBeGreaterThan(0);
    const r = info.rects[0]!;
    const shot = await page.screenshot({ clip: { x: r.x + 1, y: r.y + 1, width: 3, height: 2 } });
    // Decode in a blank page of its own: the harness's policy rightly refuses data: images.
    const scratch = await page.context().newPage();
    const colours = await scratch.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      return [...g.getImageData(0, 0, c.width, c.height).data];
    }, shot.toString("base64"));
    await scratch.close();
    // Some pixel is close to #fde68a (253, 230, 138); text pixels may be dark.
    let near = false;
    for (let i = 0; i < colours.length; i += 4) {
      if (
        Math.abs(colours[i]! - 253) < 12 &&
        Math.abs(colours[i + 1]! - 230) < 12 &&
        Math.abs(colours[i + 2]! - 138) < 20
      )
        near = true;
    }
    expect(near).toBe(true);
    await page.evaluate(() => (window as unknown as Win).engine.clearDecorations("highlight"));
    expect(await frame(page).locator("main").innerHTML()).toBe(before);
  });
}

test("selection events carry range, text, quote and rects; ranges cross blocks and sections (ENG-31, ENG-32)", async ({
  page,
  isMobile,
}) => {
  // Scroll mode keeps neighbouring sections attached, so one range can cross them on screen.
  await open(page, { preferences: { mode: "scroll" } });
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ locator: { blockId: "b-p1", offset: 0 } }));
  const f = frame(page);
  if (isMobile) {
    // Touch selection handles cannot be driven by emulation: make the selection the platform would make.
    await f.locator("body").evaluate((body) => {
      const doc = body.ownerDocument;
      const r = doc.createRange();
      r.setStart(doc.querySelector('[data-lore-block="b-p1"]')!.firstChild!, 2);
      r.setEnd(doc.querySelector('[data-lore-block="b-p2"]')!.firstChild!, 5);
      doc.getSelection()!.addRange(r);
    });
  } else {
    // Select with the pointer from the start of the first paragraph into the second.
    const p1 = await f.locator('[data-lore-block="b-p1"]').boundingBox();
    const p2 = await f.locator('[data-lore-block="b-p2"]').boundingBox();
    await page.mouse.move(p1!.x + 2, p1!.y + p1!.height / 2);
    await page.mouse.down();
    await page.mouse.move(p2!.x + 40, p2!.y + 8, { steps: 8 });
    await page.mouse.up();
  }
  const sel = await page.waitForFunction(
    () => (window as unknown as Win).events.find((e) => e.name === "selection")?.p,
  );
  const s = await sel.jsonValue();
  expect(s.range.start.blockId).toBe("b-p1");
  expect(s.range.end.blockId).toBe("b-p2");
  expect(s.text).toContain("\n");
  expect(s.quote.exact).toBe(s.text);
  expect(s.quote.suffix.length).toBeGreaterThan(0);
  expect(s.rects.length).toBeGreaterThan(1);
  // A range across sections decorates and measures.
  const cross = await page.evaluate(async () => {
    const e = (window as unknown as Win).engine;
    const range = { start: { blockId: "b-f1", offset: 4 }, end: { blockId: "b-l2", offset: 5 } };
    const r = await e.decorate("citation", [{ id: "c", range, style: "citation" }]);
    return { skipped: r.skipped, rects: (await e.rangeInfo(range)).rects.length };
  });
  expect(cross).toEqual({ skipped: [], rects: expect.any(Number) });
  expect(cross.rects).toBeGreaterThan(2);
  // The host clears the selection.
  await page.evaluate(() => (window as unknown as Win).engine.clearSelection());
  expect(await f.locator("body").evaluate((b) => b.ownerDocument.getSelection()!.isCollapsed)).toBe(true);
});

test("the host sets a selection the reader can see (ENG-31)", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    (window as unknown as Win).engine.setSelection({
      start: { blockId: "b-p3", offset: 0 },
      end: { blockId: "b-p3", offset: 5 },
    }),
  );
  expect(
    await frame(page)
      .locator("body")
      .evaluate((b) => b.ownerDocument.getSelection()!.toString()),
  ).toBe("Emoji");
});

test("locate finds the locator and decorations under a point", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    (window as unknown as Win).engine.decorate("highlight", [
      {
        id: "q",
        range: { start: { blockId: "b-q1", offset: 0 }, end: { blockId: "b-q1", offset: 14 } },
        style: "green",
      },
    ]),
  );
  const box = (
    await page.evaluate(() =>
      (window as unknown as Win).engine.rangeInfo({
        start: { blockId: "b-q1", offset: 9 },
        end: { blockId: "b-q1", offset: 14 },
      }),
    )
  ).rects[0]!;
  const hit = await page.evaluate(({ x, y }) => (window as unknown as Win).engine.locate(x, y), {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });
  expect(hit!.locator!.blockId).toBe("b-q1");
  expect(hit!.locator!.offset).toBeGreaterThanOrEqual(9);
  expect(hit!.locator!.offset).toBeLessThanOrEqual(14);
  expect(hit!.decorations).toEqual([{ id: "q", group: "highlight" }]);
  // A margin marker is found too, with no text under it.
  await page.evaluate(() =>
    (window as unknown as Win).engine.decorate("bookmark", [
      { id: "bm", point: { blockId: "b-q1", offset: 0 }, style: "marker", ariaLabel: "Bookmark" },
    ]),
  );
  const marker = await frame(page).getByRole("button", { name: "Bookmark" }).boundingBox();
  const onMarker = await page.evaluate(({ x, y }) => (window as unknown as Win).engine.locate(x, y), {
    x: marker!.x + marker!.width / 2,
    y: marker!.y + marker!.height / 2,
  });
  expect(onMarker).toEqual({ locator: null, decorations: [{ id: "bm", group: "bookmark" }] });
  // A reflow moves the marker but keeps it, so keyboard focus on it survives.
  await frame(page).getByRole("button", { name: "Bookmark" }).focus();
  await page.evaluate(() => {
    const w = window as unknown as Win & { laidOut?: boolean };
    w.engine.on("layout", () => (w.laidOut = true));
  });
  // Narrower than the measure, so the text reflows on every project.
  await page.setViewportSize({ width: 320, height: page.viewportSize()!.height });
  await expect.poll(() => page.evaluate(() => (window as unknown as { laidOut?: boolean }).laidOut)).toBe(true);
  await expect(frame(page).getByRole("button", { name: "Bookmark" })).toBeFocused();
});

test("footnotes open an accessible popover; dismissal returns focus; going to the note is a jump (ENG-11)", async ({
  page,
}) => {
  await open(page);
  const f = frame(page);
  const ref = f.locator('[data-lore-block="b-p1"] a[role="doc-noteref"]');
  await ref.click();
  const pop = f.getByRole("dialog", { name: "Note 1" });
  await expect(pop).toContainText("Forty lanterns, by her count.");
  await expect(f.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(ref).toBeFocused();
  const events = await page.evaluate(() => (window as unknown as Win).events.map((e) => e.name));
  expect(events).toContain("noteRef");
  expect(events.filter((n) => n === "position")).toHaveLength(1);
  await ref.click();
  await f.getByRole("button", { name: "Go to note" }).click();
  const last = await page.evaluate(
    () => (window as unknown as Win).events.filter((e) => e.name === "position").at(-1)!.p,
  );
  expect(last).toMatchObject({ movement: "jump", jumpSource: "footnote", locator: { blockId: "b-n1" } });
});

test("links: internal links jump; external links are reported, never opened (ENG-13)", async ({ page }) => {
  await open(page);
  const f = frame(page);
  await f.locator('[data-lore-block="b-p4"] a.lore-link-external').click();
  await f.locator('[data-lore-block="b-p4"] a.lore-link:not(.lore-link-external)').click();
  const events = await page.evaluate(() => (window as unknown as Win).events);
  expect(events.find((e) => e.name === "linkActivated")!.p).toEqual({ url: "https://example.org/never-fetched" });
  expect(events.filter((e) => e.name === "position").at(-1)!.p).toMatchObject({
    movement: "jump",
    jumpSource: "link",
    locator: { blockId: "b-l1", offset: 0 },
  });
  expect(page.url()).toBe(`${ORIGIN}/harness.html`);
});

test("figures load through the host, show alt text when missing, and zoom (ENG-10)", async ({ page }) => {
  await open(page);
  const f = frame(page);
  const img = f.locator('[data-lore-block="b-f1"] img');
  await expect(img).toHaveAttribute("alt", "A stone wall");
  await expect.poll(() => img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(120);
  await expect(f.locator('[data-lore-block="b-f2"] .lore-figure-alt')).toHaveText("A lighthouse");
  // In paged mode the figure may be on a later page; bring it on screen before clicking it.
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ locator: { blockId: "b-f1", offset: 0 } }));
  const button = f.getByRole("button", { name: "A stone wall" });
  // The box of the figure button, so a browser that lays it out differently says how.
  const box = await button.evaluate((b) => {
    const r = b.getBoundingClientRect();
    const i = b.querySelector("img")!.getBoundingClientRect();
    return { button: [r.x, r.y, r.width, r.height], img: [i.x, i.y, i.width, i.height] };
  });
  expect(box.button[2]! * box.button[3]!, JSON.stringify(box)).toBeGreaterThan(0);
  await button.click();
  await expect(f.getByRole("dialog", { name: "A stone wall" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(f.getByRole("dialog")).toHaveCount(0);
  const ev = await page.evaluate(() => (window as unknown as Win).events.find((e) => e.name === "figureActivated")?.p);
  expect(ev).toEqual({ blockId: "b-f1", assetId: "asset-1" });
});

test("verse continuations step to where the previous part ended; separators stay visible (ENG-8, ENG-12)", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ locator: { blockId: "b-l1", offset: 0 } }));
  const f = frame(page);
  const step = await f
    .locator('[data-lore-block="b-l3"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  const plain = await f
    .locator('[data-lore-block="b-l1"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(step).toBeGreaterThan(plain + 50);
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ locator: { blockId: "b-sep", offset: 0 } }));
  const sep = await f.locator('[data-lore-block="b-sep"]').boundingBox();
  expect(sep!.height).toBeGreaterThan(8);
});

test("paints 500 highlights in a section quickly (budget guard)", async ({ page }) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const counting = book.sections.find((s) => s.counts)!;
  const blocks = book.blocks.filter((b) => b.sectionId === counting.id && b.text.length > 10);
  const ms = await page.evaluate(async (bs) => {
    const items = [];
    for (let i = 0; i < 500; i++) {
      const b = bs[i % bs.length]!;
      const a = (i * 7) % (b.text.length - 5);
      items.push({
        id: `h${i}`,
        range: { start: { blockId: b.id, offset: a }, end: { blockId: b.id, offset: a + 5 } },
        style: "blue",
      });
    }
    const t = performance.now();
    await (window as unknown as Win).engine.decorate("highlight", items);
    return performance.now() - t;
  }, blocks);
  console.log(`500 highlights: ${ms.toFixed(1)} ms`);
  // The device budget is 50 ms p95 (§10); CI machines vary, so this is a generous regression guard.
  expect(ms).toBeLessThan(500);
});

test("moves a read-along word decoration word by word within budget (D13 criterion; §10)", async ({ page }) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const block = book.blocks.find((b) => b.type === "paragraph" && b.text.length > 600)!;
  const p95 = await page.evaluate(async (b) => {
    const e = (window as unknown as Win).engine;
    await e.goTo({ locator: { blockId: b.id, offset: 0 } });
    const words = [...b.text.matchAll(/\S+/g)].slice(0, 100);
    const times: number[] = [];
    for (const w of words) {
      const t = performance.now();
      await e.decorate("read-along-word", [
        {
          id: "w",
          range: { start: { blockId: b.id, offset: w.index }, end: { blockId: b.id, offset: w.index + w[0].length } },
          style: "read-along-word",
        },
      ]);
      times.push(performance.now() - t);
    }
    times.sort((x, y) => x - y);
    return times[Math.floor(times.length * 0.95)]!;
  }, block);
  console.log(`read-along word update p95: ${p95.toFixed(2)} ms`);
  // The device budget is under 2 ms of main-thread work per update (§10); this guards regressions.
  expect(p95).toBeLessThan(16);
});

test("the engine works over the message bridge in the browser (ENG-4)", async ({ page }) => {
  const ok = await page.evaluate(async () => {
    const T = (window as unknown as Win).LoreTest;
    const ch = new MessageChannel();
    const port = (p: MessagePort) => ({
      post: (m: string) => p.postMessage(m),
      listen: (h: (m: string) => void) => {
        const fn = (e: MessageEvent) => h(e.data);
        p.addEventListener("message", fn);
        p.start();
        return () => p.removeEventListener("message", fn);
      },
    });
    const client = T.connectEngine(port(ch.port1), { platform: "web-test" });
    T.serveEngine(T.createEngine(document.getElementById("reader")!), port(ch.port2), T.ENGINE_VERSION);
    const ready = await client.open({
      manifest: T.edgeManifest,
      loaders: {
        loadSection: async (id: string) => T.edgeSection(id),
        loadAsset: async () => {
          throw new Error("none");
        },
      },
    });
    const r = await client.decorate("highlight", [
      { id: "x", range: { start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p1", offset: 5 } }, style: "pink" },
    ]);
    const info = await client.rangeInfo({ start: { blockId: "b-p1", offset: 0 }, end: { blockId: "b-p1", offset: 5 } });
    return { locations: ready.locations, skipped: r.skipped, text: info.text, rects: info.rects.length };
  });
  expect(ok).toMatchObject({ skipped: [], text: "Wenna" });
  expect(ok.rects).toBeGreaterThan(0);
});

// ---- M07: layouts, position reports, search, preferences ----

/** Reads the whole book with `next`, returning every report; the engine is already open. */
async function readToEnd(page: Page): Promise<Payload[]> {
  return page.evaluate(async () => {
    const w = window as unknown as Win;
    const reports: unknown[] = [await w.engine.getPosition()];
    for (let i = 0; i < 5000; i++) {
      const r = await w.engine.next();
      if (!r) break;
      reports.push(r);
    }
    return reports;
  });
}

/** The book's joined-text position of a locator, for ordering in tests. */
function positionOf(book: Book, loc: { blockId: string; offset: number }): number {
  let at = 0;
  for (const b of [...book.blocks].sort((a, c) => a.seq - c.seq)) {
    if (b.id === loc.blockId) return at + loc.offset;
    at += b.text.length + 1;
  }
  throw new Error(`unknown block ${loc.blockId}`);
}

for (const mode of ["paged", "scroll"] as const) {
  test(`reads a fixture end to end in ${mode} mode; visible ranges cover the text without gaps (ENG-15, ENG-16, ENG-46)`, async ({
    page,
  }) => {
    const book = fixture("stevenson-jekyll-hyde");
    await open(page, { book, preferences: { mode } });
    const reports = await readToEnd(page);
    const first = reports[0];
    expect(first.movement).toBe("open");
    expect(first.readingSpan).toBeUndefined();
    const blocks = [...book.blocks].sort((a, b) => a.seq - b.seq);
    expect(positionOf(book, first.visibleRange.start)).toBe(0);
    const last = reports.at(-1);
    const lastBlock = blocks.at(-1)!;
    expect(last.visibleRange.end).toEqual({ blockId: lastBlock.id, offset: lastBlock.text.length });
    // Each page starts where the previous one ended (paged) or no later (scroll overlaps a line or two).
    for (let i = 1; i < reports.length; i++) {
      const prev = reports[i - 1];
      const r = reports[i];
      expect(r.movement).toBe("read");
      const start = positionOf(book, r.visibleRange.start);
      const prevEnd = positionOf(book, prev.visibleRange.end);
      const crossesSection = r.sectionId !== prev.sectionId;
      if (mode === "paged" && !crossesSection) expect(start).toBe(prevEnd);
      else expect(start).toBeLessThanOrEqual(prevEnd + 1);
      expect(start).toBeGreaterThan(positionOf(book, prev.visibleRange.start));
      // A forward reading movement carries exactly what the reader moved past (ENG-I5).
      expect(r.readingSpan).toEqual({ start: prev.locator, end: r.locator });
      expect(r.locator).toEqual(r.visibleRange.start);
      expect(r.location.current).toBeGreaterThanOrEqual(prev.location.current);
      expect(r.progress.book).toBeGreaterThanOrEqual(prev.progress.book);
    }
    if (mode === "paged") expect(reports.some((r) => r.page && r.page.count > 1)).toBe(true);
    expect(last.progress.book).toBeGreaterThan(0.97);
    expect(reports.length).toBeGreaterThan(20);
  });
}

test("position reports round-trip to locators in both modes (M07 done-when)", async ({ page }) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  for (const mode of ["paged", "scroll"] as const) {
    const result = await page.evaluate(async (m) => {
      const w = window as unknown as Win;
      await w.engine.setPreferences({ mode: m });
      const out: { want: unknown; got: unknown; inRange: boolean }[] = [];
      for (let i = 0; i < 12; i++) {
        const r = await w.engine.next();
        if (!r) break;
        if (i % 3) continue;
        // Somewhere else, then back to the reported locator: the same page comes back.
        await w.engine.goTo({ location: 1 });
        const back = await w.engine.goTo({ locator: r.locator });
        out.push({ want: r.locator, got: back.locator, inRange: true });
      }
      return out;
    }, mode);
    expect(result.length).toBeGreaterThan(2);
    for (const r of result) expect(r.got).toEqual(r.want);
  }
});

test("open, jumps and reflows never carry a reading span; reflow keeps the anchor on screen (ENG-23, ENG-47, ENG-I6)", async ({
  page,
}) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const reports = await page.evaluate(async () => {
    const w = window as unknown as Win;
    const out: Payload[] = [];
    await w.engine.goTo({ location: 40, source: "scrubber" });
    for (let i = 0; i < 3; i++) await w.engine.next();
    const before = await w.engine.getPosition();
    out.push(before);
    for (const p of [
      { fontSize: 8 },
      { lineSpacing: "loose" },
      { mode: "scroll" },
      { fontSize: 2 },
      { mode: "paged" },
    ]) {
      await w.engine.setPreferences(p as Harness.EnginePreferences);
      out.push(await w.engine.getPosition());
    }
    return out;
  });
  const anchor = reports[0].locator;
  for (const r of reports.slice(1)) {
    expect(r.movement).toBe("reflow");
    expect(r.readingSpan).toBeUndefined();
    const start = positionOf(book, r.visibleRange.start);
    const end = positionOf(book, r.visibleRange.end);
    const at = positionOf(book, anchor);
    expect(at).toBeGreaterThanOrEqual(start);
    expect(at).toBeLessThan(end);
  }
  const jump = await page.evaluate(() => (window as unknown as Win).engine.goTo({ location: 300, source: "toc" }));
  expect(jump).toMatchObject({ movement: "jump", jumpSource: "toc" });
  expect(jump.readingSpan).toBeUndefined();
});

test("a jump past the frontier says so; back and forward walk the jump stack (WEB-24, ENG-22)", async ({ page }) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const r = await page.evaluate(async (frontierBlock) => {
    const w = window as unknown as Win;
    await w.engine.setReaderContext({ policy: "progressive", frontier: { blockId: frontierBlock, offset: 0 } });
    const start = await w.engine.getPosition();
    const far = await w.engine.goTo({ location: 200, source: "scrubber" });
    const near = await w.engine.goTo({ locator: start!.locator, source: "toc" });
    const back1 = await w.engine.back();
    const back2 = await w.engine.back();
    const fwd = await w.engine.forward();
    return { start, far, near, back1, back2, fwd, none: await w.engine.back().then(() => w.engine.back()) };
  }, book.blocks[30]!.id);
  expect(r.far.pastFrontier).toBe(true);
  expect(r.near.pastFrontier).toBe(false);
  expect(r.back1).toMatchObject({ movement: "jump", jumpSource: "back", locator: r.far.locator });
  expect(r.back2!.locator).toEqual(r.start!.locator);
  expect(r.fwd!.locator).toEqual(r.far.locator);
  expect(r.none).toBeNull();
});

test("search streams hits and hides matches past the boundary unless revealed (ENG-37, ENG-38)", async ({ page }) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const sorted = [...book.blocks].sort((a, b) => a.seq - b.seq);
  const boundary = sorted[Math.floor(sorted.length / 2)]!;
  const run = (ctx: unknown, includeLater: boolean) =>
    page.evaluate(
      async ({ ctx, includeLater }) => {
        const w = window as unknown as Win;
        await w.engine.setReaderContext(ctx as Harness.ReaderContext);
        const hits: Payload[] = [];
        const done = new Promise<Payload>((resolve) => {
          const offHit = w.engine.on("searchHit", (h) => hits.push(h));
          const offDone = w.engine.on("searchDone", (d) => {
            offHit();
            offDone();
            resolve(d);
          });
        });
        await w.engine.search("LAWYER", { wholeWord: true, includeLater });
        return { hits, done: await done };
      },
      { ctx, includeLater },
    );
  const at = (h: Payload) => positionOf(book, h.range.end);
  const limit = positionOf(book, { blockId: boundary.id, offset: 0 });
  const bounded = await run({ policy: "progressive", boundary: { blockId: boundary.id, offset: 0 } }, false);
  expect(bounded.done).toMatchObject({ laterHidden: true, cancelled: false });
  expect(bounded.hits.length).toBeGreaterThan(5);
  expect(bounded.hits.every((h) => at(h) <= limit && !h.later)).toBe(true);
  expect(bounded.done).not.toHaveProperty("hidden");
  const hit = bounded.hits[0];
  expect(hit.snippet.match.toLowerCase()).toBe("lawyer");
  expect(typeof hit.location).toBe("number");
  const revealed = await run({ policy: "progressive", boundary: { blockId: boundary.id, offset: 0 } }, true);
  expect(revealed.done.laterHidden).toBe(false);
  expect(revealed.hits.some((h) => h.later && at(h) > limit)).toBe(true);
  // Fail closed: no boundary point means every match is later (B12).
  const none = await run({ policy: "progressive" }, false);
  expect(none.hits).toEqual([]);
  expect(none.done.laterHidden).toBe(true);
  const open_ = await run({ policy: "open" }, false);
  expect(open_.done.laterHidden).toBe(false);
  expect(open_.hits.length).toBe(revealed.hits.length);
});

test("preferences apply as named steps; a bundled font loads through the host; spreads on wide screens (ENG-17, ENG-25, ENG-28)", async ({
  page,
  isMobile,
}) => {
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  const r = await page.evaluate(async () => {
    const w = window as unknown as Win;
    const layouts: Payload[] = [];
    w.engine.on("layout", (l) => layouts.push(l));
    const applied = await w.engine.setPreferences({
      fontFamily: "literata",
      fontSize: 7,
      align: "justify",
      theme: "sepia",
    });
    const doc = (document.querySelector("#reader iframe") as HTMLIFrameElement).contentDocument!;
    const p = doc.querySelector("main p")!;
    const cs = getComputedStyle(p);
    const spreadAtLarge = layouts.at(-1);
    await w.engine.setPreferences({ fontSize: 4 });
    let bad = "";
    try {
      await w.engine.setPreferences({ fontSize: 99 } as never);
    } catch (e) {
      bad = (e as { code: string }).code;
    }
    return {
      applied,
      fontSize: cs.fontSize,
      align: cs.textAlign,
      family: cs.fontFamily,
      loaded: doc.fonts.check('20px "Lore Literata"'),
      theme: doc.documentElement.dataset["loreTheme"],
      layout: layouts.at(-1),
      spreadAtLarge,
      caps: await w.engine.capabilities(),
      bad,
    };
  });
  expect(r.applied).toMatchObject({ fontFamily: "literata", fontSize: 7, align: "justify" });
  expect(r.fontSize).toBe("18px");
  expect(r.align).toBe("justify");
  expect(r.family).toContain("Lore Literata");
  expect(r.loaded).toBe(true);
  expect(r.theme).toBe("sepia");
  expect(r.bad).toBe("invalid-preferences");
  expect(r.caps.fonts).toContain("opendyslexic");
  // Desktop is wide enough for two columns at the default size, not at a large one; a phone never is.
  expect(r.layout.spread).toBe(!isMobile);
  expect(r.spreadAtLarge.spread).toBe(false);
});

test("page turns from keys, taps report zones, and opening makes no network request beyond the harness (ENG-2)", async ({
  page,
}) => {
  const book = fixture("wilde-earnest");
  await open(page, { book });
  // A plain pointer click in the middle of the frame (no actionability checks on the paged content).
  const box = (await page.locator("#reader iframe").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const events = () => page.evaluate(() => (window as unknown as Win).events);
  await expect.poll(async () => (await events()).some((e) => e.name === "tap")).toBe(true);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("t");
  await expect.poll(async () => (await events()).some((e) => e.name === "key")).toBe(true);
  const seen = await events();
  expect(seen.filter((e) => e.name === "position").map((e) => e.p.movement)).toEqual(["open", "read"]);
  expect(seen.find((e) => e.name === "key")?.p).toMatchObject({ key: "t" });
});

// ---- M25: accessibility (ENG-39 to ENG-45) ----

/** The joined-text position of a locator in the edge book, computed in the page. */
async function edgeBlocks(page: Page): Promise<Book["blocks"]> {
  return page.evaluate(() => {
    const T = (window as unknown as Win).LoreTest;
    return T.edgeManifest.sections.flatMap((s) => T.edgeSection(s.id).blocks) as Book["blocks"];
  });
}

test("focus and screen-reader scrolling into another page turn to it as assistive reading (ENG-40)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await open(page, { preferences: { fontSize: 8 } });
  const f = frame(page);
  // The figure's zoom button sits pages ahead in the first section; focusing it (a Tab, or a screen reader
  // moving into it) brings its page on screen.
  const target = f.locator('[data-lore-block="b-f1"] button');
  await target.focus();
  const last = () =>
    page.evaluate(() => (window as unknown as Win).events.filter((e) => e.name === "position").at(-1)!.p);
  await expect.poll(async () => (await last()).movement).toBe("assistive");
  const r = await last();
  expect(r.readingSpan).toBeDefined();
  await expect(target).toBeInViewport();
  // A screen reader asking the browser to scroll paged text: the engine takes the scroll back and turns.
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ sectionId: "sec-prose" }));
  const before = (await last()).locator;
  await f.locator("html").evaluate((html) => {
    (html.ownerDocument.activeElement as HTMLElement | null)?.blur();
    // In paged mode the body is the box the browser scrolls.
    html.ownerDocument.body.scrollLeft = html.clientWidth * 1.5;
  });
  await expect.poll(async () => f.locator("html").evaluate((h) => h.ownerDocument.body.scrollLeft)).toBe(0);
  await expect.poll(async () => (await last()).locator).not.toEqual(before);
  expect((await last()).movement).toBe("assistive");
});

test("Home and End go to the start and end of the section; key handling skips fields (ENG-41)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await open(page, { preferences: { fontSize: 8 } });
  const f = frame(page);
  await f.locator("main").focus();
  await f.locator('[data-lore-block="b-p1"] a').focus();
  await page.keyboard.press("End");
  const last = () =>
    page.evaluate(() => (window as unknown as Win).events.filter((e) => e.name === "position").at(-1)!.p);
  await expect.poll(async () => (await last()).jumpSource).toBe("goto");
  const end = await last();
  expect(end.page.index).toBe(end.page.count - 1);
  await page.keyboard.press("Home");
  await expect.poll(async () => (await last()).page.index).toBe(0);
  expect((await last()).sectionId).toBe("sec-prose");
});

for (const mode of ["paged", "scroll"] as const) {
  test(`text at 200 percent in a 320-pixel window reads without gaps or clipping in ${mode} mode (ENG-43)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, { preferences: { fontSize: 10, mode }, hints: { "verse.lineNumbers": 1 } });
    const blocks = await edgeBlocks(page);
    const book = { blocks } as Book;
    const reports = await readToEnd(page);
    for (let i = 1; i < reports.length; i++) {
      const prev = reports[i - 1];
      const r = reports[i];
      const start = positionOf(book, r.visibleRange.start);
      const prevEnd = positionOf(book, prev.visibleRange.end);
      if (mode === "paged" && r.sectionId === prev.sectionId) expect(start).toBe(prevEnd);
      else expect(start).toBeLessThanOrEqual(prevEnd + 1);
    }
    const last = blocks.at(-1)!;
    expect(reports.at(-1).visibleRange.end).toEqual({ blockId: last.id, offset: last.text.length });
    // Nothing reaches past the frame's sides: line numbers sit in the reserved margin, tables scroll.
    const overflow = await frame(page)
      .locator("html")
      .evaluate((html) => {
        const W = html.clientWidth;
        const out: string[] = [];
        for (const el of html.querySelectorAll<HTMLElement>(".lore-line-number, .lore-content p, .lore-content h2")) {
          const r = el.getBoundingClientRect();
          if (!r.width) continue;
          const left = html.classList.contains("lore-paged") ? ((r.left % W) + W) % W : r.left;
          if (left < 0 || left + Math.min(r.width, W) > W + 1) out.push(el.className || el.tagName);
        }
        if (!html.classList.contains("lore-paged") && html.scrollWidth > W + 1) out.push("document");
        return out;
      });
    expect(overflow).toEqual([]);
  });
}

test("a footnote popover at 200 percent stays inside the frame (ENG-43, ENG-11)", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, { preferences: { fontSize: 10 } });
  const f = frame(page);
  await page.evaluate(() => (window as unknown as Win).engine.goTo({ locator: { blockId: "b-p1", offset: 66 } }));
  // Playwright's viewport check misjudges an element on a translated page, so the click is dispatched.
  await f.locator('[data-lore-block="b-p1"] a[role="doc-noteref"]').dispatchEvent("click");
  const pop = f.getByRole("dialog", { name: "Note 1" });
  await expect(pop).toBeVisible();
  const box = await pop.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, r: r.right, t: r.top, b: r.bottom, W: innerWidth, H: innerHeight };
  });
  expect(box.l).toBeGreaterThanOrEqual(0);
  expect(box.t).toBeGreaterThanOrEqual(0);
  expect(box.r).toBeLessThanOrEqual(box.W);
  expect(box.b).toBeLessThanOrEqual(box.H);
});

test("a keyboard command visits decorations with their labels, turning to their pages (ENG-45)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await open(page, { preferences: { fontSize: 8 } });
  const visits = await page.evaluate(async () => {
    const w = window as unknown as Win;
    await w.engine.decorate("highlight", [
      {
        id: "h1",
        range: { start: { blockId: "b-q1", offset: 0 }, end: { blockId: "b-q1", offset: 8 } },
        style: "yellow",
        ariaLabel: "Yellow highlight",
      },
    ]);
    await w.engine.decorate("bookmark", [
      { id: "bm", point: { blockId: "b-l1", offset: 0 }, style: "blue", label: "⚑", ariaLabel: "Bookmark" },
    ]);
    const a = await w.engine.nextDecoration();
    const b = await w.engine.nextDecoration();
    const focused = w.document.querySelector("#reader iframe") as HTMLIFrameElement;
    return {
      a,
      b,
      focusedLabel: focused.contentDocument!.activeElement?.getAttribute("aria-label") ?? null,
      none: await w.engine.nextDecoration(),
    };
  });
  expect(visits.a).toMatchObject({ id: "h1", label: "Yellow highlight", text: "Keep the" });
  expect(visits.a?.position.visibleRange.start.blockId).toBeDefined();
  expect(visits.b).toMatchObject({ id: "bm", label: "Bookmark" });
  expect(visits.focusedLabel).toBe("Bookmark");
  expect(visits.none).toBeNull();
});

// ---- M26: read-along (ENG-33 to ENG-36) ----

for (const mode of ["paged", "scroll"] as const) {
  test(`read-along paints the spoken word and sentence, follows the audio, and pauses following on a manual move (ENG-33 to ENG-35, ${mode})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 420 });
    await open(page, { painter: "overlay", preferences: { fontSize: 8, mode } });
    const f = frame(page);
    const word = f.locator('[data-group="read-along-word"] div');
    const sentence = f.locator('[data-group="read-along-sentence"] div');
    const events = (name: string) =>
      page.evaluate((n) => (window as unknown as Win).events.filter((e) => e.name === n).map((e) => e.p), name);
    // A timing track for the verse section; the clock starts on its fourth line, sections away from the page.
    await page.evaluate(async () => {
      const e = (window as unknown as Win).engine;
      await e.readAlongLoad("sec-verse", [
        {
          blockId: "b-l4",
          startMs: 0,
          endMs: 2000,
          sentences: [{ offset: 0, length: 32, startMs: 0, endMs: 2000 }],
          words: [
            { offset: 0, length: 1, startMs: 0, endMs: 200, status: "aligned" },
            { offset: 2, length: 6, startMs: 200, endMs: 800, status: "aligned" },
            { offset: 9, length: 5, startMs: 800, endMs: 1400, status: "estimated" },
          ],
        },
        {
          blockId: "b-l5",
          startMs: 2000,
          endMs: 3000,
          words: [{ offset: 0, length: 2, startMs: 2000, endMs: 2400, status: "aligned" }],
        },
      ]);
      await e.readAlongClock({ positionMs: 250, rate: 1, playing: false });
    });
    await expect(word).toHaveCount(1);
    await expect(sentence).not.toHaveCount(0);
    await expect(word).toBeInViewport();
    const follow = (await events("position")).at(-1);
    expect(follow).toMatchObject({ movement: "follow-audio", sectionId: "sec-verse" });
    // Playing: the engine moves the highlight on its own between clock updates (ENG-33): from no word (a gap
    // from 1400 to 2000 ms) to the next block's first word, with no further update from the host.
    // At quarter speed the next word shows for 1.6 s of wall time rather than 0.4 s, so a slow browser
    // cannot step past it between polls. Once it is seen, hold the clock inside it before measuring it.
    await page.evaluate(() =>
      (window as unknown as Win).engine.readAlongClock({ positionMs: 1500, rate: 0.25, playing: true }),
    );
    await expect(word).toHaveCount(0);
    await expect(word).toHaveCount(1);
    await page.evaluate(() =>
      (window as unknown as Win).engine.readAlongClock({ positionMs: 2200, rate: 1, playing: false }),
    );
    await expect(word).toHaveCount(1);
    const l5 = await f.locator('[data-lore-block="b-l5"]').boundingBox();
    const w5 = await word.boundingBox();
    expect(Math.abs(w5!.y - l5!.y)).toBeLessThan(l5!.height);
    // Sentence only (ENG-34): the word goes, the sentence stays where timings have one.
    await page.evaluate(() =>
      (window as unknown as Win).engine.readAlongClock({ positionMs: 500, rate: 1, playing: false }),
    );
    await page.evaluate(() => (window as unknown as Win).engine.readAlongMode({ granularity: "sentence" }));
    await expect(word).toHaveCount(0);
    await expect(sentence).not.toHaveCount(0);
    await page.evaluate(() => (window as unknown as Win).engine.readAlongMode({ granularity: "word+sentence" }));
    // A manual move pauses following (ENG-35); the host's "back to audio" resumes it.
    await page.evaluate(() => (window as unknown as Win).engine.goTo({ sectionId: "sec-prose" }));
    expect((await events("followChanged")).at(-1)).toEqual({ following: false });
    await page.evaluate(() =>
      (window as unknown as Win).engine.readAlongClock({ positionMs: 900, rate: 1, playing: false }),
    );
    expect((await events("position")).at(-1)).toMatchObject({ movement: "jump", sectionId: "sec-prose" });
    await page.evaluate(() => (window as unknown as Win).engine.readAlongMode({ follow: true }));
    expect((await events("followChanged")).at(-1)).toEqual({ following: true });
    await expect.poll(async () => (await events("position")).at(-1).movement).toBe("follow-audio");
    await expect(word).toBeInViewport();
    // Stopping clears the highlight.
    await page.evaluate(() => (window as unknown as Win).engine.readAlongStop());
    await expect(word).toHaveCount(0);
    await expect(sentence).toHaveCount(0);
  });
}

test("a speech engine without a clock paints what it says, and a tapped word names its start (ENG-36)", async ({
  page,
}) => {
  await open(page, { painter: "overlay" });
  const f = frame(page);
  await page.evaluate(() =>
    (window as unknown as Win).engine.readAlongSpeak({
      word: { start: { blockId: "b-q1", offset: 5 }, end: { blockId: "b-q1", offset: 8 } },
      sentence: { start: { blockId: "b-q1", offset: 0 }, end: { blockId: "b-q1", offset: 39 } },
    }),
  );
  await expect(f.locator('[data-group="read-along-word"] div')).toHaveCount(1);
  // Tap the middle of "light" in the quote: the host is told where the word starts, and no tap turns a page.
  const box = await f.locator('[data-lore-block="b-q1"]').boundingBox();
  const at = await f.locator('[data-lore-block="b-q1"]').evaluate((el) => {
    const node = [...el.querySelectorAll("*"), el]
      .flatMap((n) => [...n.childNodes])
      .find((n) => n.nodeType === 3 && n.textContent!.includes("light"))!;
    const r = el.ownerDocument.createRange();
    const i = node.textContent!.indexOf("light") + 2;
    r.setStart(node, i);
    r.setEnd(node, i + 1);
    const rect = r.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  expect(box).not.toBeNull();
  await page.evaluate(() => ((window as unknown as Win).events = []));
  const frameBox = (await page.locator("#reader iframe").boundingBox())!;
  await page.mouse.click(frameBox.x + at.x, frameBox.y + at.y);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).events.find((e) => e.name === "readAlongWord")?.p))
    .toEqual({ locator: { blockId: "b-q1", offset: 9 } });
  expect(await page.evaluate(() => (window as unknown as Win).events.some((e) => e.name === "tap"))).toBe(false);
  await page.evaluate(() => (window as unknown as Win).engine.readAlongStop());
  await page.mouse.click(frameBox.x + at.x, frameBox.y + at.y);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).events.some((e) => e.name === "tap")))
    .toBe(true);
});

test("a reflow keeps a tapped highlight on screen when a spread becomes one page, and widening restores the spread (ENG-23)", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "phones never show a spread");
  const book = fixture("stevenson-jekyll-hyde");
  await open(page, { book });
  await page.evaluate(() => (window as unknown as Win).engine.next());
  const before = await page.evaluate(() => (window as unknown as Win).engine.getPosition());
  const frameBox = (await page.locator("#reader iframe").boundingBox())!;
  // A point on the right-hand page of the spread.
  const at = { x: frameBox.width * 0.75, y: frameBox.height * 0.4 };
  const hit = await page.evaluate(({ x, y }) => (window as unknown as Win).engine.locate(x, y), at);
  expect(hit?.locator).toBeTruthy();
  const loc = hit!.locator!;
  const cmp = (a: { blockId: string; offset: number }, b: { blockId: string; offset: number }): number => {
    const seq = (id: string): number => book.blocks.find((x) => x.id === id)!.seq;
    return seq(a.blockId) - seq(b.blockId) || a.offset - b.offset;
  };
  const shows = (r: Payload, l: { blockId: string; offset: number }): boolean =>
    cmp(l, r.visibleRange.start) >= 0 && cmp(l, r.visibleRange.end) < 0;
  const length = book.blocks.find((b) => b.id === loc.blockId)!.text.length;
  await page.evaluate(
    ({ l, length }) =>
      (window as unknown as Win).engine.decorate("highlight", [
        {
          id: "h",
          range: {
            start: { blockId: l.blockId, offset: Math.max(0, l.offset - 2) },
            end: { blockId: l.blockId, offset: Math.min(length, l.offset + 2) },
          },
          style: "yellow",
        },
      ]),
    { l: loc, length },
  );
  await page.evaluate(() => ((window as unknown as Win).events = []));
  await page.mouse.click(frameBox.x + at.x, frameBox.y + at.y);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).events.some((e) => e.name === "decorationActivated")))
    .toBe(true);

  // A host panel narrows the page: one column, and the highlight is still on screen.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 700, height: size.height });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Win).events.filter((e) => e.name === "layout").at(-1)?.p?.spread),
    )
    .toBe(false);
  await expect
    .poll(async () => {
      const r = await page.evaluate(() => (window as unknown as Win).engine.getPosition());
      return r && shows(r, loc);
    })
    .toBe(true);

  // Closing the panel restores the spread from the same page as before.
  await page.setViewportSize(size);
  await expect
    .poll(async () => (await page.evaluate(() => (window as unknown as Win).engine.getPosition()))?.locator)
    .toEqual(before!.locator);
});

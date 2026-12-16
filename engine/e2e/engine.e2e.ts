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

type OpenArgs = { book?: Book; painter?: "overlay" | "highlight-api"; hints?: Record<string, unknown> };

/** Opens a book in the page. Sections load from blob URLs (the web host's path), assets as PNG blobs. */
async function open(page: Page, args: OpenArgs = {}): Promise<{ painter: string; locations: number }> {
  return page.evaluate(async ({ book, painter, hints }) => {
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
      loaders: {
        loadSection: async (id: string) =>
          URL.createObjectURL(new Blob([JSON.stringify(section(id))], { type: "application/json" })),
        loadAsset: async (id: string) => {
          if (id === "asset-missing") throw new Error("no such asset");
          return URL.createObjectURL(png);
        },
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
    const mismatches = await page.evaluate((blocks) => {
      const T = (window as unknown as Win).LoreTest;
      const doc = (document.querySelector("#reader iframe") as HTMLIFrameElement).contentDocument!;
      const bad: string[] = [];
      for (const b of blocks) {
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
  await open(page);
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
  await f.getByRole("button", { name: "A stone wall" }).click();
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
  const f = frame(page);
  const step = await f
    .locator('[data-lore-block="b-l3"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  const plain = await f
    .locator('[data-lore-block="b-l1"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(step).toBeGreaterThan(plain + 50);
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

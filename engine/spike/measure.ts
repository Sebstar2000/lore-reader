// SPDX-License-Identifier: MPL-2.0
// Runs the D13 spike: every base on every spike book, at desktop and phone sizes, in Chromium.
//   cd engine/spike && npm install && npx vite build && node measure.ts
// Writes results.json next to this file. WebKit (and the WKWebView half of the spike) need a Mac: M31.
import { chromium, devices } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const gen = path.resolve(here, "../e2e/.generated");
const ORIGIN = "http://spike.test";

function load(id: string): unknown {
  if (id === "synthetic-structure") {
    const j = JSON.parse(
      readFileSync(path.resolve(here, "../../fixtures/synthetic/synthetic-structure/canonical.json"), "utf8"),
    );
    return { id, contentVersion: "cv-synthetic-structure", sections: j.sections, blocks: j.blocks };
  }
  return JSON.parse(readFileSync(path.join(gen, `${id}.json`), "utf8"));
}

const books = ["stevenson-jekyll-hyde", "rossetti-goblin-market", "wilde-earnest", "synthetic-structure"];
const bases = (process.argv[2] ?? "readium,foliate,own").split(",");
const sizes = { desktop: devices["Desktop Chrome"], phone: devices["Pixel 7"] };
const browser = await chromium.launch({
  executablePath: process.env["PW_CHROMIUM_PATH"] || undefined,
  args: ["--enable-precise-memory-info"],
});
const results: unknown[] = [];
for (const [size, device] of Object.entries(sizes)) {
  for (const id of books) {
    const book = load(id);
    for (const base of bases) {
      const context = await browser.newContext({ ...device });
      const page = await context.newPage();
      const external: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) {
          external.push(url.href);
          return route.abort();
        }
        const file = url.pathname === "/" ? "page.html" : url.pathname.slice(1);
        const p = file === "page.html" ? path.join(here, file) : path.join(gen, "spike", file);
        return route.fulfill({
          body: readFileSync(p),
          contentType: file.endsWith(".js") ? "text/javascript" : "text/html",
        });
      });
      await page.goto(`${ORIGIN}/`);
      try {
        const r = await page.evaluate(
          ({ base, book }) =>
            (window as unknown as { runSpike: (b: string, k: unknown, n: number) => unknown }).runSpike(base, book, 40),
          { base, book },
        );
        results.push({ size, book: id, ...r, external: external.length, errors: errors.slice(0, 3) });
        console.log(
          size,
          id,
          JSON.stringify(r),
          external.length ? `external=${external.length}` : "",
          errors.length ? `errors=${errors.length}` : "",
        );
      } catch (e) {
        results.push({ size, book: id, base, failed: String(e).slice(0, 300), errors: errors.slice(0, 3) });
        console.log(size, id, base, "FAILED", String(e).slice(0, 300), errors.slice(0, 3));
      }
      await context.close();
    }
  }
}
await browser.close();
writeFileSync(path.join(here, "results.json"), JSON.stringify(results, null, 2) + "\n");

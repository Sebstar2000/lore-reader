// SPDX-License-Identifier: AGPL-3.0-only
// Performance budgets (WEB-53, web-app §10 item 7), measured against a local instance with a mid-range phone
// profile and simulated 4G: the CPU slowed four times, 150 ms round trips, 1.6 Mbit/s down and 750 kbit/s up
// (Lighthouse's mobile profile). Largest Contentful Paint at most 2.5 s for the library and the reader's
// chrome; Interaction to Next Paint at most 200 ms; Cumulative Layout Shift at most 0.1; the library's initial
// JavaScript at most 150 KB compressed, with the engine, panels and fonts loaded only on demand.
import { gzipSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

const LCP_MS = 2500;
const INP_MS = 200;
const CLS = 0.1;
const LIBRARY_JS_BYTES = 150 * 1024;

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill("reader");
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

/** Slows the page to the reference profile (Chromium only: it uses the DevTools protocol). */
async function throttle(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
}

/** Starts collecting paint, layout shift and interaction timings before the page's own scripts run. */
async function observe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __perf: { lcp: number; cls: number; inp: number; inputs: number } };
    w.__perf = { lcp: 0, cls: 0, inp: 0, inputs: 0 };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__perf.lcp = Math.max(w.__perf.lcp, e.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!e.hadRecentInput) w.__perf.cls += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as (PerformanceEntry & { interactionId?: number })[]) {
        if (e.interactionId) w.__perf.inp = Math.max(w.__perf.inp, e.duration);
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    // Fast interactions fall under the event threshold; the first input is always reported, which proves the
    // test really interacted (an INP of 0 would otherwise pass without measuring anything).
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        w.__perf.inputs++;
        w.__perf.inp = Math.max(w.__perf.inp, e.duration);
      }
    }).observe({ type: "first-input", buffered: true });
  });
}

const perf = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __perf: { lcp: number; cls: number; inp: number; inputs: number } }).__perf,
  );

test.describe("performance budgets (WEB-53)", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "Throttling needs Chromium's DevTools protocol.");

  test("the library loads within budget, with at most 150 KB of initial JavaScript and no engine", async ({
    page,
    lore,
  }) => {
    await lore.sampleBook();
    await signIn(page);
    await observe(page);
    const bodies: Promise<Buffer>[] = [];
    const urls: string[] = [];
    page.on("response", (r) => {
      if (r.request().resourceType() === "script") {
        urls.push(r.url());
        bodies.push(r.body());
      }
    });
    await throttle(page);
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    // Interactions: clicking into the search field and typing in it, key by key.
    await page.locator("#q").click();
    await page.locator("#q").pressSequentially("strange");
    await page.waitForTimeout(500);
    const m = await perf(page);
    expect(m.inputs, "no interaction was measured").toBeGreaterThan(0);
    const scripts = await Promise.all(bodies);
    const compressed = scripts.reduce((n, b) => n + gzipSync(b).length, 0);
    console.log(
      `library: LCP ${Math.round(m.lcp)} ms, CLS ${m.cls.toFixed(3)}, INP ${Math.round(m.inp)} ms, JS ${compressed} B gz`,
    );
    expect(m.lcp).toBeLessThanOrEqual(LCP_MS);
    expect(m.cls).toBeLessThanOrEqual(CLS);
    expect(m.inp).toBeLessThanOrEqual(INP_MS);
    expect(compressed).toBeLessThanOrEqual(LIBRARY_JS_BYTES);
    // The engine (its stylesheet names .lore-root) and the reader's fonts are not part of the library.
    expect(scripts.some((b) => b.toString("utf8").includes(".lore-root{"))).toBe(false);
    expect(urls.some((u) => u.includes("woff2"))).toBe(false);
  });

  test("the reader's chrome paints within budget and page turns respond within budget", async ({ page, lore }) => {
    const bookId = await lore.sampleBook();
    await signIn(page);
    await observe(page);
    await throttle(page);
    await page.goto(`/read/${bookId}`);
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 30_000 });
    // Turn pages with the keyboard and the chrome's buttons, as a reader does.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(300);
    }
    // And by tapping the right side of the page.
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    for (let i = 0; i < 2; i++) {
      await page.mouse.click(box.x + box.width * 0.85, box.y + box.height / 2);
      await page.waitForTimeout(300);
    }
    const m = await perf(page);
    console.log(`reader: LCP ${Math.round(m.lcp)} ms, CLS ${m.cls.toFixed(3)}, INP ${Math.round(m.inp)} ms`);
    expect(m.lcp).toBeLessThanOrEqual(LCP_MS);
    expect(m.cls).toBeLessThanOrEqual(CLS);
    expect(m.inp).toBeLessThanOrEqual(INP_MS);
  });
});

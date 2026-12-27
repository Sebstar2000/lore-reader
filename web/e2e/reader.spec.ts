// SPDX-License-Identifier: AGPL-3.0-only
// M07: the web reader (WEB-18 to WEB-25) on the bundled public-domain sample, in every project of
// playwright.config.ts. The engine's own browser tests (engine/e2e) cover pagination coverage and movement in
// depth; these check the reader page around it: chrome, contents, search, settings, deep links and the
// "Mark as read up to here?" question, on desktop and phone.
import type { FrameLocator, Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const text = (page: Page): FrameLocator => page.frameLocator('iframe[title="Book text"]');

/** The current `?at=` locator from the address bar. */
const at = (page: Page): string | null => new URL(page.url()).searchParams.get("at");

async function openReader(page: Page, bookId: string): Promise<void> {
  await page.goto(`/books/${bookId}`);
  await page.getByRole("link", { name: "Read", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/read/${bookId}`));
  await expect(text(page).locator("main p").first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => at(page)).not.toBeNull();
  // Ready: from here the chrome is settled (hidden on compact windows until a tap).
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1);
}

/** Shows the chrome on compact windows, where it hides while reading (WEB-19). */
async function chrome(page: Page): Promise<void> {
  const hidden = page.locator(".chrome-hidden");
  if (!(await hidden.count())) return;
  // A tap in the middle of the page brings the chrome back.
  const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(hidden).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Contents" })).toBeInViewport();
}

test.describe("the web reader (M07)", () => {
  test("M07 done-when: the sample reads to the end in pages and in scrolling, and positions round-trip through the address", async ({
    page,
    lore,
    axe,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts; the noscript test covers its message.");
    test.setTimeout(240_000);
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    await chrome(page);
    await axe(page);

    // Turn pages: each turn moves the address to the new page.
    const first = at(page);
    await page.getByRole("button", { name: "Next page" }).click();
    await expect.poll(() => at(page)).not.toBe(first);
    const second = at(page);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => at(page)).not.toBe(second);
    const third = at(page);

    // A reload opens the same place (the address carries the locator, WEB route map).
    await page.reload();
    await expect(text(page).locator("main p").first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => at(page)).toBe(third);

    // The scrubber jumps near the end, past the reader's point: nothing interrupts, and the footer offers
    // "Mark as read up to here" (WEB-24, SYNC-24).
    await chrome(page);
    const scrubber = page.getByRole("slider", { name: "Position in book" });
    const max = Number(await scrubber.getAttribute("max"));
    await scrubber.fill(String(max - 1));
    await expect(page.getByRole("button", { name: "Mark as read up to here" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Mark as read up to here?" })).toBeHidden();

    // Read to the end with the keyboard in pages, then in scrolling mode. Focus leaves the scrubber first,
    // where arrow keys move the slider (a jump) rather than turn the page.
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Turns pages until a turn no longer moves: the end of the book.
    const atEnd = async (): Promise<void> => {
      for (let i = 0; i < 400; i++) {
        const before = at(page);
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(40);
        if (at(page) !== before) continue;
        await page.waitForTimeout(400);
        if (at(page) === before) return;
      }
      throw new Error("never reached the end");
    };
    await blur();
    await atEnd();

    await chrome(page);
    await page.getByRole("button", { name: "Text and display" }).click();
    const settings = page.getByRole("dialog", { name: "Text and display" });
    await settings.getByRole("radio", { name: "Scrolling" }).check();
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(settings).toBeHidden();
    await expect(text(page).locator("html.lore-scroll")).toHaveCount(1);
    await blur();
    const before = at(page);
    await expect
      .poll(async () => {
        await page.keyboard.press("ArrowLeft");
        return at(page);
      })
      .not.toBe(before);
    await atEnd();
  });

  test("contents mark apparatus, hide unreached titles by default on a progressive book, and jump (WEB-21)", async ({
    page,
    lore,
    axe,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    await chrome(page);
    await page.getByRole("button", { name: "Contents" }).click();
    const toc = page.getByRole("dialog", { name: "Contents" });
    await expect(toc).toBeVisible();
    const items = toc.getByRole("listitem");
    await expect(items.first()).toBeVisible();
    await expect(toc.getByRole("button", { name: /^Section \d+/ }).first()).toBeVisible();
    await expect(toc.locator("[aria-current=location]")).toHaveCount(1);
    await axe(page);
    // Showing all titles is the reader's choice.
    await page.keyboard.press("Escape");
    await expect(toc).toBeHidden();
    await chrome(page);
    await page.getByRole("button", { name: "Text and display" }).click();
    const settings = page.getByRole("dialog", { name: "Text and display" });
    await settings.getByRole("checkbox", { name: "Hide chapter titles I have not reached" }).uncheck();
    await settings.getByRole("button", { name: "Close" }).click();
    await chrome(page);
    await page.getByRole("button", { name: "Contents" }).click();
    const last = toc.getByRole("button").filter({ hasNotText: "Close" }).last();
    await last.click();
    await expect(toc).toBeHidden();
    // After a jump far ahead, "Mark as read up to here" moves the reader's point, so titles up to here are
    // reached.
    await chrome(page);
    await page.getByRole("button", { name: "Mark as read up to here" }).click();
    await chrome(page);
    await expect(page.getByRole("button", { name: "Back to where I was" })).toBeVisible();
  });

  test("search shows earlier matches with context and hides later ones until revealed (WEB-22)", async ({
    page,
    lore,
    axe,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    await chrome(page);
    await page.getByRole("button", { name: "Search in book" }).click();
    const panel = page.getByRole("dialog", { name: "Search in book" });
    // Typing in the field never fires a reader shortcut (WEB-25, WEB-I7): "c" would open the contents.
    await panel.getByRole("searchbox").fill("cane");
    await expect(page.getByRole("dialog", { name: "Contents" })).toBeHidden();
    await panel.getByRole("searchbox").fill("the");
    await panel.getByRole("button", { name: "Search", exact: true }).click();
    await expect(panel.getByText("Matches later in the book are hidden")).toBeVisible();
    const results = panel.getByRole("listitem");
    const early = await results.count();
    expect(early).toBeGreaterThan(0);
    await expect(results.first().locator("mark")).toHaveText(/the/i);
    await axe(page);
    await panel.getByRole("button", { name: "Show matches later in the book" }).click();
    await expect(panel.getByText("Later in the book").first()).toBeVisible();
    expect(await results.count()).toBeGreaterThan(early);
    await results.first().getByRole("button").click();
    await expect(panel).toBeHidden();
  });

  test("settings use named steps, keep the place, and shortcuts change the size (WEB-20, WEB-25)", async ({
    page,
    lore,
    axe,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    for (let i = 0; i < 3; i++) {
      const before = at(page);
      await page.keyboard.press("ArrowRight");
      // The browser can report the new address a moment after the key: a stale one names the page before.
      await expect.poll(() => at(page)).not.toBe(before);
    }
    const place = at(page)!;
    const [blockId, offset] = [place.slice(0, place.lastIndexOf(".")), Number(place.split(".").pop())];
    await chrome(page);
    await page.getByRole("button", { name: "Text and display" }).click();
    const settings = page.getByRole("dialog", { name: "Text and display" });
    await settings.getByRole("button", { name: "Larger text" }).click();
    await settings.getByRole("button", { name: "Larger text" }).click();
    await settings.getByRole("radio", { name: "Sepia" }).check();
    await settings.getByRole("radio", { name: "OpenDyslexic" }).check();
    await expect(settings.getByText("Size 6 of 10")).toBeVisible();
    await axe(page);
    await settings.getByRole("button", { name: "Close" }).click();
    // The block the reader was at is still on screen after the reflow (ENG-I6).
    const block = text(page).locator(`[data-lore-block="${blockId}"]`);
    await expect(block).toBeAttached();
    const visible = await block.evaluate((el, off) => {
      const r = el.getBoundingClientRect();
      const w = el.ownerDocument.documentElement.clientWidth;
      return r.right > 0 && r.left < w && off >= 0;
    }, offset);
    expect(visible).toBe(true);
    await expect(text(page).locator("main")).toHaveCSS("font-size", "22px");
    await page.locator("body").press("-");
    await expect(text(page).locator("main")).toHaveCSS("font-size", "20px");
    // Ctrl and minus is the browser's zoom, never the reader's (WEB-25).
    await page.locator("body").press("Control+-");
    await expect(text(page).locator("main")).toHaveCSS("font-size", "20px");
  });

  test("without scripts the reader says it needs them", async ({ page, lore, javaScriptEnabled }) => {
    test.skip(javaScriptEnabled !== false, "Only for the noscript projects.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    const res = await page.goto(`/read/${bookId}`);
    expect(res!.status()).toBe(200);
    // Playwright parses <noscript> as text when it turns scripts off, so check the markup the server sends.
    expect(await res!.text()).toMatch(/<noscript>.*The reader needs JavaScript/s);
    await expect(page.getByRole("link", { name: /Library/ })).toHaveAttribute("href", "/");
  });

  /** Runs a search for "the" and returns how many matches it shows before the boundary. */
  async function countThe(page: Page): Promise<number> {
    await chrome(page);
    await page.getByRole("button", { name: "Search in book" }).click();
    const panel = page.getByRole("dialog", { name: "Search in book" });
    await panel.getByRole("searchbox").fill("the");
    await panel.getByRole("button", { name: "Search", exact: true }).click();
    await expect(panel.getByText("Matches later in the book are hidden")).toBeVisible();
    const n = await panel.getByRole("listitem").count();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    return n;
  }

  test("a jump without marking as read keeps the point: a page turn after the jump reveals nothing (WEB-24, SYNC-23)", async ({
    page,
    lore,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    const atStart = await countThe(page);
    await chrome(page);
    const frame = page.locator('iframe[title="Book text"]');
    const width = (await frame.boundingBox())!.width;
    await page.getByRole("button", { name: "Contents" }).click();
    const toc = page.getByRole("dialog", { name: "Contents" });
    const lastTitle = toc.getByRole("button").filter({ hasNotText: "Close" }).last();
    await expect(lastTitle).toHaveText(/^Section \d+/);
    const opened = at(page);
    await lastTitle.click();
    // Nothing interrupts the jump now (SYNC-24); wait for it to land before turning the page.
    await expect(toc).toBeHidden();
    await expect.poll(() => at(page)).not.toBe(opened);
    await expect(page.getByRole("button", { name: "Mark as read up to here" })).toBeAttached();
    // On wide windows the contents dock beside the text; closing them widens the text again and the
    // engine reflows on the next frame. A turn before that reflow can land back on the same spread.
    await expect.poll(async () => (await frame.boundingBox())!.width).toBe(width);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const before = at(page);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => at(page)).not.toBe(before);
    // Still hidden: the last title, and every match past the start of the book.
    await chrome(page);
    await page.getByRole("button", { name: "Contents" }).click();
    await expect(lastTitle).toHaveText(/^Section \d+/);
    await page.keyboard.press("Escape");
    expect(await countThe(page)).toBeLessThanOrEqual(atStart);
  });

  test("search while re-reading is bounded at the page on screen, not the furthest point (BND-2)", async ({
    page,
    lore,
    javaScriptEnabled,
  }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    for (let i = 0; i < 8; i++) {
      const before = at(page);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => at(page)).not.toBe(before);
    }
    const ahead = await countThe(page);
    // One press per page, then wait for the address to follow. Pressing again inside the poll could turn
    // two pages before the address caught up on a slow runner and run back into the start of the book.
    for (let i = 0; i < 7; i++) {
      const before = at(page);
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => at(page), { timeout: 10_000 }).not.toBe(before);
    }
    expect(await countThe(page)).toBeLessThan(ahead);
  });
});

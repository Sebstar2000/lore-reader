// SPDX-License-Identifier: AGPL-3.0-only
// M25: the reader's accessibility gate on the web (WEB-51, WEB-52, WEB-55; ENG-39 to ENG-45 through the
// host), in every project of playwright.config.ts: axe-core on the reader in every theme and with every panel
// open, panels docked beside the text on expanded windows, the skip link, keyboard-only reading including
// moving through annotations, reflow at 320 pixels with 200 percent text, and the app manifest.
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const at = (page: Page): string | null => new URL(page.url()).searchParams.get("at");
const text = (page: Page) => page.frameLocator('iframe[title="Book text"]');

async function openReader(page: Page, bookId: string): Promise<void> {
  await page.goto(`/read/${bookId}`);
  await expect(text(page).locator("main p").first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => at(page)).not.toBeNull();
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1);
}

/** Shows the chrome where it hides while reading (compact windows). */
async function chrome(page: Page): Promise<void> {
  if (!(await page.locator(".chrome-hidden").count())) return;
  const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator(".chrome-hidden")).toHaveCount(0);
}

test.describe("reader accessibility (M25)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "The reader needs scripts.");
  });

  test("M25 done-when: axe passes on the reader in every theme and with every panel open (WEB-52, ENG-44)", async ({
    page,
    lore,
    axe,
  }) => {
    test.setTimeout(180_000);
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    await chrome(page);
    for (const theme of ["Paper", "Sepia", "Dark", "True black", "High contrast light", "High contrast dark"]) {
      await page.getByRole("button", { name: "Text and display" }).click();
      const settings = page.getByRole("dialog", { name: "Text and display" });
      const radio = settings.getByRole("radio", { name: theme, exact: true });
      await radio.check();
      await settings.getByRole("button", { name: "Close" }).click();
      await expect(settings).toBeHidden();
      await chrome(page);
      await axe(page);
    }
    for (const [button, name] of [
      ["Contents", "Contents"],
      ["Search in book", "Search in book"],
      ["Notebook", "Notebook"],
      ["Text and display", "Text and display"],
    ] as const) {
      await chrome(page);
      await page.getByRole("button", { name: button }).click();
      const panel = page.getByRole("dialog", { name });
      await expect(panel).toBeVisible();
      // Focus moves into the panel, and Escape returns it to the button that opened it (WEB-52).
      await expect(panel.getByRole("button", { name: "Close" }).or(panel.locator(":focus"))).not.toHaveCount(0);
      await axe(page);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(page.getByRole("button", { name: button })).toBeFocused();
    }
  });

  test("on expanded windows a panel docks beside the text, which reflows and stays usable (WEB-51)", async ({
    page,
    lore,
    isMobile,
  }) => {
    test.skip(isMobile, "Docking is for expanded windows.");
    await page.setViewportSize({ width: 1280, height: 800 });
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    const frame = page.locator('iframe[title="Book text"]');
    const wide = (await frame.boundingBox())!.width;
    await page.getByRole("button", { name: "Contents" }).click();
    const panel = page.getByRole("dialog", { name: "Contents" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: "Close" })).toBeFocused();
    // The text gave the panel its room, and the page beside it still turns.
    await expect.poll(async () => (await frame.boundingBox())!.width).toBeLessThan(wide - 200);
    const panelBox = (await panel.boundingBox())!;
    expect((await frame.boundingBox())!.x + (await frame.boundingBox())!.width).toBeLessThanOrEqual(panelBox.x + 1);
    const before = at(page);
    const box = (await frame.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
    await expect.poll(() => at(page)).not.toBe(before);
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toBeHidden();
    await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(wide - 2);
    // A medium window keeps the panel over the text.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.getByRole("button", { name: "Contents" }).click();
    await expect(panel).toBeVisible();
    expect(await panel.evaluate((d) => d.matches(":modal"))).toBe(true);
  });

  test("keyboard only: skip link, page turns and annotations announced by ] and [ (WEB-52, ENG-41, ENG-45)", async ({
    page,
    lore,
  }) => {
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await openReader(page, bookId);
    await chrome(page);
    // Highlight a passage on the first page with the keyboard-reachable selection toolbar.
    const firstP = text(page).locator("main p").first();
    await firstP.click({ clickCount: 3 });
    await page.getByRole("button", { name: "Highlight yellow" }).click();
    await expect(page.getByRole("toolbar", { name: "Selection" })).toHaveCount(0);
    // Reading positions are sent a few seconds after a move. Wait for that save before reloading: otherwise
    // the reload races the page-close send and can reopen on the first page, with nothing before it.
    const positionSaved = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes("/reading/reports") && r.ok(),
      { timeout: 15_000 },
    );
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await positionSaved;
    await expect(page.getByRole("status").filter({ hasText: /Saving|Not saved/ })).toHaveCount(0);
    // The skip link leads to the book text; from there the keys read. The reader loads the notebook after it
    // opens, so wait for that list before [ looks for the highlight in it.
    const notebookLoaded = page.waitForResponse(
      (r) => r.request().method() === "GET" && r.url().includes("/api/v1/annotations?bookId=") && r.ok(),
      { timeout: 15_000 },
    );
    await page.goto(page.url());
    await notebookLoaded;
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to the book text" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#book-text")).toBeFocused();
    const live = page.locator('.reader [aria-live="polite"]');
    // [ moves nothing when it finds no entry, so pressing again is safe while the list is being applied.
    await expect(async () => {
      await page.keyboard.press("[");
      await expect(live).toContainText("Highlight yellow", { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("[");
    await expect(live).toContainText("No more highlights, notes or bookmarks this way");
  });

  test("at 320 pixels with text at 200 percent nothing scrolls sideways (WEB-52, ENG-43)", async ({ page, lore }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    const sideways = () =>
      page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    for (const path of ["/", `/books/${bookId}`, "/add"]) {
      await page.goto(path);
      expect(await sideways(), path).toBe(false);
    }
    await openReader(page, bookId);
    await chrome(page);
    expect(await sideways(), "reader").toBe(false);
    // Every tool of the reader's bar is on screen, none cut off at the edge.
    for (const name of ["Contents", "Search in book", "Bookmark", "Notebook", "Text and display"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await page.getByRole("button", { name: "Text and display" }).click();
    const settings = page.getByRole("dialog", { name: "Text and display" });
    for (let i = 0; i < 6; i++) await settings.getByRole("button", { name: "Larger text" }).click();
    await expect(settings.getByText("Size 10 of 10")).toBeVisible();
    expect(await sideways()).toBe(false);
    await settings.getByRole("button", { name: "Close" }).click();
    await expect(text(page).locator("main")).toHaveCSS("font-size", "37px");
    const frameSideways = await text(page)
      .locator("html")
      .evaluate((h) => h.ownerDocument.body.scrollLeft > 0 || h.scrollLeft > 0);
    expect(frameSideways).toBe(false);
    expect(await sideways()).toBe(false);
  });

  test("the app has a manifest so phones can add it to the home screen (WEB-55)", async ({ page }) => {
    await page.goto("/sign-in");
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBe("/manifest.webmanifest");
    const res = await page.request.get(href!);
    expect(res.headers()["content-type"]).toContain("application/manifest+json");
    const manifest = (await res.json()) as {
      name: string;
      start_url: string;
      display: string;
      icons: { src: string }[];
    };
    expect(manifest).toMatchObject({ name: "Lore", start_url: "/", display: "standalone" });
    for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok(), icon.src).toBe(true);
  });
});

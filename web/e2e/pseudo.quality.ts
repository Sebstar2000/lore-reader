// SPDX-License-Identifier: AGPL-3.0-only
// The pseudo-locale build (WEB-54, web-app §10 item 10): every UI string is bracketed and about 30 percent
// longer. On the library, a book page, the reader and its panels, any visible text without brackets is a
// string that skipped the message table (book content, which carries the book's `lang`, and the instance's
// and people's names excepted), and nothing may overflow the window or its own box.
import { existsSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

test.use({ webBuild: "build-pseudo" });

const built = existsSync(path.resolve(import.meta.dirname, "../build-pseudo/server/index.js"));

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  await page.locator('input[name="identifier"]').fill("reader");
  await page.locator('input[name="password"]').fill(testPassword);
  await page.locator('main form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/sign-in/);
}

/** Visible text outside the message table, and boxes their text overflows. */
async function audit(page: Page): Promise<{ bare: string[]; overflow: string[] }> {
  return page.evaluate(() => {
    const bare: string[] = [];
    const overflow: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim() ?? "";
      if (!/[A-Za-z]/.test(text)) continue;
      const el = n.parentElement!;
      // Book content carries its language; names and the instance's own name are data, not UI.
      if (el.closest('[lang]:not(html), [translate="no"], script, style, noscript')) continue;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (!box.width || style.visibility === "hidden" || el.closest('[hidden], [aria-hidden="true"]')) continue;
      // Text in an element whose own string is bracketed, or between brackets in a longer line.
      const line = el.textContent ?? "";
      if (!line.includes("⟦")) bare.push(text);
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) overflow.push("the page scrolls sideways");
    for (const el of document.querySelectorAll<HTMLElement>("button, a, label, h1, h2, th, td, dt, dd, legend")) {
      const style = getComputedStyle(el);
      if (style.textOverflow === "ellipsis" || !el.getClientRects().length) continue;
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && style.overflowX !== "visible") {
        overflow.push(`${el.tagName.toLowerCase()}: ${el.textContent?.trim().slice(0, 40)}`);
      }
    }
    return { bare, overflow };
  });
}

test.describe("pseudo-locale build (WEB-54)", () => {
  test.skip(!built, "Build it first: pnpm --filter @lore/web build:pseudo");

  test("library, book page and reader show only message-table strings and nothing clips", async ({ page, lore }) => {
    test.setTimeout(120_000);
    const bookId = await lore.sampleBook();
    await signIn(page);
    // The instance's name and the signed-in person's name are data the pages show as given.
    const data = new Set(["Lore", "reader", "admin"]);
    const check = async (where: string): Promise<void> => {
      const { bare, overflow } = await audit(page);
      expect(
        bare.filter((t) => !data.has(t)),
        `${where}: text outside the message table`,
      ).toEqual([]);
      expect(overflow, `${where}: clipped or overflowing`).toEqual([]);
    };
    await page.goto("/");
    await check("library");
    await page.goto(`/books/${bookId}`);
    await check("book page");
    await page.goto("/add");
    await check("add books");
    await page.goto(`/read/${bookId}`);
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
    // Show the chrome on phones, where it hides while reading.
    if (await page.locator(".chrome-hidden").count()) {
      const box = (await page.locator("iframe").boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    await check("reader");
    for (const key of ["c", "s", "/", "n"]) {
      await page.locator("main#book-text").focus();
      await page.keyboard.press(key);
      await expect(page.locator("dialog[open]"), `panel for ${key}`).toHaveCount(1);
      await check(`reader panel ${key}`);
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
    }
  });
});

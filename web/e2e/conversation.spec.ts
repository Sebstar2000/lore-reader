// SPDX-License-Identifier: AGPL-3.0-only
// M14: the first bounded answer on the web (WEB-19, WEB-23, conversation section 10). The chat provider is a
// stand-in inside the test server that answers by quoting the first passage it was given, so the answer,
// its verified quotation and its citation all come from the real context assembly and screened release.
import type { Page } from "@playwright/test";
import type { ChatRequest } from "../../server/src/ai/adapters/adapter.ts";
import type { Scripted } from "../../server/src/testing/ai.ts";
import { expect, test, testPassword } from "./lore.ts";

/** Quotes the first numbered passage of the context, verbatim, with its handle. */
function grounded(req: ChatRequest): Scripted {
  const ctx = req.parts
    .filter((p) => p.kind === "context")
    .map((p) => p.text)
    .join("\n");
  const m = /^\[(\d+)\](?: \([^)]*\))? (.*)$/m.exec(ctx);
  if (!m) return { text: "The book has not said so yet." };
  const words = m[2]!.split(" ").slice(0, 5).join(" ").replace(/["“”]/g, "");
  return { text: `The book says "${words}" [${m[1]}]. That is all so far.` };
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill("reader");
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

async function openReader(page: Page, bookId: string): Promise<void> {
  await page.goto(`/read/${bookId}`);
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
  if (await page.locator(".chrome-hidden").count()) {
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

test.describe("conversation (M14)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "Conversations need scripts.");
  });

  test("says when AI isn't set up, and reading still works (CONV-46)", async ({ page, lore }) => {
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.getByText("AI isn't set up on this Lore yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("M14 done-when: a reader asks about the page on screen and gets a cited, verified answer", async ({
    page,
    lore,
    axe,
  }) => {
    test.setTimeout(120_000);
    lore.bindChat(grounded);
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.getByText("AI simulation", { exact: true })).toBeVisible();
    await axe(page);
    await page.getByLabel("Your message").fill("What does this page say?");
    await page.getByRole("button", { name: "Send" }).click();
    // The answer streams in, with its quotation checked against the book and its source as a button.
    const cite = page.getByRole("button", { name: /^Source \d+$/ }).first();
    await expect(cite).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("That is all so far.")).toBeVisible();
    await expect(page.locator('[title="Exact quotation"], [aria-label="Exact quotation"]').first()).toBeAttached();
    await axe(page);
    // The conversation is kept and is in the list, named after the first question; it opens again.
    await page.getByRole("button", { name: "Conversations" }).click();
    await page.getByRole("button", { name: /^What does this page say\?/ }).click();
    // The source opens the passage it came from, and the reader can go there. (Going back to an earlier
    // passage in "Where I am" may then hide the later question's title, so the list is checked first.)
    const again = page.getByRole("button", { name: /^Source \d+$/ }).first();
    await again.click();
    const peek = page.getByRole("dialog", { name: /^Source \d+$/ });
    await expect(peek).toBeVisible();
    await peek.getByRole("button", { name: "Go to passage" }).click();
    await expect(peek).toBeHidden();
  });

  test("nothing shows below the message box while a long answer scrolls (WEB-26)", async ({ page, lore }) => {
    test.setTimeout(120_000);
    lore.bindChat(() => ({ text: `${"The book has not said so yet.\n\n".repeat(60)}That is all so far.` }));
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    await page.getByLabel("Your message").fill("What does this page say?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("That is all so far.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
    // The space between the message box and the bottom of the scrolling panel, part way and at the end.
    const gaps = await page.locator("form.composer").evaluate((form) => {
      let body = form.parentElement!;
      while (getComputedStyle(body).overflowY !== "auto") body = body.parentElement!;
      // Whole pixels: a content height with a fraction can leave less than one at the end of the scroll. Adding 0
      // turns the -0 that a fraction below zero truncates to into 0, which the match below tells apart.
      const gap = (): number =>
        Math.trunc(body.getBoundingClientRect().bottom - form.getBoundingClientRect().bottom) + 0;
      body.scrollTop = 200;
      const middle = gap();
      const scrolled = body.scrollTop;
      body.scrollTop = body.scrollHeight;
      return { scrolled, middle, end: gap() };
    });
    expect(gaps).toMatchObject({ scrolled: 200, middle: 0 });
    // Scrolled to the end, a panel of fractional height can stop within a pixel; nothing follows the box there.
    expect(gaps.end).toBeLessThanOrEqual(1);
  });

  test("a conversation started on the whole book keeps that mode once a message is sent (B8)", async ({
    page,
    lore,
  }) => {
    test.setTimeout(120_000);
    lore.bindChat(grounded);
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    const mode = page.getByLabel("Answers use");
    await mode.selectOption({ label: "The whole book" });
    await page.getByRole("button", { name: "Use the whole book" }).click();
    await expect(mode).toHaveValue("whole");
    await page.getByLabel("Your message").fill("What happens in this book?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("That is all so far.")).toBeVisible({ timeout: 30_000 });
    await expect(mode).toHaveValue("whole");
  });
});

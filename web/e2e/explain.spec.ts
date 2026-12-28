// SPDX-License-Identifier: AGPL-3.0-only
// M19 on the web: "Explain this" for selected words (WEB-59, CONV-47). One press asks, the answer marks what
// comes from outside the book, and explanations stay in a conversation of their own. The book is the project's
// own short story and the model a stand-in; no request leaves the process.
import type { Page } from "@playwright/test";
import { expect, selectAnd, test, testPassword } from "./lore.ts";

async function openReader(page: Page, bookId: string, at?: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill("reader");
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  await page.goto(`/read/${bookId}${at ? `?at=${at}` : ""}`);
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
  if (await page.locator(".chrome-hidden").count()) {
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

/** A panel beside the text has a button to close it; a sheet over it goes with Escape too. */
async function close(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByLabel("Your message")).toBeHidden();
}

test.describe("explain this (M19)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "Explanations need scripts.");
    test.setTimeout(120_000);
  });

  test("one press explains the words, apart from the reader's conversations", async ({ page, lore, axe }) => {
    const bookId = await lore.storyBook((req) => ({
      text: req.parts.at(-1)!.text.includes("What does “")
        ? '<outside date="2026">To keep counting is to go on adding things up.</outside> Here it is a warning.'
        : "It has only begun.",
    }));
    const at = await lore.readTo("reader", bookId, "I would keep counting, if I were you");
    await openReader(page, bookId, at);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page.getByLabel("Your message").fill("What is this story?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("It has only begun.")).toBeVisible({ timeout: 30_000 });
    await close(page);

    // Every action is within reach, on a phone too.
    await selectAnd(page, "keep counting", "Copy");
    await selectAnd(page, "keep counting", "Explain this");
    await expect(page.getByText("What does “keep counting” mean here?")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Here it is a warning.")).toBeVisible();
    await expect(page.getByTitle("From outside the book (as of 2026)")).toBeVisible();
    await expect(page.getByText("May add general knowledge from outside the book")).toBeVisible();
    // The talk from before is not mixed in.
    await expect(page.getByText("It has only begun.")).toBeHidden();
    await axe(page);
    await close(page);

    // Ask goes on with the talk, and the explanation is kept in the list.
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText("It has only begun.")).toBeVisible();
    await expect(page.getByText("Here it is a warning.")).toBeHidden();
    await page.getByRole("button", { name: "Conversations" }).click();
    await page.getByRole("button", { name: /^Explanations/ }).click();
    await expect(page.getByText("Here it is a warning.")).toBeVisible();
  });

  test("says when AI isn't set up, and leaves nothing behind (CONV-46)", async ({ page, lore }) => {
    const bookId = await lore.sampleBook();
    await openReader(page, bookId);
    await selectAnd(page, "the", "Explain this");
    await expect(page.getByRole("alert")).toContainText("AI isn't set up on this Lore yet");
    await expect(page.getByLabel("Your message")).toHaveValue("");
    await page.getByRole("button", { name: "Conversations" }).click();
    await expect(page.getByText("Explanations")).toBeHidden();
  });
});

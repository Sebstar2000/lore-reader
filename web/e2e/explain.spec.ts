// SPDX-License-Identifier: AGPL-3.0-only
// M19 on the web: "Explain this" for selected words (WEB-59, CONV-47). One press asks, the answer marks what
// comes from outside the book, and explanations stay in a conversation of their own. The book is the project's
// own short story and the model a stand-in; no request leaves the process.
import type { Page } from "@playwright/test";
import type { ChatRequest } from "../../server/src/ai/adapters/adapter.ts";
import type { Scripted } from "../../server/src/testing/ai.ts";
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

/** The words an explanation is asked for, as the model is given them. */
const selected = (req: ChatRequest): string | undefined =>
  /⟦(?! and ⟧)([^⟧]+)⟧[^⟦]*What do the selected words mean here\?$/.exec(req.parts.at(-1)!.text)?.[1];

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
      text: selected(req)
        ? '<outside date="2026">To keep counting is to go on adding things up.</outside> Here it is a warning. [1]'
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
    await expect(page.getByText("What is meant by “keep counting” here?")).toBeVisible({ timeout: 30_000 });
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

  /** Explains slowly enough for something else to be pressed meanwhile; anything else is answered at once. */
  const slowly = (req: ChatRequest): Scripted => {
    const words = selected(req);
    return words ? { text: `Meaning of ${words}. [1]`, delayMs: 2500 } : { text: "It has only begun." };
  };
  const quote = "I would keep counting, if I were you";

  test("what is pressed while an explanation is written waits for it, and lands where it belongs", async ({
    page,
    lore,
  }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 1200, "Panels are docked on wide windows only.");
    const bookId = await lore.storyBook(slowly);
    await openReader(page, bookId, await lore.readTo("reader", bookId, quote));
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page.getByLabel("Your message").fill("What is this story?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("It has only begun.")).toBeVisible({ timeout: 30_000 });

    // A second word, while the first is explained.
    await selectAnd(page, "keep counting", "Explain this");
    await selectAnd(page, "good many things", "Explain this");
    await expect(page.getByText("Your explanation comes next")).toBeVisible();
    await expect(page.getByText("Meaning of keep counting.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Meaning of good many things.")).toBeVisible({ timeout: 15_000 });

    // A cited passage beside the text leaves the panel open: "Ask" later goes on with the talk.
    await page
      .getByRole("button", { name: /^Source \d+$/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Go to passage" }).click();
    await close(page);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    // The talk was held further on than the passage, so it is folded away there (B5): one exchange, not two.
    await expect(page.getByText("2 messages from later in the book")).toBeVisible();
    await close(page);

    // A passage to ask about belongs to the talk, even when an explanation was being written.
    await page.goto(`/read/${bookId}?at=${await lore.readTo("reader", bookId, quote)}`);
    await selectAnd(page, "keep counting", "Explain this");
    await selectAnd(page, "good many things", "Ask about this passage");
    await expect(page.getByText("It has only begun.")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".composer blockquote")).toHaveText("good many things");
  });

  test("words still waiting when the panel closes are not asked about later", async ({ page, lore }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 1200, "Panels are docked on wide windows only.");
    const asked: string[] = [];
    const bookId = await lore.storyBook((req) => {
      asked.push(selected(req) ?? "");
      return { ...slowly(req), delayMs: 12_000 };
    });
    await openReader(page, bookId, await lore.readTo("reader", bookId, quote));
    await selectAnd(page, "keep counting", "Explain this");
    await expect(page.getByText("Answering…")).toBeVisible();
    // Two more while it is written: the later one takes the earlier one's place, and closing drops it too.
    await selectAnd(page, "good many", "Explain this");
    await selectAnd(page, "good many things", "Explain this");
    await expect(page.getByText("Your explanation comes next")).toBeVisible();
    await close(page);
    // The first is written to its end meanwhile.
    await page.waitForTimeout(13_000);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByLabel("Your message")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    expect(asked).toEqual(["keep counting"]);
  });

  test("focus goes back to the book when the panel closes (WEB-52)", async ({ page, lore }) => {
    const bookId = await lore.storyBook((req) => ({ ...slowly(req), delayMs: 0 }));
    await openReader(page, bookId, await lore.readTo("reader", bookId, quote));
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("title") ?? "");
    for (const way of ["Close", "Escape"]) {
      await selectAnd(page, "keep counting", "Explain this", "Enter");
      await expect(page.getByText("Meaning of keep counting.").last()).toBeVisible({ timeout: 15_000 });
      if (way === "Close") await page.getByRole("button", { name: "Close", exact: true }).press("Enter");
      else await page.keyboard.press("Escape");
      await expect(page.getByLabel("Your message")).toBeHidden();
      await expect.poll(focused).toBe("Book text");
    }
    // Tab goes on from the book, not from the top of the page.
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test("an explanation still being written after a reload does not swallow the next one", async ({ page, lore }) => {
    const bookId = await lore.storyBook(slowly);
    const at = await lore.readTo("reader", bookId, quote);
    await openReader(page, bookId, at);
    await selectAnd(page, "keep counting", "Explain this");
    await expect(
      page.getByText("What is meant by “keep counting” here?").or(page.locator("li.turn.reader")),
    ).toBeVisible();
    // Sent, and not yet answered.
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
    await selectAnd(page, "good many things", "Explain this");
    await expect(page.getByText("Meaning of keep counting.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Meaning of good many things.")).toBeVisible({ timeout: 15_000 });
  });

  test("a card opened after an explanation starts its own conversation", async ({ page, lore }) => {
    const bookId = await lore.storyBook((req) => ({ ...slowly(req), delayMs: 0 }));
    await openReader(page, bookId, await lore.readTo("reader", bookId, quote));
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page.getByLabel("Your message").fill("What is this story?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("It has only begun.")).toBeVisible({ timeout: 30_000 });
    await close(page);
    await selectAnd(page, "keep counting", "Explain this");
    await expect(page.getByText("Meaning of keep counting.")).toBeVisible({ timeout: 15_000 });
    await close(page);
    await selectAnd(page, "Orrow", "Who is this?");
    await page.getByRole("button", { name: /^Ask / }).last().click();
    await expect(page.getByLabel("Your message")).not.toHaveValue("");
    // Long enough for the lists behind it to have come back.
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("It has only begun.")).toBeHidden();
    await expect(page.getByText("Meaning of keep counting.")).toBeHidden();
    await expect(page.locator("li.turn")).toHaveCount(0);
  });

  test("Stop works from the moment it is shown, before the answer has begun", async ({ page, lore }) => {
    const bookId = await lore.storyBook((req) => ({ ...slowly(req), delayMs: 0, chunkDelayMs: 2000 }));
    await openReader(page, bookId, await lore.readTo("reader", bookId, quote));
    // Held back on the way to the server, so nothing has been named to stop yet.
    let send = (): void => {};
    const held = new Promise<void>((done) => (send = done));
    await page.route("**/turns", async (route) => {
      await held;
      await route.continue();
    });
    await selectAnd(page, "keep counting", "Explain this");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stopping…" })).toBeDisabled();
    send();
    await expect(page.getByRole("button", { name: "Stopping…" })).toBeHidden({ timeout: 6000 });
    await expect(page.getByText("Meaning of keep counting.")).toBeHidden();
    // Nothing more comes: the server stopped too.
    await page.waitForTimeout(500);
    await expect(page.getByText("Answering…")).toBeHidden();
  });
});

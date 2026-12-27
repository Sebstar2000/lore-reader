// SPDX-License-Identifier: AGPL-3.0-only
// M18 on the web: talking with a character the reader has met (WEB-27, FIC-2), "Who is this?" from a
// selection (EXP-16 to EXP-18), "Where was I?" for a reader coming back (WEB-58), and the one notice that a
// model may remember a well-known book (FIC-9). The book is the project's own short story, prepared by the
// scripted extraction in the test server; no request leaves the process.
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill("reader");
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

async function openReader(page: Page, bookId: string, at?: string): Promise<void> {
  await page.goto(`/read/${bookId}${at ? `?at=${at}` : ""}`);
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
  if (await page.locator(".chrome-hidden").count()) {
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

/** Select the first occurrence of `text` on the page on screen, as a reader's drag does. */
async function select(page: Page, text: string): Promise<void> {
  const frame = page.frameLocator('iframe[title="Book text"]');
  await frame.locator("body").evaluate((body, wanted) => {
    const doc = body.ownerDocument;
    const walk = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = n.textContent!.indexOf(wanted);
      if (i < 0) continue;
      const r = doc.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + wanted.length);
      const box = r.getBoundingClientRect();
      if (box.width === 0 || box.left < 0 || box.left >= doc.defaultView!.innerWidth) continue;
      const s = doc.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      return;
    }
    throw new Error(`"${wanted}" is not on the page`);
  }, text);
}

/** Select `text` and ask who it is. Opening or closing a panel lays the page out again, which drops a selection. */
async function askWho(page: Page, text: string): Promise<void> {
  const ask = page.getByRole("toolbar").getByRole("button", { name: "Who is this?" });
  await expect(async () => {
    await select(page, text);
    await ask.click({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}

test.describe("characters and coming back (M18)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "These need scripts.");
    test.setTimeout(120_000);
  });

  test("a reader talks with a character they have met, and only those are offered", async ({ page, lore, axe }) => {
    const bookId = await lore.storyBook(() => ({ text: "I keep the books, and I count what comes in." }));
    const at = await lore.readTo("reader", bookId, "I would keep counting, if I were you");
    await signIn(page);
    await openReader(page, bookId, at);
    await page.getByRole("button", { name: "Ask" }).click();
    const voice = page.getByRole("combobox", { name: /^Voice/ });
    await expect(voice).toBeVisible();
    const offered = await voice.locator("option").allTextContents();
    expect(offered.some((x) => x.includes("Ilsabet"))).toBe(true);
    expect(offered.some((x) => x.includes("Fenwick"))).toBe(true);
    // Named in chapter I but not met; and not named at all yet (B9).
    expect(offered.join(" ")).not.toMatch(/Merriwen|Dorran|Callow/);
    await voice.selectOption({ label: offered.find((x) => x.includes("Ilsabet"))!.trim() });
    await expect(page.getByText("They know only what they have seen or been told")).toBeVisible();
    await axe(page);
    await page.getByLabel("Your message").fill("What do you do here?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("I count what comes in.")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".turn.voice .who")).toContainText("Ilsabet");

    // Another voice in the picker does not rename who already spoke.
    await page.getByRole("button", { name: "New conversation" }).click();
    await voice.selectOption({ index: 0 });
    await page.getByRole("button", { name: "Conversations" }).click();
    await page.getByRole("button", { name: /^What do you do here\?/ }).click();
    await expect(page.locator(".turn.voice .who")).toContainText("Ilsabet");
  });

  test("'Who is this?' answers from what has been read, and leads to the passage and the voice", async ({
    page,
    lore,
    axe,
  }) => {
    const bookId = await lore.storyBook(() => ({ text: "Good evening." }));
    const at = await lore.readTo("reader", bookId, "I would keep counting, if I were you");
    await signIn(page);
    await openReader(page, bookId, at);
    await askWho(page, "Orrow");
    const card = page.getByRole("dialog", { name: "Who is this?" });
    await expect(card.getByRole("heading", { level: 3, name: /Fenwick Orrow/ })).toBeVisible();
    await expect(card).not.toContainText("Callow");
    await axe(page);
    await card.getByRole("button", { name: /^Talk with/ }).click();
    await expect(page.getByRole("combobox", { name: /^Voice/ }).locator("option:checked")).toContainText(
      "Fenwick Orrow",
    );
    await page.getByRole("button", { name: "Close" }).first().click();

    // The card's passage opens in the book.
    await askWho(page, "Orrow");
    await card
      .getByRole("button", { name: /^Go to passage/ })
      .first()
      .click();
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1);
  });

  test("'Where was I?' is offered after some days away, once, and opens by hand (WEB-58)", async ({
    page,
    lore,
    axe,
  }) => {
    const bookId = await lore.storyBook(() => ({ text: "Good evening." }));
    const at = await lore.readTo("reader", bookId, "I would keep counting, if I were you", 5);
    await signIn(page);
    await openReader(page, bookId, at);
    const offer = page.getByRole("region", { name: "Where was I?" });
    await expect(offer).toBeVisible();
    await axe(page);
    await offer.getByRole("button", { name: "Remind me" }).click();
    const recap = page.getByRole("dialog", { name: "Where was I?" });
    await expect(recap.getByText(/^Grounded to /)).toBeVisible();
    await expect(recap).toContainText("Ilsabet");
    await expect(recap).not.toContainText(/Dorran|Callow/);
    await axe(page);
    await recap.getByRole("button", { name: "Close" }).click();
    await expect(offer).toBeHidden();

    // Read a moment ago, so not offered again; the contents still lead to it.
    await lore.readTo("reader", bookId, "I would keep counting, if I were you");
    await openReader(page, bookId, at);
    await page.getByRole("button", { name: "Contents" }).click();
    await expect(offer).toBeHidden();
    await page.getByRole("button", { name: "Where was I?" }).click();
    await expect(recap.getByText(/^Grounded to /)).toBeVisible();
  });

  test("what is open beside the text goes when the reader turns back before it (B5, WEB-31)", async ({
    page,
    lore,
  }) => {
    // Beside the text only on wide windows: elsewhere a panel covers the book, so no page turns under it.
    test.skip((page.viewportSize()?.width ?? 0) < 1200, "Panels are docked on wide windows only.");
    const bookId = await lore.storyBook(() => ({ text: "He wrote his name as he wished it read." }));
    const at = await lore.readTo("reader", bookId, "Toverin Haske was Red Callow");
    await signIn(page);
    await openReader(page, bookId, at);
    const turnBack = async (): Promise<void> => {
      await page.locator('iframe[title="Book text"]').focus();
      for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    };
    const returnThere = async (): Promise<void> => {
      await openReader(page, bookId, at);
    };

    await askWho(page, "Red Callow");
    const card = page.getByRole("dialog", { name: "Who is this?" });
    await expect(card.getByRole("heading", { level: 3 })).toContainText("Haske");
    // Looking at what it rests on is not going back: the card stays.
    await card
      .getByRole("button", { name: /^Go to passage/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Back to where I was" }).click();
    await expect(card.getByRole("heading", { level: 3 })).toContainText("Haske");
    // An answer still on its way from the later place does not land on the earlier page either.
    await turnBack();
    await expect(card.getByRole("heading", { level: 3 })).toHaveCount(0);
    await expect(card).not.toContainText("Grounded to VI");

    await returnThere();
    await page.getByRole("button", { name: "Contents" }).click();
    await page.getByRole("button", { name: "Where was I?" }).click();
    const recap = page.getByRole("dialog", { name: "Where was I?" });
    await expect(recap.getByText(/^Grounded to VI\./)).toBeVisible();
    await turnBack();
    await expect(recap.getByText(/^Grounded to V\./)).toBeVisible();
    await expect(recap).not.toContainText("Callow");

    await returnThere();
    await page.getByRole("button", { name: "Ask" }).click();
    await page.getByLabel("Your message").fill("Why Red Callow?");
    await page.getByRole("button", { name: "Send" }).click();
    const answer = page.getByText("He wrote his name as he wished it read.");
    await expect(answer).toBeVisible({ timeout: 30_000 });
    await turnBack();
    await expect(answer).toBeHidden();
    const panel = page.getByRole("dialog", { name: "Ask" });
    await expect(panel).not.toContainText("Why Red Callow?");

    // While an answer is being written, what was said before it goes as well, and stays away when it ends.
    await returnThere();
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(answer).toBeVisible();
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/turns$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.getByLabel("Your message").fill("And Callow again?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(panel).toContainText("And Callow again?");
    await turnBack();
    await expect(panel).not.toContainText("Callow");
    await expect(answer).toBeHidden();
    release();
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(panel).not.toContainText("Callow");
  });

  test("a well-known book says once that an AI may remember it (FIC-9)", async ({ page, lore }) => {
    lore.bindChat(() => ({ text: "Good evening." }));
    const bookId = await lore.sampleBook();
    await signIn(page);
    const notice = page.getByText("This is a well-known book.");
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(notice).toBeVisible();
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.getByText("About these answers")).toBeVisible();
    await expect(notice).toBeHidden();
  });

  test("whoever may edit a book can say it is not a well-known one (FIC-9)", async ({ page, lore }) => {
    lore.bindChat(() => ({ text: "Good evening." }));
    const bookId = await lore.sampleBook();
    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    // The mark is changed before the page's scripts arrive: they must keep the choice, and the section open.
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/books/${bookId}`, { waitUntil: "commit" });
    await page.getByText("Edit details").click();
    const mark = page.getByRole("checkbox", { name: /well-known/i });
    await expect(mark).toBeChecked();
    await mark.uncheck();
    release();
    await page.waitForLoadState("networkidle");
    await expect(mark).not.toBeChecked();
    // Saving posts the form and loads the page again; leaving sooner would cut it off.
    const saved = page.waitForEvent("load");
    await page.getByRole("button", { name: "Save details" }).click();
    await saved;
    await page.goto(`/books/${bookId}`);
    await page.getByText("Edit details").click();
    await expect(mark).not.toBeChecked();
  });
});

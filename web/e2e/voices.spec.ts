// SPDX-License-Identifier: AGPL-3.0-only
// M22 on the web (PHIL-7, PHIL-8, WEB-48): talking with a book's author, ways of talking that label each
// answer, asking about one essay, and the admin's voice and content pages. The chat provider is a stand-in
// inside the test server that quotes what it was given, so citations come from the real assembly.
import type { Page } from "@playwright/test";
import type { ChatRequest } from "../../server/src/ai/adapters/adapter.ts";
import type { Scripted } from "../../server/src/testing/ai.ts";
import { expect, type Lore, test, testPassword } from "./lore.ts";

test.use({ searchable: true });

const requests: ChatRequest[] = [];
const said = (r: ChatRequest | undefined, kind: string): string =>
  (r?.parts ?? [])
    .filter((p) => p.kind === kind)
    .map((p) => p.text)
    .join("\n");

function grounded(req: ChatRequest): Scripted {
  requests.push(req);
  if (said(req, "user").includes("smartphones")) return { text: "The texts don't address this." };
  const m = /^\[(\d+)\](?: \([^)]*\))? (.*)$/m.exec(said(req, "context"));
  return m
    ? { text: `I wrote "${m[2]!.split(" ").slice(0, 5).join(" ")}" [${m[1]}]. That is my view.` }
    : { text: "Nothing to quote." };
}

async function signIn(page: Page, who = "reader"): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(who);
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

async function ask(page: Page, text: string): Promise<void> {
  await page.getByLabel("Your message").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

async function start(page: Page, lore: Lore): Promise<string> {
  requests.length = 0;
  lore.bindChat(grounded);
  const bookId = await lore.essays();
  await signIn(page);
  await openReader(page, bookId);
  return bookId;
}

test.describe("author voice and ways of talking (M22)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "Conversations need scripts.");
  });

  test("M22 done-when: the author cites, says when the text is silent, and labels a challenge", async ({
    page,
    lore,
    axe,
  }) => {
    test.setTimeout(40_000);
    await start(page, lore);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    // The author is there first, with a note on what the voice is: nobody has said who they are yet.
    await expect(page.getByRole("combobox", { name: "Voice", exact: true }).locator("option:checked")).toHaveText(
      "Test Author",
    );
    await expect(page.getByText("The book's position, not the author speaking")).toBeVisible();
    await axe(page);
    await ask(page, "What are we disturbed by, events or judgements?");
    const turns = page.locator(".turn.voice");
    await expect(turns.last()).toContainText("That is my view.", { timeout: 30_000 });
    await expect(turns.last()).toContainText("Test Author");
    await expect(
      turns
        .last()
        .getByRole("button", { name: /^Source \d+, Of / })
        .first(),
    ).toBeVisible();
    await ask(page, "What do you think of smartphones?");
    // The new question comes to the top, so its answer is not left behind the message box.
    await expect(turns.last()).toContainText("The texts don't address this.");
    const [answerEnd, box] = await Promise.all([
      turns
        .last()
        .locator(".who")
        .evaluate((e) => e.getBoundingClientRect().bottom),
      page.locator("form.composer").evaluate((e) => e.getBoundingClientRect().top),
    ]);
    expect(answerEnd).toBeLessThanOrEqual(box);
    await expect(turns.last()).toContainText("The texts don't address this.");
    // A way of talking is chosen per question; it labels the answer and the header, and earlier answers keep theirs.
    await page.getByRole("combobox", { name: "Way of talking" }).selectOption("sparring");
    await expect(page.getByText("Defends the position against your objections.")).toBeVisible();
    await ask(page, "I think events do disturb us.");
    await expect(turns).toHaveCount(3);
    await expect(turns.last()).toContainText("That is my view.");
    await expect(turns.last().locator(".stance")).toHaveText("Challenge");
    await expect(page.locator(".head .stance")).toHaveText("Challenge");
    await expect(turns.first().locator(".stance")).toHaveCount(0);
    await axe(page);
    // It is still labelled when the conversation is opened again.
    await page.reload();
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(turns.last().locator(".stance")).toHaveText("Challenge");
    await expect(page.locator(".speaker")).toContainText("Test Author");
  });

  test("the book makes the strongest case, labelled Steelman", async ({ page, lore, axe }) => {
    test.setTimeout(40_000);
    await start(page, lore);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Voice", exact: true })
      .selectOption({ label: "The book: The Garden Essays" });
    await page.getByRole("combobox", { name: "Way of talking" }).selectOption("steelman");
    // Outside arguments are said before anything is sent, with a way to keep to the book.
    await expect(page.getByText("May add arguments from outside the book")).toBeVisible();
    await axe(page);
    await ask(page, "Why examine each judgement?");
    await expect(page.locator(".turn.voice").last()).toContainText("That is my view.", { timeout: 30_000 });
    await expect(page.locator(".turn.voice .stance")).toHaveText("Steelman");
    await expect(page.locator(".head .stance")).toHaveText("Steelman");
    expect(said(requests.at(-1), "system")).toContain("Take a steelman stance");
    expect(said(requests.at(-1), "system")).not.toContain("Do not add knowledge from outside the book");
    await page.getByLabel("From the book only").check();
    await expect(page.getByText("Answers from the book's text only")).toBeVisible();
    await ask(page, "And why look at them again?");
    await expect(page.locator(".turn.voice")).toHaveCount(2);
    await expect(page.locator(".turn.voice").last()).toContainText("That is my view.", { timeout: 30_000 });
    expect(said(requests.at(-1), "system")).toContain("Do not add knowledge from outside the book");
  });

  test("asks about one essay from the contents, and keeps to it when told to", async ({ page, lore, axe }) => {
    test.setTimeout(40_000);
    await start(page, lore);
    await page.getByRole("button", { name: "Contents" }).click();
    await page.getByRole("button", { name: "Ask about Of Company" }).click();
    await expect(page.locator(".composer").getByText("About Of Company")).toBeVisible();
    await page.getByLabel("Answer from this part only").check();
    await axe(page);
    await ask(page, "What does it say about friends?");
    const turn = page.locator(".turn.voice").last();
    await expect(turn).toContainText("That is my view.", { timeout: 30_000 });
    await expect(turn.getByRole("button", { name: /^Source \d+, Of Company$/ }).first()).toBeVisible();
    await expect(page.locator(".turn.reader")).toContainText("About Of Company only");
    expect(said(requests.at(-1), "user")).toContain('The reader is asking about "Of Company".');
    expect(said(requests.at(-1), "context")).not.toContain("Ostrel says");
    await page.getByRole("button", { name: "Stop asking about this part" }).click();
    await expect(page.locator(".composer").getByText("About Of Company")).toBeHidden();
  });
});

test.describe("voice and content policy pages (WEB-48)", () => {
  test("an admin switches voices off for the library and for a book", async ({ page, lore, axe }) => {
    test.setTimeout(40_000);
    const bookId = await lore.essays();
    await signIn(page, "admin");
    await page.goto("/admin");
    await page.getByRole("link", { name: "Voices and content" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Voices and content" })).toBeVisible();
    await axe(page);
    await page.getByLabel("Challenge", { exact: true }).check();
    await page.getByLabel("Let living authors").uncheck();
    await page.getByLabel("What to show a reader").fill("Call the harbour line.");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(page.getByLabel("Challenge", { exact: true })).toBeChecked();
    await expect(page.getByLabel("Let living authors")).not.toBeChecked();
    await expect(page.getByLabel("What to show a reader")).toHaveValue("Call the harbour line.");
    await page.getByRole("link", { name: "The Garden Essays" }).click();
    await expect(page.getByText("(off for the whole library)")).toHaveCount(2);
    await page.getByLabel("Authors").check();
    await axe(page);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    const db = lore.app.instance.db;
    const row = db.prepare(`SELECT body FROM content_policies WHERE scope = ?`).get(bookId) as { body: string };
    expect(JSON.parse(row.body)).toMatchObject({ disabledIdentities: ["author"], accusedEnabled: false });
  });

  test("a book's people stay hidden until the warning is clicked through", async ({ page, lore, axe }) => {
    test.setTimeout(40_000);
    const bookId = await lore.essays();
    await signIn(page, "admin");
    await page.goto(`/admin/policy/${bookId}`);
    await expect(page.getByText("it can spoil the book")).toBeVisible();
    await expect(page.getByText("Test Author")).toHaveCount(0);
    await page.getByRole("button", { name: "Show the people in this book" }).click();
    await expect(page.getByText("Not confirmed by an admin")).toBeVisible();
    await axe(page);
    await page.getByLabel("Who Test Author is").selectOption("historical");
    await page.getByRole("button", { name: "Save (Test Author)" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(page.getByLabel("Who Test Author is")).toHaveValue("historical");
    await expect(page.getByText("Not confirmed by an admin")).toHaveCount(0);
    // Nothing about it on the next visit until the warning is clicked through again.
    await page.goto(`/admin/policy/${bookId}`);
    await expect(page.getByText("Test Author")).toHaveCount(0);
  });
});

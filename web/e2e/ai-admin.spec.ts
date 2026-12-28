// SPDX-License-Identifier: AGPL-3.0-only
// M28a (AI admin pages, brought forward from M28): an admin adds a provider with a key that is never shown
// again, chooses a model for conversations and for preparing books (acknowledging the data notes), tests
// it, sets the monthly budget, approves a planned run after seeing its estimate and the full-text notice,
// and removes the key. The provider is a stand-in in the server process, so nothing leaves the machine.
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

test.use({ facets: true });

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

// Not a real key: what the admin pastes, which must never come back in a page.
const firstKey = "e2e-first-pasted-value";
const secondKey = "e2e-second-pasted-value";

async function bind(page: Page, role: string, ack: boolean): Promise<void> {
  const section = page.getByRole("region", { name: role });
  await section.getByLabel("Provider", { exact: true }).selectOption({ label: "Hosted test" });
  await section.getByLabel("Model", { exact: true }).selectOption("fake:chat-a");
  await section.getByRole("button", { name: "Use this model" }).click();
  if (ack) {
    const notes = page.getByRole("region", { name: role });
    await expect(notes.getByText(/may train on what it is sent unless the account opts out/)).toBeVisible();
    // Switching the model after reading the notes does not carry the acknowledgement over: they come back.
    await notes.getByLabel("Model", { exact: true }).selectOption("fake:chat-b");
    await notes.getByLabel("I have read this and want to use this model").check();
    await notes.getByRole("button", { name: "Use this model" }).click();
    await expect(page.getByRole("heading", { name: "Read the provider's data notes first" })).toBeVisible();
    await expect(page.getByText(`${role}: saved.`)).toHaveCount(0);
    // Back to the first model: the notes shown are now for that model, so this acknowledgement counts.
    const again = page.getByRole("region", { name: role });
    await expect(again.getByLabel("Model", { exact: true })).toHaveValue("fake:chat-b");
    await again.getByLabel("Model", { exact: true }).selectOption("fake:chat-a");
    await again.getByLabel("I have read this and want to use this model").check();
    await again.getByRole("button", { name: "Use this model" }).click();
    await expect(page.getByRole("heading", { name: "Read the provider's data notes first" })).toBeVisible();
    const last = page.getByRole("region", { name: role });
    await expect(last.getByLabel("Model", { exact: true })).toHaveValue("fake:chat-a");
    await last.getByLabel("I have read this and want to use this model").check();
    await last.getByRole("button", { name: "Use this model" }).click();
  }
  await expect(page.getByText(`${role}: saved.`)).toBeVisible();
}

test("M28a: keys are write-only, a model is bound and tested, the budget is set and a run is approved", async ({
  page,
  axe,
  lore,
}) => {
  test.setTimeout(120_000);
  lore.fakeModel();
  const bookId = await lore.sampleBook();
  await signIn(page, "admin");

  await page.goto("/admin");
  await page.getByRole("link", { name: "AI providers" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "AI providers" })).toBeVisible();
  await expect(page.getByText(/No providers yet/)).toBeVisible();
  await axe(page);

  // A refused form never sends the pasted key back to the page. (The address passes the browser's own URL
  // check, so the server refuses it.)
  await page.getByLabel("Name", { exact: true }).fill("Hosted test");
  await page.getByLabel("API address").fill("ftp://ai.example.org/v1");
  await page.getByLabel("Key (optional)").fill(firstKey);
  await page.getByRole("button", { name: "Add provider" }).click();
  await expect(page.getByText("This isn't valid.")).toBeVisible();
  expect(await page.content()).not.toContain(firstKey);
  await expect(page.getByLabel("Key (optional)")).toHaveValue("");
  await expect(page.getByLabel("API address")).toHaveValue("ftp://ai.example.org/v1");

  await page.getByLabel("Name", { exact: true }).fill("Hosted test");
  await page.getByLabel("API address").fill("https://ai.example.org/v1");
  await page.getByLabel("Key (optional)").fill(firstKey);
  await page.getByRole("button", { name: "Add provider" }).click();
  await expect(page.getByText("Hosted test added.")).toBeVisible();
  await expect(page.getByText(/^Key saved on /)).toBeVisible();
  expect(await page.content()).not.toContain(firstKey);
  await expect(page.getByLabel(/^New key/)).toHaveValue("");
  await axe(page);

  await bind(page, "Conversations", true);
  await bind(page, "Preparing books", false);
  await expect(page.getByText(/^Uses chat-a through Hosted test\./)).toHaveCount(2);

  await page.getByRole("button", { name: "Test (Conversations)" }).click();
  await expect(page.getByText(/^Conversations: worked\. chat-a answered in/)).toBeVisible();

  // A provider turned off leaves its roles unusable, and the page says so.
  await page.getByRole("button", { name: "Turn off (Hosted test)" }).click();
  await expect(page.getByText(/^Not working right now/)).toHaveCount(2);
  await page.getByRole("button", { name: "Turn on (Hosted test)" }).click();
  await expect(page.getByText(/^Not working right now/)).toHaveCount(0);

  await page.getByLabel(/^New key/).fill(secondKey);
  await page.getByRole("button", { name: "Replace key (Hosted test)" }).click();
  await expect(page.getByText("Key for Hosted test saved. It won't be shown again.")).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(firstKey);
  expect(html).not.toContain(secondKey);

  await page.goto("/admin/budget");
  await expect(page.getByRole("heading", { level: 1, name: "AI budget" })).toBeVisible();
  await page.getByLabel("Monthly limit").fill("3");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  // The amount is formatted in the page's locale, by the server and again by the browser once the page
  // hydrates; WebKit may put a space between the symbol and the number, so any separator is accepted.
  await expect(page.getByText(/^Spent .+ of .*3\.00 this month\.$/)).toBeVisible();
  // The provider test is a recorded call (AI-28), so this month's table has a row for it.
  await expect(page.getByRole("rowheader", { name: "Conversations" })).toBeVisible();
  await axe(page);

  lore.planFacet(bookId);
  await page.goto("/admin/jobs");
  await expect(page.getByRole("heading", { level: 1, name: "AI jobs and approvals" })).toBeVisible();
  const waiting = page.locator("section.card").first();
  await expect(waiting.getByText("Preparing: narrative · Waiting")).toBeVisible();
  await expect(waiting.getByText(/^Estimated cost: /)).toBeVisible();
  // Where the text goes comes from the server's preview of the approval (D27).
  await expect(waiting.getByText("Approving sends this book's full text to:")).toBeVisible();
  await expect(waiting.getByText("Hosted test (chat-a): Preparing books")).toBeVisible();
  await axe(page);
  await waiting.getByRole("button", { name: /^Approve \(/ }).click();
  await expect(page.getByText("Approved. The job starts shortly.")).toBeVisible();
  await expect(page.getByText("Nothing is waiting.")).toBeVisible();

  await page.goto("/admin/ai");
  await page.getByRole("button", { name: "Remove key (Hosted test)" }).click();
  await expect(page.getByText(/^Key for Hosted test removed\./)).toBeVisible();
  await expect(page.getByText("No key saved.")).toBeVisible();
});

test("the suggested model is preselected through OpenRouter, and used only once saved", async ({ page, lore, axe }) => {
  await signIn(page, "admin");
  await page.goto("/admin/ai");
  const model = "openrouter:deepseek/deepseek-v4.1-flash-1214";
  const add = async (name: string, url: string): Promise<void> => {
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("API address").fill(url);
    await page.getByRole("button", { name: "Add provider" }).click();
    await expect(page.getByText(`${name} added.`)).toBeVisible();
  };
  await add("Another host", "https://ai.example.org/v1");
  await add("Router", "https://openrouter.ai/v1");

  for (const role of ["Conversations", "Preparing books"]) {
    const section = page.getByRole("region", { name: role });
    await expect(section.getByText(/^Suggested: deepseek\/deepseek-v4\.1-flash-1214/)).toBeVisible();
    await expect(section.getByLabel("Model", { exact: true })).toHaveValue(model);
    await expect(section.getByLabel("Provider", { exact: true }).locator("option:checked")).toHaveText("Router");
  }
  await axe(page);
  expect(lore.app.ai.providers.bindings()).toEqual([]);

  // Saving still asks about the data notes first.
  const chat = page.getByRole("region", { name: "Conversations" });
  await chat.getByRole("button", { name: "Use this model" }).click();
  await chat.getByRole("checkbox").check();
  expect(lore.app.ai.providers.binding("chat")).toBeUndefined();
  await chat.getByRole("button", { name: "Use this model" }).click();
  await expect(chat.getByText(/^Uses deepseek\/deepseek-v4\.1-flash-1214 through Router\./)).toBeVisible();
  await expect(chat.getByText(/^Suggested:/)).toHaveCount(0);
  expect(lore.app.ai.providers.binding("chat")?.modelId).toBe(model);
});

test("the admin choosing the model that prepares books sees what it is sent, and can stop the import check (LIB-22)", async ({
  page,
  lore,
  axe,
}) => {
  await signIn(page, "admin");
  await page.goto("/admin/ai");
  const section = page.getByRole("region", { name: "Preparing books" });
  // Before any model is chosen: private books, the samples and the full text are all named.
  await expect(section.getByText(/private books included/)).toBeVisible();
  await expect(section.getByText("When a book is prepared: its full text.")).toBeVisible();
  await expect(section.getByText(/This check is on\./)).toBeVisible();
  await section.getByRole("link", { name: "library settings" }).click();

  await page.getByLabel("Check new books with AI").uncheck();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(page.getByLabel("Check new books with AI")).not.toBeChecked();
  expect(lore.app.instance.settings.get("library.aiCheck")).toBe(false);

  await page.getByRole("link", { name: "See or change the AI provider" }).click();
  await expect(section.getByText(/This check is off, so nothing is sent when a book is added\./)).toBeVisible();
  await axe(page);
});

test("what an admin types before the page's scripts arrive is kept", async ({ page, javaScriptEnabled }) => {
  test.skip(!javaScriptEnabled, "nothing replaces the fields without scripts");
  await signIn(page, "admin");
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/admin/ai", { waitUntil: "commit" });
  await page.getByLabel("Name", { exact: true }).fill("Typed early");
  await page.getByLabel("API address").fill("https://ai.example.org/v1");
  release();
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed early");
  await expect(page.getByLabel("API address")).toHaveValue("https://ai.example.org/v1");
});

test("a spending limit typed before the page's scripts arrive is kept", async ({ page, javaScriptEnabled }) => {
  test.skip(!javaScriptEnabled, "nothing replaces the fields without scripts");
  await signIn(page, "admin");
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/admin/budget", { waitUntil: "commit" });
  const stop = page.getByRole("checkbox").first();
  const was = await stop.isChecked();
  await page.getByLabel("Monthly limit").fill("3");
  await stop.setChecked(!was);
  release();
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Monthly limit")).toHaveValue("3");
  await expect(stop).toBeChecked({ checked: !was });
});

test("M28a: members and other sites cannot use the AI admin actions", async ({ page, lore, baseURL }) => {
  lore.fakeModel();
  await signIn(page, "reader");
  const actions = [
    "/admin/ai?/addProvider",
    "/admin/ai?/saveKey",
    "/admin/ai?/removeKey",
    "/admin/ai?/toggle",
    "/admin/ai?/bind",
    "/admin/ai?/unbind",
    "/admin/ai?/test",
    "/admin/budget?/save",
    "/admin/jobs?/approve",
    "/admin/jobs?/cancel",
    "/admin/jobs?/approveShown",
  ];
  const form = { name: "x", baseUrl: "https://ai.example.org/v1", limit: "100", currency: "USD", role: "chat" };
  for (const path of actions) {
    const r = await page.request.post(path, { form, headers: { origin: baseURL! }, maxRedirects: 0 });
    expect(r.status(), path).toBe(403);
  }
  await page.context().clearCookies();
  await signIn(page, "admin");
  for (const path of actions) {
    const r = await page.request.post(path, {
      form,
      headers: { origin: "https://elsewhere.example" },
      maxRedirects: 0,
    });
    expect(r.status(), path).toBe(403);
  }
  expect(lore.app.ai.providers.list()).toEqual([]);
  expect(lore.app.ai.budgets.instance().limit).not.toBe(100);
});

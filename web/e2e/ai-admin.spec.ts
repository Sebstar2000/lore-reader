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
  await section.getByLabel("Provider").selectOption({ label: "Hosted test" });
  await section.getByLabel("Model").selectOption("fake:chat-a");
  await section.getByRole("button", { name: "Use this model" }).click();
  if (ack) {
    const again = page.getByRole("region", { name: role });
    await expect(again.getByText(/may train on what it is sent unless the account opts out/)).toBeVisible();
    await again.getByLabel("I have read this and want to use this model").check();
    await again.getByRole("button", { name: "Use this model" }).click();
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
  await expect(page.getByText(/^Spent .+ of \S*3\.00 this month\.$/)).toBeVisible();
  // The provider test is a recorded call (AI-28), so this month's table has a row for it.
  await expect(page.getByRole("rowheader", { name: "Conversations" })).toBeVisible();
  await axe(page);

  lore.planFacet(bookId);
  await page.goto("/admin/jobs");
  await expect(page.getByRole("heading", { level: 1, name: "AI jobs and approvals" })).toBeVisible();
  const waiting = page.locator("section.card").first();
  await expect(waiting.getByText("Preparing: narrative · Waiting")).toBeVisible();
  await expect(waiting.getByText(/^Estimated cost: /)).toBeVisible();
  await expect(waiting.getByText("Approving sends this book's full text to Hosted test.")).toBeVisible();
  await axe(page);
  await waiting.getByRole("button", { name: /^Approve \(/ }).click();
  await expect(page.getByText("Approved. The job starts shortly.")).toBeVisible();
  await expect(page.getByText("Nothing is waiting.")).toBeVisible();

  await page.goto("/admin/ai");
  await page.getByRole("button", { name: "Remove key (Hosted test)" }).click();
  await expect(page.getByText(/^Key for Hosted test removed\./)).toBeVisible();
  await expect(page.getByText("No key saved.")).toBeVisible();
});

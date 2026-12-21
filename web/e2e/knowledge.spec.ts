// SPDX-License-Identifier: AGPL-3.0-only
// Book knowledge (part of WEB-47): an admin sees a book's knowledge facets and their state, plans a run,
// and finds it waiting for approval on the AI jobs page. Planning never approves (ING-14, D27). The model
// is a stand-in in the server process, so nothing leaves the machine.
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

test("an admin plans a book's knowledge run and it waits for approval", async ({ page, axe, lore, baseURL }) => {
  test.setTimeout(90_000);
  lore.fakeModel();
  const bookId = await lore.sampleBook();
  await signIn(page, "admin");
  const r = await page.request.put(`/api/v1/books/${bookId}/profile`, {
    data: { profileId: "fiction" },
    headers: { origin: baseURL! },
  });
  expect(r.status()).toBe(200);

  await page.goto("/admin");
  await page.getByRole("link", { name: "Book knowledge" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Book knowledge" })).toBeVisible();
  const card = page.locator("section.card").first();
  await expect(card.getByText(/^Profile: Fiction/)).toBeVisible();
  await expect(card.getByRole("heading", { name: /^Story knowledge/ })).toBeVisible();
  await axe(page);

  // Bound after the page loaded: planning reads the live binding, so no reload is needed.
  lore.bindExtract();
  await card.getByRole("button", { name: /^Plan a run/ }).click();
  await expect(page.getByText(/^Planned\. Check its estimate and approve it/)).toBeVisible();
  await expect(page.getByText("Waiting for approval on the AI jobs page.")).toBeVisible();
  await axe(page);

  await page.getByRole("link", { name: "AI jobs and approvals" }).first().click();
  const waiting = page.locator("section.card").first();
  await expect(waiting.getByText("Preparing: narrative · Waiting")).toBeVisible();
  await expect(waiting.getByText(/^Estimated cost: /)).toBeVisible();
});

test("members and other sites cannot plan knowledge runs", async ({ page, lore, baseURL }) => {
  const bookId = await lore.sampleBook();
  await signIn(page, "reader");
  const form = { book: bookId, facet: "narrative" };
  const member = await page.request.post("/admin/knowledge?/plan", {
    form,
    headers: { origin: baseURL! },
    maxRedirects: 0,
  });
  expect(member.status()).toBe(403);
  await page.context().clearCookies();
  await signIn(page, "admin");
  const foreign = await page.request.post("/admin/knowledge?/plan", {
    form,
    headers: { origin: "https://elsewhere.example" },
    maxRedirects: 0,
  });
  expect(foreign.status()).toBe(403);
  expect(lore.app.ingestion.jobs.open(bookId, "extract", "narrative")).toBeFalsy();
});

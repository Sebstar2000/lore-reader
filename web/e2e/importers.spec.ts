// SPDX-License-Identifier: AGPL-3.0-only
// M20: an admin enables the Project Gutenberg importer and downloads its catalogue; a reader finds a book
// in it, reviews it and adds it, and the book page shows its rights label and provenance. The source is a
// fake in the server process (e2e/lore.ts), so nothing leaves the machine.
import type { Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

test("M20 done-when: an admin enables the source, and a listed book is imported with provenance and the rights label", async ({
  page,
  axe,
  lore,
}) => {
  test.setTimeout(120_000);
  await signIn(page, "admin");
  await page.goto("/admin");
  await page.getByRole("link", { name: "Public-domain sources" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Public-domain sources" })).toBeVisible();
  await expect(page.getByText(/catalogue has not been downloaded yet/)).toBeVisible();
  await axe(page);
  await page.getByLabel("Readers can add books from Project Gutenberg").check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.getByRole("button", { name: /Download the catalogue now/ }).click();
  await expect(page.getByText(/catalogue is downloading/)).toBeVisible();
  await lore.app.importers.idle();
  await page.goto("/admin/importers");
  await expect(page.getByText(/Catalogue: 4 books/)).toBeVisible();

  await page.goto("/add");
  await page.getByRole("link", { name: "Find a free book from Project Gutenberg" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Find a free book from Project Gutenberg" })).toBeVisible();
  const search = page.getByRole("search");
  await search.getByLabel(/Search titles, authors and subjects/).fill("bacon essays");
  await search.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("1 book", { exact: true })).toBeVisible();
  await expect(page.getByText("The Essays or Counsels, Civil and Moral", { exact: true })).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: /Add to the library/ }).click();

  // The job page refreshes itself until the file is in, then opens the usual review.
  await expect(page.getByRole("heading", { level: 1, name: "Check the book" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("The Essays or Counsels, Civil and Moral");
  await page.getByRole("button", { name: "Add to the shelf" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "The Essays or Counsels, Civil and Moral" })).toBeVisible();
  await expect(page.getByText("Public domain · Project Gutenberg").first()).toBeVisible();
  await expect(page.getByText("Public domain in the US; check your country.")).toBeVisible();
  await expect(page.getByText(/Project Gutenberg no\. 575 \(eBook #575, released June 1, 1996/)).toBeVisible();
  await expect(page.getByText("source licence footer")).toBeVisible();
  await axe(page);

  // The search now links to the book instead of offering it again.
  await page.goto("/add/gutenberg?q=bacon");
  await expect(page.getByRole("link", { name: /Already here/ })).toBeVisible();
});

test("a reader cannot use a source an admin has not enabled", async ({ page }) => {
  await signIn(page, "reader");
  await page.goto("/add");
  await expect(page.getByRole("link", { name: /Find a free book/ })).toHaveCount(0);
  const r = await page.goto("/add/gutenberg");
  expect(r?.status()).toBe(404);
});

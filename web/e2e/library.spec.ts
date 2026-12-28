// SPDX-License-Identifier: AGPL-3.0-only
// M05: the library, adding books with preflight, the book page and the admin pages, in every project of
// playwright.config.ts (desktop, phone and tablet, with scripts on and off).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { zipEpubDirectory } from "../../server/src/library/zip-write.ts";
import { buildEpub } from "../../server/src/testing/zip.ts";
import { expect, setupToken, test, testPassword } from "./lore.ts";

const fixtures = path.resolve(import.meta.dirname, "../../fixtures/books");

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

/** A fixture EPUB written to a temporary file, for the file input. */
function epubFile(name: string): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "lore-e2e-"));
  const file = path.join(dir, `${name}.epub`);
  writeFileSync(file, zipEpubDirectory(path.join(fixtures, name, "epub")));
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test.describe("setup with the sample book (WEB-9, M05)", () => {
  test.use({ setupDone: false });

  test("the library shows the sample book with its cover and public-domain label", async ({ page, axe }) => {
    await page.goto("/setup");
    await expect(page.getByLabel(/Add a sample book/)).toBeChecked();
    await page.getByLabel("Setup token").fill(setupToken);
    await page.getByLabel("Username").fill("keeper");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create admin account" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible({ timeout: 30_000 });

    const card = page.getByRole("listitem").filter({ hasText: "Strange Case of Dr Jekyll and Mr Hyde" });
    await expect(card).toBeVisible();
    await expect(card.getByText(/^Public domain/)).toBeVisible();
    const cover = card.locator("img");
    await expect(cover).toBeVisible();
    // The cover is an image the browser can draw: a 200 with an image type, not just an element.
    const res = await page.request.get((await cover.getAttribute("src"))!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toMatch(/^image\//);
    await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await axe(page);
  });
});

test.describe("adding a book (M05)", () => {
  test("M05 done-when: a member uploads an EPUB, edits the title in preflight, confirms, and the book is on the shelf with its identifiers", async ({
    page,
    axe,
    javaScriptEnabled,
  }) => {
    test.setTimeout(90_000);
    const { file, cleanup } = epubFile("wilde-earnest");
    try {
      await signIn(page, "reader");
      await page.getByRole("link", { name: "Add books" }).first().click();
      await expect(page.getByRole("heading", { level: 1, name: "Add books" })).toBeVisible();
      // Whoever uploads is told that samples may go to the AI provider, private books included (LIB-22).
      await expect(
        page.getByText(/samples of each book, private ones included, may go to the AI service/),
      ).toBeVisible();
      await axe(page);

      await page.getByLabel("Book files").setInputFiles(file);
      await page.getByRole("button", { name: "Upload" }).click();
      if (javaScriptEnabled !== false) {
        // With scripts, the upload shows progress and then a link to the preflight once converted.
        await page.getByRole("link", { name: "Check wilde-earnest.epub" }).click({ timeout: 60_000 });
      }
      await expect(page.getByRole("heading", { level: 1, name: "Check the book" })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByLabel("Title", { exact: true })).toHaveValue("The Importance of Being Earnest");
      await axe(page);

      await page.getByLabel("Title", { exact: true }).fill("Earnest, Edited in Preflight");
      await page.getByRole("button", { name: "Add to the shelf" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "Earnest, Edited in Preflight" })).toBeVisible();
      await expect(page.getByRole("definition").getByText("urn:lore-fixture:wilde-earnest")).toBeVisible();
      await axe(page);

      await page.getByRole("link", { name: "Library" }).first().click();
      await expect(page.getByRole("link", { name: "Earnest, Edited in Preflight" })).toBeVisible();
    } finally {
      cleanup();
    }
  });

  test("preflight lists the units, joins one to the one before, and rejects them (LIB-23)", async ({ page, axe }) => {
    test.setTimeout(90_000);
    const { file, cleanup } = epubFile("bacon-essays");
    try {
      await signIn(page, "admin");
      const r = await page.request.post("/api/v1/imports?fileName=essays.epub&visibility=library", {
        headers: { origin: new URL(page.url()).origin, "content-type": "application/epub+zip" },
        data: readFileSync(file),
      });
      expect(r.status()).toBe(202);
      await page.goto(`/imports/${((await r.json()) as { id: string }).id}`);
      await expect(page.getByRole("button", { name: "Add to the shelf" })).toBeVisible({ timeout: 60_000 });
      const units = page.getByRole("group", { name: "Essays, poems and entries" });
      await expect(units.getByText("59 units")).toBeVisible();
      await expect(page.getByRole("option", { name: /per-unit/ })).toHaveCount(1);
      await units.getByText("59 units").click();
      await axe(page);
      // Untick the second start: that essay joins the first.
      await units.getByRole("checkbox").nth(2).uncheck();
      await page.getByRole("button", { name: "Save details" }).click();
      await expect(page.getByRole("group", { name: "Essays, poems and entries" }).getByText("58 units")).toBeVisible();
      // Reject them all: the book reads as prose and per-unit is no longer offered.
      await page.getByLabel("Keep these units").uncheck();
      await page.getByRole("button", { name: "Save details" }).click();
      await expect(page.getByText("No units: the book reads as continuous prose.")).toBeVisible();
      await expect(page.getByRole("option", { name: /per-unit/ })).toHaveCount(0);
    } finally {
      cleanup();
    }
  });

  test("preflight says what the AI check changed, and the reader can change it back (LIB-22)", async ({
    page,
    axe,
    lore,
  }) => {
    test.setTimeout(90_000);
    lore.bindChat((req) => {
      const asked = req.parts.map((p) => p.text).join("\n");
      const kind = asked.includes("What kind of book")
        ? "fiction"
        : asked.includes("Section title: The Writer at Home")
          ? "back"
          : "main";
      return { text: JSON.stringify({ kind, confidence: 0.95 }) };
    });
    lore.bindExtract();
    const text = "<p>Tamsin Reed walked out along the weir, and the boats lay still on the river that day.</p>".repeat(
      12,
    );
    const titles = ["The First Bridge", "The Second Bridge", "The Writer at Home"];
    await signIn(page, "admin");
    const r = await page.request.post("/api/v1/imports?fileName=weir.epub&visibility=library", {
      headers: { origin: new URL(page.url()).origin, "content-type": "application/epub+zip" },
      data: buildEpub({
        title: "The Quiet Weir",
        chapters: titles.map((title, i) => ({ id: `c${i}`, title, body: text })),
      }),
    });
    expect(r.status()).toBe(202);
    await page.goto(`/imports/${((await r.json()) as { id: string }).id}`);
    await expect(page.getByRole("button", { name: "Add to the shelf" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("AI checked 3 sections and changed the type of 1.")).toBeVisible();
    await expect(page.getByText("Why: the AI check read it as back matter.")).toBeVisible();
    await expect(page.getByLabel("Kind of book")).toHaveValue("fiction");
    await axe(page);
    const last = page.getByRole("listitem").filter({ hasText: "The Writer at Home" }).getByRole("combobox");
    await expect(last).toHaveValue("back");
    await last.selectOption("body");
    await page.getByRole("button", { name: "Save details" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(last).toHaveValue("body");
  });

  test("search finds a book by title, and says when nothing matches", async ({ page, axe }) => {
    test.setTimeout(90_000);
    const { file, cleanup } = epubFile("wilde-earnest");
    try {
      await signIn(page, "admin");
      // Add the book through the API, as the signed-in admin, to keep this test about search.
      const r = await page.request.post("/api/v1/imports?fileName=earnest.epub&visibility=library", {
        headers: { origin: new URL(page.url()).origin, "content-type": "application/epub+zip" },
        data: readFileSync(file),
      });
      expect(r.status()).toBe(202);
      await page.goto(`/imports/${((await r.json()) as { id: string }).id}`);
      await expect(page.getByRole("button", { name: "Add to the shelf" })).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Add to the shelf" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "The Importance of Being Earnest" })).toBeVisible();

      await page.goto("/");
      const search = page.getByRole("search");
      await search.getByLabel("Search titles, authors, series and subjects").fill("earnest");
      await search.getByRole("button", { name: "Search" }).click();
      await expect(page).toHaveURL(/[?&]q=earnest/);
      await expect(page.getByRole("link", { name: "The Importance of Being Earnest" })).toBeVisible();
      await axe(page);

      await page.getByRole("search").getByLabel("Search titles, authors, series and subjects").fill("zzzz-nothing");
      await page.getByRole("search").getByRole("button", { name: "Search" }).click();
      await expect(page.getByText("No books match.")).toBeVisible();
    } finally {
      cleanup();
    }
  });

  test("an empty library says how to add a book", async ({ page, axe }) => {
    await signIn(page, "reader");
    await expect(page.getByText("There are no books here yet.")).toBeVisible();
    await axe(page);
  });
});

test.describe("admin pages (M05)", () => {
  test("an admin creates an invite, sees the link once, and revokes it", async ({ page, axe }) => {
    await signIn(page, "admin");
    await page.getByRole("link", { name: "Admin" }).first().click();
    await page.getByRole("link", { name: "Invite a reader" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Invite a reader" })).toBeVisible();
    await expect(page.getByText("No invites yet.")).toBeVisible();
    await axe(page);

    await page.getByLabel("They join as").selectOption("member");
    await page.getByLabel("Link works for (days)").fill("3");
    await page.getByRole("button", { name: "Create invite link" }).click();
    const link = page.getByRole("textbox", { name: "Invite link" });
    await expect(link).toHaveValue(/\?token=/);
    await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
    await expect(page.getByText(/Member · Waiting/)).toBeVisible();
    await axe(page);

    await page.getByRole("button", { name: "Revoke" }).click();
    await expect(page.getByText(/Member · Revoked/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  });

  test("storage and library settings open for admins, and the sample book can be added", async ({ page, axe }) => {
    test.setTimeout(60_000);
    await signIn(page, "admin");
    await page.goto("/admin/storage");
    await expect(page.getByRole("heading", { level: 1, name: "Storage" })).toBeVisible();
    await expect(page.getByText("Free disk space")).toBeVisible();
    await axe(page);

    await page.goto("/admin/library");
    await expect(page.getByLabel("Members may add books to the library")).toBeChecked();
    await expect(page.getByLabel("Check new books with AI")).toBeChecked();
    await page.getByLabel("Private shelf quota per reader (MB)").fill("50");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await expect(page.getByLabel("Private shelf quota per reader (MB)")).toHaveValue("50");
    await axe(page);

    await page.getByRole("button", { name: /Add the sample book/ }).click();
    await expect(page.getByText("The sample book is in the library.")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /Add the sample book/ }).click();
    await expect(page.getByText("This sample book is already in the library.")).toBeVisible();
  });

  test("members can't open admin pages", async ({ page }) => {
    await signIn(page, "reader");
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
    const r = await page.goto("/admin/invites");
    expect(r?.status()).toBe(403);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// M09: highlights, notes and bookmarks in the web reader. Selecting text offers colours and a note; the
// highlight is stored through the sync protocol and painted; the notebook lists it with its place, edits its
// note and tags, and exports; a bookmark is set from the toolbar without touching reading state (NOTE-6).
import type { FrameLocator, Page } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const text = (page: Page): FrameLocator => page.frameLocator('iframe[title="Book text"]');

function annotations(lore: {
  app: { instance: { db: import("node:sqlite").DatabaseSync } };
}): Record<string, unknown>[] {
  return (
    lore.app.instance.db
      .prepare(`SELECT body FROM sync_records WHERE type = 'annotation' AND deleted = 0 ORDER BY rowid`)
      .all() as { body: string }[]
  ).map((r) => JSON.parse(r.body) as Record<string, unknown>);
}

test.describe("highlights, notes and bookmarks (M09)", () => {
  test.skip(({ javaScriptEnabled }) => !javaScriptEnabled, "The reader needs scripts.");
  // Firefox has no mobile emulation, so its phone project is told apart by its window width.
  test.skip(
    ({ isMobile, viewport }) => isMobile || (viewport?.width ?? 1280) < 600,
    "Desktop covers the notebook flows.",
  );

  test("highlight a paragraph, note it, tag it, bookmark a page and export", async ({ page, lore, axe }) => {
    test.setTimeout(120_000);
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await page.goto(`/read/${bookId}`);
    const para = text(page).locator("main p").nth(1);
    await expect(para).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1);

    // Select a paragraph: the toolbar offers five named colours and a note (NOTE-2, NOTE-3).
    await para.click({ clickCount: 3 });
    const bar = page.getByRole("toolbar", { name: "Selection" });
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Highlight green" }).click();
    await expect.poll(() => annotations(lore).length).toBe(1);
    const h = annotations(lore)[0]!;
    expect(h).toMatchObject({ kind: "highlight", colour: "green", status: "exact", audience: "private" });
    // It is painted through the engine's decorations: the Highlight API painter, or the overlay (WebKit).
    const frame = page.frames().find((f) => f !== page.mainFrame())!;
    await expect
      .poll(() =>
        frame.evaluate(
          () =>
            ("highlights" in CSS ? [...CSS.highlights.keys()].filter((k) => k.endsWith("-green")).length : 0) +
            document.querySelectorAll('.lore-overlay [data-group="highlight"] div').length,
        ),
      )
      .toBeGreaterThan(0);
    // Creating a highlight is not reading (NOTE-5, NOTE-6): no reading state is written.
    expect(
      lore.app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sync_records WHERE type = 'readingState'`).get(),
    ).toEqual({ n: 0 });

    // A note on another paragraph.
    await text(page).locator("main p").nth(2).click({ clickCount: 3 });
    await bar.getByRole("button", { name: "Note", exact: true }).click();
    const noteDialog = page.getByRole("dialog", { name: "New note" });
    await noteDialog.getByRole("textbox").fill("Worth rereading.");
    await noteDialog.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => annotations(lore).length).toBe(2);
    expect(annotations(lore)[1]).toMatchObject({ kind: "note", noteText: "Worth rereading." });

    // A bookmark from the toolbar.
    await page.getByRole("button", { name: "Bookmark" }).click();
    await expect.poll(() => annotations(lore).length).toBe(3);
    await expect(page.getByRole("button", { name: "Bookmark" })).toHaveAttribute("aria-pressed", "true");

    // The notebook lists all three, with places; edit the highlight's note and tags.
    await page.getByRole("button", { name: "Notebook" }).click();
    const nb = page.getByRole("dialog", { name: "Notebook" });
    await expect(nb.getByText("Highlight, green")).toBeVisible();
    await expect(nb.getByText("Worth rereading.")).toBeVisible();
    await axe(page);
    const item = nb.locator("li.item").filter({ hasText: "Highlight, green" });
    await item.getByRole("button", { name: "Edit" }).click();
    await item.getByLabel("Note").fill("Agree.");
    await item.getByLabel("Tags, separated by commas").fill("Themes, later");
    await item.getByRole("button", { name: "Save" }).click();
    await expect(item.getByText("Agree.")).toBeVisible();
    await expect(item.getByText("later, Themes")).toBeVisible();
    expect(
      lore.app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sync_records WHERE type = 'tag' AND deleted = 0`).get(),
    ).toEqual({ n: 2 });

    // Filter by kind.
    await nb.getByLabel("Kind").selectOption("note");
    await expect(nb.locator("li.item")).toHaveCount(1);
    await nb.getByLabel("Kind").selectOption("");

    // Export as Markdown.
    const download = page.waitForEvent("download");
    await nb.getByRole("link", { name: "Markdown" }).click();
    const file = await (await download).path();
    const md = (await import("node:fs")).readFileSync(file, "utf8");
    expect(md).toContain("Highlight, green");
    expect(md).toContain("Agree.");

    // Delete the note.
    const note = nb.locator("li.item").filter({ hasText: "Worth rereading." });
    page.once("dialog", (d) => void d.accept());
    await note.getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => annotations(lore).length).toBe(2);

    // The book page counts what is left and offers the export.
    await page.goto(`/books/${bookId}`);
    await expect(page.getByText("2 highlights, notes and bookmarks")).toBeVisible();

    // The book is deleted: the reader's notes stay, with their quotes, and can be exported (NOTE-40).
    lore.app.instance.db.prepare(`UPDATE books SET status = 'deleted' WHERE id = ?`).run(bookId);
    await page.goto(`/read/${bookId}`);
    await expect(page).toHaveURL(new RegExp(`/notes/${bookId}`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Notes on a book that is no longer available");
    await expect(page.getByText("You can no longer open this book.")).toBeVisible();
    await expect(page.getByText("Highlight, green")).toBeVisible();
    await expect(page.getByRole("button", { name: "Go to" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Markdown" })).toBeVisible();
    await axe(page);
    lore.app.instance.db.prepare(`UPDATE books SET status = 'ready' WHERE id = ?`).run(bookId);
  });

  test("tapping a highlight on the right-hand page of a spread opens the notebook beside it without hiding the highlight", async ({
    page,
    lore,
  }) => {
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await page.goto(`/read/${bookId}`);
    await expect(text(page).locator("main p").nth(1)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1);
    const frameEl = page.locator('iframe[title="Book text"]');
    const frameBox = (await frameEl.boundingBox())!;
    // A paragraph that starts on the right-hand page (the desktop window shows two pages). Positions are
    // the first line's box inside the frame, so a paragraph that runs on to the next page still works.
    const firstLine = (i: number) =>
      text(page)
        .locator("main p")
        .nth(i)
        .evaluate((p) => {
          const r = p.getClientRects()[0]!;
          return { x: r.left, y: r.top, width: r.width };
        });
    const index = await text(page)
      .locator("main")
      .evaluate((main, w) => {
        const ps = [...main.querySelectorAll("p")];
        return ps.findIndex((p) => {
          const r = p.getClientRects()[0];
          return !!r && r.left > w / 2 && r.left < w && (p.textContent ?? "").length > 40;
        });
      }, frameBox.width);
    test.skip(index < 0, "no spread at this window size");
    const para = text(page).locator("main p").nth(index);
    await para.evaluate((p) => {
      const r = p.ownerDocument.createRange();
      r.selectNodeContents(p);
      const sel = p.ownerDocument.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    });
    await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Highlight yellow" }).click();
    await expect.poll(() => annotations(lore).length).toBe(1);
    await para.evaluate((p) => p.ownerDocument.getSelection()!.removeAllRanges());

    // Tap the highlight: the notebook opens docked beside the text, which narrows to one page.
    const at = await firstLine(index);
    await page.mouse.click(frameBox.x + at.x + Math.min(30, at.width / 2), frameBox.y + at.y + 6);
    const notebook = page.getByRole("dialog", { name: "Notebook" }).or(page.getByRole("region", { name: "Notebook" }));
    await expect(notebook.first()).toBeVisible();
    // The highlighted paragraph's first line is still on screen inside the narrower frame.
    await expect
      .poll(async () => {
        const f = (await frameEl.boundingBox())!;
        const r = await firstLine(index);
        return r.x >= 0 && r.x < f.width && r.y >= 0 && r.y < f.height;
      })
      .toBe(true);
    // Opening the notebook and the reflow are not reading: nothing is stored (B6).
    expect(
      lore.app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sync_records WHERE type = 'readingState'`).get(),
    ).toEqual({ n: 0 });
  });
});

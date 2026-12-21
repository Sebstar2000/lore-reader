// SPDX-License-Identifier: AGPL-3.0-only
// M08: reading state and preferences on the server through the sync protocol. Turning pages is reported
// as reading and the book reopens where the reader was, on any browser; a jump past the frontier moves it
// only after "Mark as read"; "Start again" starts a new pass; settings follow the reader.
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
const at = (page: Page): string | null => new URL(page.url()).searchParams.get("at");

async function waitForText(page: Page): Promise<void> {
  await expect(text(page).locator("main p").first()).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => at(page)).not.toBeNull();
}

/** The reader's stored state, read straight from the server's database. */
function stored(lore: { app: { instance: { db: import("node:sqlite").DatabaseSync } } }, bookId: string) {
  const row = lore.app.instance.db
    .prepare(`SELECT body, revision FROM sync_records WHERE type = 'readingState' AND book_id = ?`)
    .get(bookId) as { body: string; revision: number } | undefined;
  return row ? (JSON.parse(row.body) as { frontier: unknown; position: unknown; frontierPercent: number }) : null;
}

test.describe("reading state and preferences on the server (M08)", () => {
  test.skip(({ javaScriptEnabled }) => !javaScriptEnabled, "The reader needs scripts.");
  // Firefox has no mobile emulation, so its phone project is told apart by its window width.
  test.skip(
    ({ isMobile, viewport }) => isMobile || (viewport?.width ?? 1280) < 600,
    "Desktop covers the sync flows; the phone layout is the reader's (M07).",
  );

  test("M08 done-when (web): reading reopens where it was; a jump asks first; Start again keeps the old pass", async ({
    page,
    lore,
    axe,
  }) => {
    test.setTimeout(120_000);
    const bookId = await lore.sampleBook();
    await signIn(page, "reader");
    await page.goto(`/books/${bookId}`);
    await page.getByRole("link", { name: "Read", exact: true }).click();
    await waitForText(page);
    // Opening is not reading: nothing is stored yet (B6, SYNC-22).
    expect(stored(lore, bookId)).toBeNull();

    // Turn pages; each turn is a reading span.
    for (let i = 0; i < 3; i++) {
      const before = at(page);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => at(page)).not.toBe(before);
    }
    const place = at(page);
    await expect.poll(() => stored(lore, bookId)?.frontier ?? null, { timeout: 10_000 }).not.toBeNull();
    await expect.poll(() => JSON.stringify(stored(lore, bookId)?.position)).toContain(place!.split(".")[0]!);

    // Settings follow the reader through the preferences document.
    await page.getByRole("button", { name: "Text and display" }).click();
    const settings = page.getByRole("dialog", { name: "Text and display" });
    await settings.getByRole("button", { name: "Larger text" }).click();
    await expect(settings.getByText("Size 5 of 10")).toBeVisible();
    await settings.getByRole("button", { name: "Close" }).click();
    await expect
      .poll(
        () =>
          (
            lore.app.instance.db.prepare(`SELECT body FROM sync_records WHERE type = 'preferences'`).get() as
              { body: string } | undefined
          )?.body ?? "",
        { timeout: 10_000 },
      )
      .toContain('"fontSize":5');

    // The library leads with a "continue reading" row, and the card shows progress (WEB-13, WEB-14).
    await page.goto("/");
    const row = page.getByRole("region", { name: "Continue reading" });
    await expect(row.getByRole("link")).toHaveCount(1);
    await expect(row.getByText(/\d+% read/)).toBeVisible();
    await axe(page);

    // The book page shows progress, and "Continue reading" opens where the reader was, with the settings.
    await page.goto(`/books/${bookId}`);
    await expect(page.getByText(/You have read \d+%/)).toBeVisible();
    await axe(page);
    await page.getByRole("link", { name: "Continue reading" }).click();
    await waitForText(page);
    // The same place: the page that holds it starts in the same block (larger text pages differently).
    await expect.poll(() => at(page)?.split(".")[0]).toBe(place!.split(".")[0]);
    await expect(text(page).locator("main")).toHaveCSS("font-size", "20px");

    // A jump far ahead does not interrupt; reading on there offers "Mark as read up to here?" without a
    // modal, and "Not now" moves nothing (SYNC-24, checkpoint finding: the old question was too eager).
    const frontier = JSON.stringify(stored(lore, bookId)!.frontier);
    const scrubber = page.getByRole("slider", { name: "Position in book" });
    const max = Number(await scrubber.getAttribute("max"));
    const ask = page.getByRole("region", { name: "Mark as read up to here?" });
    const readOn = async (): Promise<void> => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      for (let i = 0; i < 3; i++) {
        const before = at(page);
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => at(page)).not.toBe(before);
      }
    };
    await scrubber.fill(String(Math.round(max * 0.4)));
    await page.waitForTimeout(1000);
    await expect(ask).toBeHidden();
    await readOn();
    await expect(ask).toBeVisible();
    // From the keyboard: Escape on the panel is "Not now", and focus goes back to the book.
    await ask.getByRole("button", { name: "Not now" }).focus();
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    await page.waitForTimeout(3500);
    expect(JSON.stringify(stored(lore, bookId)!.frontier)).toBe(frontier);

    // Further on, "Don't ask again" turns the offer off (synced with the other settings), and the footer's
    // "Mark as read up to here" still moves the frontier.
    await scrubber.fill(String(Math.round(max * 0.7)));
    await readOn();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Don't ask again" }).click();
    await expect(ask).toBeHidden();
    await expect
      .poll(
        () =>
          (
            lore.app.instance.db.prepare(`SELECT body FROM sync_records WHERE type = 'preferences'`).get() as
              { body: string } | undefined
          )?.body ?? "",
        { timeout: 10_000 },
      )
      .toContain('"offerMarkRead":false');
    await scrubber.fill(String(Math.round(max * 0.85)));
    await readOn();
    await page.waitForTimeout(1000);
    await expect(ask).toBeHidden();
    // A mark the server cannot take (it stays unavailable through the client's retries) says so and moves
    // nothing (SYNC-24).
    const before = JSON.stringify(stored(lore, bookId)!.frontier);
    await page.route("**/reading/mark-read", (r) =>
      r.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
    );
    await page.getByRole("button", { name: "Mark as read up to here" }).click();
    await expect(page.getByText(/Lore could not save that/)).toBeVisible({ timeout: 20_000 });
    await page.unroute("**/reading/mark-read");
    expect(JSON.stringify(stored(lore, bookId)!.frontier)).toBe(before);
    await page.getByRole("button", { name: "Mark as read up to here" }).click();
    await expect(page.getByText("Your progress now reaches this page.")).toBeVisible();
    await expect.poll(() => stored(lore, bookId)!.frontierPercent, { timeout: 10_000 }).toBeGreaterThan(80);

    // Going back to an earlier page offers to move progress back (SYNC-25).
    await page.goto(`/read/${bookId}?at=${place}`);
    await waitForText(page);
    await page.getByRole("button", { name: "Move my progress back to here" }).click();
    const back = page.getByRole("dialog", { name: "Move your progress back to here?" });
    await back.getByRole("button", { name: "Move back" }).click();
    await expect(page.getByText("Your progress now ends here.")).toBeVisible();
    await expect.poll(() => stored(lore, bookId)!.frontierPercent).toBeLessThan(80);

    // Start again: a new pass from the beginning; the old one is kept (SYNC-25a).
    await page.goto(`/books/${bookId}`);
    await page.getByRole("link", { name: "Start again" }).click();
    await page.getByRole("button", { name: "Start again" }).click();
    await expect(page.getByText("You have read 0%.")).toBeVisible();
    const passes = lore.app.instance.db
      .prepare(`SELECT body FROM sync_records WHERE type = 'readingPass' AND book_id = ?`)
      .all(bookId) as { body: string }[];
    expect(passes.length).toBe(2);
    expect(passes.filter((p) => JSON.parse(p.body).endedAt).length).toBe(1);
  });

  test("admins see the activity log, metadata only, and can turn it off (SRV-39a)", async ({ page, lore, axe }) => {
    await lore.sampleBook();
    await signIn(page, "admin");
    await page.goto("/admin");
    await page.getByRole("link", { name: "Activity log" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Activity log" })).toBeVisible();
    await expect(page.getByText("Added to the library")).toBeVisible();
    await axe(page);
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByText("The activity log is off.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByText("The activity log is on.")).toBeVisible();
  });
});

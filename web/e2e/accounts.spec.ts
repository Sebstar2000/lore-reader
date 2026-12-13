// SPDX-License-Identifier: AGPL-3.0-only
// M03 done-when: setup, sign-in and invite acceptance work in desktop and mobile browsers, with scripts on
// and with scripts off for the forms (each test runs in every project of playwright.config.ts).
import { expect, setupToken, test, testPassword } from "./lore.ts";

const signedIn = async (page: import("@playwright/test").Page, name: string) => {
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
};

test.describe("first-run setup (WEB-9)", () => {
  test.use({ setupDone: false });

  test("every page leads to setup; the admin is created and lands in the library", async ({ page, axe }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/setup$/);
    await page.goto("/sign-in");
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.getByRole("heading", { level: 1, name: "Set up Lore" })).toBeVisible();
    await expect(page.getByText("Reading works without AI.")).toBeVisible();
    await axe(page);

    await page.getByLabel("Setup token").fill("not the token");
    await page.getByLabel("Username").fill("keeper");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create admin account" }).click();
    await expect(page.getByRole("alert").first()).toContainText("setup token");
    await expect(page.getByLabel("Username")).toHaveValue("keeper");
    await axe(page);

    await page.getByLabel("Setup token").fill(setupToken);
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create admin account" }).click();
    await signedIn(page, "keeper");

    // Setup happens once.
    await page.goto("/setup");
    await expect(page).toHaveURL(/\/$/);
  });

  test("the setup link from the log fills in the token", async ({ page }) => {
    await page.goto(`/setup?token=${setupToken}`);
    await expect(page.getByLabel("Setup token")).toHaveValue(setupToken);
  });
});

test.describe("sign-in (WEB-10)", () => {
  test("pages need a session; a wrong password says nothing about the account", async ({ page, axe }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await axe(page);
    await page.goto("/account?tab=1");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount%3Ftab%3D1$/);

    for (const identifier of ["reader", "nobody"]) {
      await page.goto("/sign-in");
      await page.getByLabel("Username or email").fill(identifier);
      await page.getByLabel("Password", { exact: true }).fill("wrong password here");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("alert")).toHaveText("The username, email or password is not right.");
      await expect(page.getByLabel("Username or email")).toHaveValue(identifier);
    }
    await axe(page);

    await page.getByLabel("Username or email").fill("reader@example.org");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await signedIn(page, "reader");
    await axe(page);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("returns to the page that asked for sign-in, never to another site", async ({ page }) => {
    await page.goto("/sign-in?next=%2F%2Fevil.example%2F");
    await page.getByLabel("Username or email").fill("reader");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await signedIn(page, "reader");
  });
});

test.describe("invite acceptance (WEB-11)", () => {
  test("shows the instance and role, creates the account, and explains a used link", async ({ page, lore, axe }) => {
    const link = await lore.invite("member");
    await page.goto(link);
    await expect(page.getByRole("heading", { level: 1, name: "Join Lore" })).toBeVisible();
    await expect(page.getByText("This invite makes you a member.")).toBeVisible();
    await axe(page);

    await page.getByLabel("Username").fill("reader"); // taken
    await page.getByLabel("Display name").fill("New Reader");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Another account uses this username.").first()).toBeVisible();
    await expect(page.getByLabel("Display name")).toHaveValue("New Reader");

    await page.getByLabel("Username").fill("newreader");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create account" }).click();
    await signedIn(page, "New Reader");

    await page.goto(link);
    await expect(page.getByRole("alert")).toContainText("already used");
    await axe(page);
  });

  test("a link without its token, or a wrong one, says so", async ({ page }) => {
    await page.goto("/invite");
    await expect(page.getByRole("alert")).toContainText("needs the invite link");
    await page.goto("/invite?token=nope");
    await expect(page.getByRole("alert")).toContainText("isn't valid");
  });
});

test.describe("reset link (SRV-26)", () => {
  test("sets a new password and signs in", async ({ page, lore }) => {
    const db = lore.app.instance.db;
    const id = (name: string) => (db.prepare(`SELECT id FROM users WHERE username = ?`).get(name) as { id: string }).id;
    const { token } = lore.app.accounts.issueResetLink(id("admin"), id("reader"));
    await page.goto(`/reset?token=${token}`);
    await expect(page.getByText("For the account reader.")).toBeVisible();
    await page.getByLabel("New password").fill("another long passphrase here");
    await page.getByRole("button", { name: "Set password" }).click();
    await signedIn(page, "reader");
  });
});

test.describe("every page (WEB-4)", () => {
  test("links to the source code of the running version", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("link", { name: "Source code" })).toHaveAttribute(
      "href",
      "https://github.com/Sebstar2000/lore-reader",
    );
  });
});

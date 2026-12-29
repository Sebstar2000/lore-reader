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
    await expect(page.getByText(/Reading works without AI/)).toBeVisible();
    // The monthly AI spending limit is on by default and shown for the admin to confirm (AI-23).
    await expect(page.getByLabel("Monthly AI spending limit (USD)")).toHaveValue("5");
    await axe(page);

    await page.getByLabel("Setup token").fill("not the token");
    await page.getByLabel("Username").fill("keeper");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Create admin account" }).click();
    await expect(page.getByRole("alert").first()).toContainText("setup token");
    await expect(page.getByLabel("Username")).toHaveValue("keeper");
    // What the reader typed comes back, token included, so they can correct it.
    await expect(page.getByLabel("Setup token")).toHaveValue("not the token");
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
    await expect(page.getByText("Sign-in cookies will not work")).toHaveCount(0);
  });
});

test.describe("first-run setup at the wrong address (WEB-9)", () => {
  test.use({ setupDone: false, publicHost: "127.0.0.1" });

  test("warns that the configured address differs from the one in use", async ({ page, axe }) => {
    await page.goto("/setup");
    await expect(page.getByRole("alert")).toContainText("but you opened it at localhost:");
    await axe(page);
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

  test("a locked sign-in says how long is left (SRV-21)", async ({ page, lore }) => {
    for (let i = 0; i < 10; i++) {
      await fetch(`http://127.0.0.1:${lore.app.port()}/api/v1/auth/sign-in`, {
        method: "POST",
        headers: { origin: lore.origin, "content-type": "application/json" },
        body: JSON.stringify({ identifier: "reader", password: "wrong password here" }),
      });
    }
    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill("reader");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Too many attempts. Try again in 15 minutes.");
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

  test("a link without its token, a wrong one, a revoked one or an expired one says which", async ({ page, lore }) => {
    await page.goto("/invite");
    await expect(page.getByRole("alert")).toContainText("needs the invite link");
    await page.goto("/invite?token=nope");
    await expect(page.getByRole("alert")).toContainText("isn't valid");

    const db = lore.app.instance.db;
    const revoked = await lore.invite();
    lore.app.accounts.revokeInvite((db.prepare(`SELECT id FROM invites ORDER BY id DESC`).get() as { id: string }).id);
    await page.goto(revoked);
    await expect(page.getByRole("alert")).toContainText("was withdrawn");

    const expired = await lore.invite();
    db.prepare(`UPDATE invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE revoked_at IS NULL`).run();
    await page.goto(expired);
    await expect(page.getByRole("alert")).toContainText("has expired");
  });
});

test.describe("reset link (SRV-26)", () => {
  test("sets a new password and signs in", async ({ page, lore, axe }) => {
    const db = lore.app.instance.db;
    const id = (name: string) => (db.prepare(`SELECT id FROM users WHERE username = ?`).get(name) as { id: string }).id;
    const { token } = lore.app.accounts.issueResetLink(id("admin"), id("reader"));
    await page.goto(`/reset?token=${token}`);
    await expect(page.getByText("For the account reader.")).toBeVisible();
    await axe(page);
    await page.getByLabel("New password").fill("password");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
    await page.getByLabel("New password").fill("another long passphrase here");
    await page.getByRole("button", { name: "Set password" }).click();
    await signedIn(page, "reader");

    // The link works once.
    await page.goto(`/reset?token=${token}`);
    await expect(page.getByRole("alert")).toContainText("already used");
    await page.goto("/reset?token=nope");
    await expect(page.getByRole("alert")).toContainText("isn't valid");
    await axe(page);
  });
});

test.describe("every page (WEB-4)", () => {
  test("an unknown page, once signed in, is a plain not-found page", async ({ page, axe }) => {
    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill("reader");
    await page.getByLabel("Password", { exact: true }).fill(testPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
    const res = await page.goto("/no/such/page");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
    await axe(page);
  });

  test("links to the source code of the running version", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("link", { name: "Source code" })).toHaveAttribute(
      "href",
      "https://github.com/Sebstar2000/lore-reader",
    );
  });
});

test.describe("account and users (WEB-40, WEB-43)", () => {
  const signIn = async (page: import("@playwright/test").Page, name: string, password = testPassword) => {
    await page.goto("/sign-in");
    await page.getByLabel("Username or email").fill(name);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
  };

  test("a reader changes their password, which signs their other devices out", async ({ page, lore, axe }) => {
    const db = lore.app.instance.db;
    const { id } = db.prepare(`SELECT id FROM users WHERE username = 'reader'`).get() as { id: string };
    const elsewhere = lore.app.accounts.sessions.create(id, "device", "Old phone");
    await signIn(page, "reader");
    await page.getByRole("link", { name: "Signed in as reader" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your account" })).toBeVisible();
    await expect(page.getByText("Old phone")).toBeVisible();
    await axe(page);

    const change = async (current: string, next: string) => {
      await page.getByLabel("Current password").fill(current);
      await page.getByLabel("New password").fill(next);
      await page.getByRole("button", { name: "Change password" }).click();
    };
    await change("not my password", "another long passphrase here");
    await expect(page.getByText("That isn't your current password.")).toBeVisible();
    await axe(page);
    await change(testPassword, "another long passphrase here");
    await expect(page.getByRole("status")).toHaveText("Your password is changed.");
    // Still signed in here, on a new session; the other device is gone.
    await expect(page.getByText("This device")).toBeVisible();
    await expect(page.getByText("Old phone")).toHaveCount(0);
    expect(lore.app.accounts.sessions.isLive(elsewhere.id)).toBe(false);

    // Asked to, it keeps the others: this browser still gets a new session.
    const spared = lore.app.accounts.sessions.create(id, "device", "Desk");
    const cookie = async () => (await page.context().cookies()).find((c) => c.httpOnly)?.value;
    const was = await cookie();
    await page.getByLabel("Keep my other devices signed in").check();
    await change("another long passphrase here", "yet another long passphrase");
    await expect(page.getByText("Desk")).toBeVisible();
    expect(lore.app.accounts.sessions.isLive(spared.id)).toBe(true);
    expect(await cookie()).not.toBe(was);
    const old = await fetch(`http://127.0.0.1:${lore.app.port()}/api/v1/me`, {
      headers: { cookie: `${lore.app.accounts.sessions.cookieName}=${was}` },
    });
    expect(old.status).toBe(401);

    lore.app.accounts.sessions.create(id, "device", "Tablet");
    const kept = lore.app.accounts.sessions.create(id, "device", "Laptop");
    await page.reload();
    await page.getByRole("button", { name: /^Sign out: Tablet/ }).click();
    await expect(page.getByText("Tablet")).toHaveCount(0);
    expect(lore.app.accounts.sessions.isLive(kept.id)).toBe(true);
    await page.getByRole("button", { name: "Sign out everywhere else" }).click();
    await expect(page.getByText("Laptop")).toHaveCount(0);
    expect(lore.app.accounts.sessions.isLive(kept.id)).toBe(false);
  });

  test("an admin makes a reset link, changes a role, and disables and enables a reader", async ({
    page,
    lore,
    axe,
  }) => {
    const db = lore.app.instance.db;
    const reader = () =>
      db.prepare(`SELECT id, role, status FROM users WHERE username = 'reader'`).get() as Record<string, string>;
    const session = lore.app.accounts.sessions.create(reader()["id"]!, "cookie");
    await signIn(page, "admin");
    await page.goto("/admin/users");
    await axe(page);
    // Nobody can lock themselves out by a slip: their own row has no controls.
    await expect(page.getByRole("button", { name: /: admin$/ })).toHaveCount(0);

    await page.getByRole("button", { name: "Password reset link: reader" }).click();
    await expect(page.getByLabel("Reset link", { exact: true })).toHaveValue(/\/reset\?token=/);
    await axe(page);

    await page.getByRole("button", { name: "Make admin: reader" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved the change to reader.");
    expect(reader()["role"]).toBe("admin");
    await page.getByRole("button", { name: "Make member: reader" }).click();
    await expect(page.getByRole("button", { name: "Make admin: reader" })).toBeVisible();

    await page.getByRole("button", { name: "Disable: reader" }).click();
    await expect(page.getByRole("button", { name: "Enable: reader" })).toBeVisible();
    expect(lore.app.accounts.sessions.isLive(session.id)).toBe(false);
    await page.getByRole("button", { name: "Enable: reader" }).click();
    await expect(page.getByRole("button", { name: "Disable: reader" })).toBeVisible();
    expect(reader()["status"]).toBe("active");
  });

  test("the users page is for admins only", async ({ page }) => {
    await signIn(page, "reader");
    const r = await page.goto("/admin/users");
    expect(r!.status()).toBe(403);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Accounts end to end over HTTP (SRV-15 to SRV-18, SRV-20 to SRV-24, SRV-26, SRV-27, SRV-33;
// acceptance 6 and 7). The M02 done-when check "an admin invites a member who signs in with either
// identifier" is the first test.
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { hashToken } from "../auth/tokens.ts";
import { hashPassword, maxHashesAtOnce, maxHashesWaiting } from "../auth/passwords.ts";
import { maxFailuresPerIdentifier, maxFailuresPerIdentifierAnywhere } from "../auth/throttle.ts";
import { setPasswordHash } from "./users.ts";
import {
  cookieFor,
  seedUser,
  startTestApp,
  testEnv,
  testOrigin,
  testPassword,
  type TestEnv,
} from "../testing/harness.ts";

const running: { app: App; t: TestEnv }[] = [];
afterEach(async () => {
  for (const { app, t } of running.splice(0)) {
    await app.stop("test");
    t.cleanup();
  }
});

async function boot(
  opts: { setup?: "complete" | "pending"; env?: Record<string, string> } = {},
): Promise<{ app: App; t: TestEnv; api: Api }> {
  const t = testEnv(opts.env);
  const app = await startTestApp(t, { setup: opts.setup ?? "complete" });
  running.push({ app, t });
  return { app, t, api: client(app) };
}

type Api = (
  method: string,
  path: string,
  o?: { body?: unknown; cookie?: string; headers?: Record<string, string> },
) => Promise<{ status: number; body: Record<string, unknown>; cookie: string | undefined; res: Response }>;

/** A tiny client: JSON in and out, the instance's Origin, and the session cookie it is given. */
function client(app: App): Api {
  return async (method, path, o = {}) => {
    const res = await fetch(`http://127.0.0.1:${app.port()}${path}`, {
      method,
      headers: {
        origin: testOrigin,
        ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...o.headers,
      },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
    });
    const text = await res.text();
    const setCookie = res.headers.get("set-cookie") ?? undefined;
    return {
      status: res.status,
      body: text && text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : {},
      cookie: setCookie?.split(";")[0],
      res,
    };
  };
}

const adminCookie = (app: App): string => {
  const id = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  return cookieFor(app, id).cookie!;
};

describe("accounts", { tags: ["integration"] }, () => {
  it("an admin invites a member who signs in with either identifier (M02 done-when)", async () => {
    const { app, api } = await boot();
    const admin = adminCookie(app);
    const invite = await api("POST", "/api/v1/admin/invites", { cookie: admin, body: { role: "member" } });
    expect(invite.status).toBe(201);
    expect(invite.body).toMatchObject({ kind: "invite", role: "member", status: "pending" });
    expect(invite.body["url"]).toBe(`${testOrigin}/invite?token=${String(invite.body["token"])}`);
    // Only the token's hash is stored (SRV-72).
    const stored = app.instance.db.prepare(`SELECT token_hash FROM invites`).get() as { token_hash: string };
    expect(stored.token_hash).toBe(hashToken(invite.body["token"] as string));
    expect(JSON.stringify((await api("GET", "/api/v1/admin/invites", { cookie: admin })).body)).not.toContain(
      invite.body["token"],
    );

    // The invite page shows what the link grants before it is used (WEB-11).
    const inspect = (token: unknown, kind = "invite") =>
      api("POST", "/api/v1/auth/links/inspect", { body: { token, kind } });
    expect((await inspect(invite.body["token"])).body).toMatchObject({
      kind: "invite",
      status: "pending",
      role: "member",
      username: null,
    });
    expect((await inspect(invite.body["token"], "reset")).body["code"]).toBe("invite.invalid");
    expect((await inspect("nope")).status).toBe(404);

    const accepted = await api("POST", "/api/v1/auth/invites/accept", {
      body: {
        token: invite.body["token"],
        username: "Reader.One",
        email: "Reader@Example.org",
        password: testPassword,
      },
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body["user"]).toMatchObject({
      username: "Reader.One",
      role: "member",
      email: "Reader@Example.org",
    });
    expect((await api("GET", "/api/v1/me", { cookie: accepted.cookie! })).status).toBe(200);
    // Shelf grants record the admin who invited the reader.
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const grants = app.instance.db
      .prepare(`SELECT DISTINCT granted_by FROM shelf_memberships WHERE user_id = ?`)
      .all((accepted.body["user"] as { id: string }).id);
    expect(grants).toEqual([{ granted_by: adminId }]);

    // Single use.
    const again = await api("POST", "/api/v1/auth/invites/accept", {
      body: { token: invite.body["token"], username: "someone", password: testPassword },
    });
    expect(again.status).toBe(404);
    expect(again.body["code"]).toBe("invite.invalid");
    expect((await inspect(invite.body["token"])).body["status"]).toBe("used");

    // Username or email, either case.
    for (const identifier of ["reader.one", "READER.ONE", "reader@example.org", " Reader@EXAMPLE.org "]) {
      const s = await api("POST", "/api/v1/auth/sign-in", { body: { identifier, password: testPassword } });
      expect(s.status, identifier).toBe(200);
      expect(s.cookie).toMatch(/^lore_session=/);
      const me = await api("GET", "/api/v1/me", { cookie: s.cookie! });
      expect(me.body).toMatchObject({ username: "Reader.One", role: "member" });
    }
  });

  it("first-run setup: every route waits for it, the token is checked, and it happens once (SRV-15, SRV-16)", async () => {
    const t = testEnv();
    const logs = t.logs;
    const app = await startTestApp(t, { setup: "pending" });
    running.push({ app, t });
    const api = client(app);
    const line = logs.lines.find((l) => l.includes("first-run setup: open"))!;
    const token = /setup\?token=([A-Za-z0-9_-]+)/.exec(line)![1]!;
    expect(app.instance.db.prepare(`SELECT token_hash FROM setup_state`).get()).toEqual({
      token_hash: hashToken(token),
    });

    expect((await api("GET", "/healthz")).status).toBe(200);
    // Meta answers before setup: the setup page shows the instance name and source link (WEB-4).
    expect((await api("GET", "/api/v1/meta")).status).toBe(200);
    const books = await api("GET", "/api/v1/books");
    expect(books.status).toBe(503);
    expect(books.body["code"]).toBe("setup.required");
    expect((await api("POST", "/api/v1/auth/sign-in", { body: {} })).status).toBe(503);
    expect((await api("GET", "/api/v1/setup")).body).toMatchObject({ setupRequired: true });

    const wrong = await api("POST", "/api/v1/setup", {
      body: { setupToken: "x".repeat(43), username: "owner", password: testPassword },
    });
    expect(wrong.status).toBe(403);
    const weak = await api("POST", "/api/v1/setup", {
      body: { setupToken: token, username: "owner", password: "short" },
    });
    expect(weak.status).toBe(400);
    expect(weak.body["fields"]).toEqual([{ path: "password", code: "too-short" }]);

    const done = await api("POST", "/api/v1/setup", {
      body: { setupToken: token, username: "owner", password: testPassword },
    });
    expect(done.status).toBe(201);
    expect(done.body["user"]).toMatchObject({ username: "owner", role: "admin" });
    expect((await api("GET", "/api/v1/admin/diagnostics", { cookie: done.cookie! })).status).toBe(200);
    expect((await api("GET", "/api/v1/meta")).status).toBe(200);
    expect((await api("GET", "/api/v1/setup")).body).toEqual({
      setupRequired: false,
      checks: [],
      publicUrl: testOrigin,
    });
    const twice = await api("POST", "/api/v1/setup", {
      body: { setupToken: token, username: "x2", password: testPassword },
    });
    expect(twice.status).toBe(409);
    expect(twice.body["code"]).toBe("setup.complete");
  });

  it("accepts a configured setup token and does not print it", async () => {
    const t = testEnv({ LORE_SETUP_TOKEN: "a-chosen-setup-token-1234" });
    const app = await startTestApp(t, { setup: "pending" });
    running.push({ app, t });
    expect(t.logs.lines.join("\n")).not.toContain("a-chosen-setup-token-1234");
    const done = await client(app)("POST", "/api/v1/setup", {
      body: { setupToken: "a-chosen-setup-token-1234", username: "owner", password: testPassword },
    });
    expect(done.status).toBe(201);
  });

  it("refuses weak passwords and bad usernames, with no composition rules (SRV-18, SRV-20)", async () => {
    const { app, api } = await boot();
    const admin = adminCookie(app);
    const tokenFor = async (): Promise<string> =>
      (await api("POST", "/api/v1/admin/invites", { cookie: admin, body: { role: "member" } })).body["token"] as string;
    const cases: [Record<string, unknown>, { path: string; code: string }][] = [
      [
        { username: "ok_name", password: "elevenchars" },
        { path: "password", code: "too-short" },
      ],
      [
        { username: "ok_name", password: "passwordpassword" },
        { path: "password", code: "too-common" },
      ],
      [
        { username: "ok_name", password: "PASSWORDPASSWORD" },
        { path: "password", code: "too-common" },
      ],
      [
        { username: "has space", password: testPassword },
        { path: "username", code: "invalid" },
      ],
      [
        { username: "at@sign", password: testPassword },
        { path: "username", code: "invalid" },
      ],
      [
        { username: "ok_name", email: "not-an-email", password: testPassword },
        { path: "email", code: "invalid" },
      ],
    ];
    for (const [body, field] of cases) {
      const r = await api("POST", "/api/v1/auth/invites/accept", { body: { token: await tokenFor(), ...body } });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body["fields"]).toContainEqual(field);
    }
    // All lower-case letters and spaces is fine: length, not composition.
    const ok = await api("POST", "/api/v1/auth/invites/accept", {
      body: { token: await tokenFor(), username: "Lowercase", password: "quiet river under stone" },
    });
    expect(ok.status).toBe(201);
    const taken = await api("POST", "/api/v1/auth/invites/accept", {
      body: { token: await tokenFor(), username: "LOWERCASE", password: testPassword },
    });
    expect(taken.body["code"]).toBe("users.username-taken");
  });

  it("invites carry a role and expiry, can be revoked, and supervised accounts are refused (SRV-18, SRV-33)", async () => {
    const { app, t, api } = await boot();
    const admin = adminCookie(app);
    const sup = await api("POST", "/api/v1/admin/invites", { cookie: admin, body: { role: "supervised" } });
    expect(sup.status).toBe(422);
    expect(sup.body["code"]).toBe("users.supervised-not-enabled");

    const inv = await api("POST", "/api/v1/admin/invites", {
      cookie: admin,
      body: { role: "admin", expiresInDays: 2 },
    });
    expect(Date.parse(inv.body["expiresAt"] as string) - t.clock.now().getTime()).toBe(2 * 24 * 3600 * 1000);
    t.clock.advance(2 * 24 * 3600 * 1000 + 1);
    const late = await api("POST", "/api/v1/auth/invites/accept", {
      body: { token: inv.body["token"], username: "late", password: testPassword },
    });
    expect(late.body["code"]).toBe("invite.invalid");

    const inv2 = await api("POST", "/api/v1/admin/invites", { cookie: adminCookie(app), body: { role: "member" } });
    const revoked = await api("DELETE", `/api/v1/admin/invites/${String(inv2.body["id"])}`, {
      cookie: adminCookie(app),
    });
    expect(revoked.body["status"]).toBe("revoked");
    const use = await api("POST", "/api/v1/auth/invites/accept", {
      body: { token: inv2.body["token"], username: "x2", password: testPassword },
    });
    expect(use.body["code"]).toBe("invite.invalid");
    // Every admin action is in the audit log, with ids only.
    const actions = app.instance.db.prepare(`SELECT action FROM audit_events ORDER BY id`).all();
    expect(actions.map((a) => (a as { action: string }).action)).toEqual([
      "invite.create",
      "invite.create",
      "invite.revoke",
    ]);
  });

  it("sign-in never reveals whether an account exists, and is throttled per identifier (SRV-21)", async () => {
    const { app, t, api } = await boot();
    await seedUser(app.instance.db, t, "known", "member");
    const unknown = await api("POST", "/api/v1/auth/sign-in", {
      body: { identifier: "unknown", password: "whatever-it-is" },
    });
    const wrong = await api("POST", "/api/v1/auth/sign-in", {
      body: { identifier: "known", password: "whatever-it-is" },
    });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    const strip = (b: Record<string, unknown>): Record<string, unknown> => ({ ...b, requestId: "" });
    expect(strip(unknown.body)).toEqual(strip(wrong.body));

    for (let i = 1; i < maxFailuresPerIdentifier; i++) {
      await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "known", password: "whatever-it-is" } });
    }
    // Even the right password is refused while throttled; unknown accounts are throttled the same way.
    const blocked = await api("POST", "/api/v1/auth/sign-in", {
      body: { identifier: "KNOWN", password: testPassword },
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.res.headers.get("retry-after"))).toBeGreaterThan(0);
    for (let i = 1; i < maxFailuresPerIdentifier; i++) {
      await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "unknown", password: "whatever-it-is" } });
    }
    expect((await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "unknown", password: "x" } })).status).toBe(
      429,
    );

    // Counters are in the database, so a restart does not reset them.
    expect(app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sign_in_throttle`).get()).toEqual({ n: 5 });
    t.clock.advance(15 * 60 * 1000);
    expect(
      (await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "known", password: testPassword } })).status,
    ).toBe(200);
  });

  it("refuses revoked, expired and disabled sessions on the next request, and purges them (SRV-22, SRV-24, acceptance 6)", async () => {
    const { app, t, api } = await boot();
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const sign = async (): Promise<string> =>
      (await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "reader", password: testPassword } })).cookie!;

    const a = await sign();
    const b = await sign();
    const list = await api("GET", "/api/v1/me/sessions", { cookie: a });
    const items = list.body["items"] as { id: string; current: boolean }[];
    expect(items).toHaveLength(2);
    const other = items.find((s) => !s.current)!;
    expect((await api("DELETE", `/api/v1/me/sessions/${other.id}`, { cookie: a })).status).toBe(204);
    expect((await api("GET", "/api/v1/me", { cookie: b })).status).toBe(401);
    expect((await api("GET", "/api/v1/me", { cookie: a })).status).toBe(200);

    // Idle expiry: 30 days without use.
    t.clock.advance(30 * 24 * 3600 * 1000);
    expect((await api("GET", "/api/v1/me", { cookie: a })).status).toBe(401);

    // Absolute expiry: 90 days, however often used.
    const c = await sign();
    for (let d = 0; d < 80; d += 20) {
      t.clock.advance(20 * 24 * 3600 * 1000);
      expect((await api("GET", "/api/v1/me", { cookie: c })).status).toBe(200);
    }
    t.clock.advance(10 * 24 * 3600 * 1000);
    expect((await api("GET", "/api/v1/me", { cookie: c })).status).toBe(401);

    // A disabled user's live session is refused on the next request; role changes apply at once too.
    const d = await sign();
    expect((await api("GET", "/api/v1/admin/users", { cookie: d })).status).toBe(403);
    await api("PUT", `/api/v1/admin/users/${id}/role`, { cookie: adminCookie(app), body: { role: "admin" } });
    const listed = await api("GET", "/api/v1/admin/users", { cookie: d });
    expect(listed.status).toBe(200);
    // Signing in counts as being seen, before the session is next touched.
    expect(
      (listed.body["items"] as { id: string; lastSeenAt: string | null }[]).find((u) => u.id === id)?.lastSeenAt,
    ).not.toBeNull();
    await api("PUT", `/api/v1/admin/users/${id}/status`, { cookie: adminCookie(app), body: { status: "disabled" } });
    expect((await api("GET", "/api/v1/me", { cookie: d })).status).toBe(401);
    expect(
      (await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "reader", password: testPassword } })).status,
    ).toBe(401);

    // Disabling ended the session, so re-enabling does not revive it.
    await api("PUT", `/api/v1/admin/users/${id}/status`, { cookie: adminCookie(app), body: { status: "active" } });
    expect((await api("GET", "/api/v1/me", { cookie: d })).status).toBe(401);

    expect(app.accounts.sessions.purge()).toBeGreaterThanOrEqual(4);
    const left = app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?`).get(id) as {
      n: number;
    };
    expect(left.n).toBe(0);
  });

  it("refuses cross-origin unsafe requests but not bearer requests (SRV-27, acceptance 7)", async () => {
    const { app, t, api } = await boot();
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const cookie = cookieFor(app, id).cookie!;
    const body = { displayName: "New name" };
    const foreign = await api("PATCH", "/api/v1/me", { cookie, body, headers: { origin: "https://evil.example" } });
    expect(foreign.status).toBe(403);
    expect(foreign.body["code"]).toBe("auth.cross-origin");
    // No Origin: Sec-Fetch-Site must say same-origin.
    const noOrigin = async (site?: string): Promise<number> =>
      (
        await fetch(`http://127.0.0.1:${app.port()}/api/v1/me`, {
          method: "PATCH",
          headers: { cookie, "content-type": "application/json", ...(site ? { "sec-fetch-site": site } : {}) },
          body: JSON.stringify(body),
        })
      ).status;
    expect(await noOrigin()).toBe(403);
    expect(await noOrigin("cross-site")).toBe(403);
    expect(await noOrigin("same-origin")).toBe(200);
    // Login CSRF: sign-in from a foreign page is refused too.
    const signIn = await api("POST", "/api/v1/auth/sign-in", {
      body: { identifier: "reader", password: testPassword },
      headers: { origin: "https://evil.example" },
    });
    expect(signIn.status).toBe(403);

    // A bearer device session is exempt, and a cookie alone never authenticates a bearer request.
    const { token } = app.accounts.sessions.create(id, "device", "phone");
    const bearer = await api("PATCH", "/api/v1/me", {
      body,
      headers: { origin: "https://evil.example", authorization: `Bearer ${token}` },
    });
    expect(bearer.status).toBe(200);
    const cookieAsBearer = await api("GET", "/api/v1/me", {
      headers: { authorization: `Bearer ${cookie.split("=")[1]!}` },
    });
    expect(cookieAsBearer.status).toBe(401);
  });

  it("sets a host-only HttpOnly SameSite=Lax cookie, Secure with the __Host- prefix on https (SRV-23)", async () => {
    const { app, t, api } = await boot();
    await seedUser(app.instance.db, t, "reader", "member");
    const r = await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "reader", password: testPassword } });
    const header = r.res.headers.get("set-cookie")!;
    expect(header).toMatch(/^lore_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=7776000; HttpOnly; SameSite=Lax$/);
    expect(header).not.toMatch(/Domain=/i);

    const https = testEnv({ LORE_PUBLIC_URL: "https://lore.example.org" });
    const app2 = await startTestApp(https);
    running.push({ app: app2, t: https });
    expect(app2.accounts.sessions.setCookie("tok")).toBe(
      "__Host-lore_session=tok; Path=/; Max-Age=7776000; HttpOnly; SameSite=Lax; Secure",
    );
  });

  it("changes a password with the current one and offers to end other sessions (SRV-20, SRV-24)", async () => {
    const { app, t, api } = await boot();
    await seedUser(app.instance.db, t, "reader", "member");
    const sign = async (password = testPassword): Promise<{ status: number; cookie: string | undefined }> =>
      api("POST", "/api/v1/auth/sign-in", { body: { identifier: "reader", password } });
    const a = (await sign()).cookie!;
    const b = (await sign()).cookie!;
    const bad = await api("PUT", "/api/v1/me/password", {
      cookie: a,
      body: { currentPassword: "not it at all", newPassword: "a brand new passphrase" },
    });
    expect(bad.body["code"]).toBe("auth.wrong-password");
    const ok = await api("PUT", "/api/v1/me/password", {
      cookie: a,
      body: { currentPassword: testPassword, newPassword: "a brand new passphrase", revokeOtherSessions: true },
    });
    expect(ok.body).toEqual({ revokedSessions: 1 });
    // This browser gets a new session, so a copy of its old cookie stops working too.
    expect((await api("GET", "/api/v1/me", { cookie: ok.cookie! })).status).toBe(200);
    expect((await api("GET", "/api/v1/me", { cookie: a })).status).toBe(401);
    expect((await api("GET", "/api/v1/me", { cookie: b })).status).toBe(401);
    expect((await sign()).status).toBe(401);
    expect((await sign("a brand new passphrase")).status).toBe(200);
    // Stored as Argon2id, naming its parameters (SRV-O3).
    const row = app.instance.db.prepare(`SELECT password_hash FROM credentials`).all() as { password_hash: string }[];
    for (const r of row) expect(r.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it("lets a stranger's wrong guesses lock out only their own address, up to a wide limit (SRV-21)", async () => {
    const { app, t, api } = await boot({ env: { LORE_SERVER__TRUSTED_PROXIES: "127.0.0.1" } });
    await seedUser(app.instance.db, t, "reader", "member");
    const from = (address: string, password: string) =>
      api("POST", "/api/v1/auth/sign-in", {
        body: { identifier: "reader", password },
        headers: { "x-forwarded-for": address },
      });
    // One IPv6 network is one address, however many addresses it sends from.
    for (let i = 0; i < maxFailuresPerIdentifier; i++) await from(`2001:db8:1:2::${i + 1}`, "wrong guess here");
    expect((await from("2001:db8:1:2:ffff::9", testPassword)).status).toBe(429);
    expect((await from("198.51.100.7", testPassword)).status).toBe(200);
    app.instance.db
      .prepare(`UPDATE sign_in_throttle SET failures = ? WHERE key = 'id:reader'`)
      .run(maxFailuresPerIdentifierAnywhere);
    expect((await from("198.51.100.8", testPassword)).status).toBe(429);
  });

  it("lets a reset, a password change or a disabled account win over a sign-in under way (SRV-24)", async () => {
    const { app, t } = await boot();
    const { accounts } = app;
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const live = (): number => accounts.sessions.list(id, undefined).length;

    const disabledMeanwhile = accounts.signIn("reader", testPassword, "192.0.2.1");
    accounts.setStatus(id, "disabled");
    await expect(disabledMeanwhile).rejects.toMatchObject({ code: "auth.sign-in-failed" });
    accounts.setStatus(id, "active");
    expect(live()).toBe(0);

    const other = await hashPassword("a password set by the reset");
    const resetMeanwhile = accounts.signIn("reader", testPassword, "192.0.2.1");
    setPasswordHash(app.instance.db, t, id, other);
    await expect(resetMeanwhile).rejects.toMatchObject({ code: "auth.sign-in-failed" });

    const session = accounts.sessions.create(id, "cookie");
    const change = accounts.changePassword(id, session.id, {
      currentPassword: "a password set by the reset",
      newPassword: "the thief's new password",
    });
    accounts.sessions.revokeAll(id);
    await expect(change).rejects.toMatchObject({ code: "auth.wrong-password" });
    expect((await accounts.signIn("reader", "a password set by the reset", "192.0.2.1")).user.id).toBe(id);
  });

  it("voids the links a former admin made, and a disabled user's reset link (SRV-24)", async () => {
    const { app, t } = await boot();
    const { accounts } = app;
    for (const lose of ["role", "status"] as const) {
      const eve = await seedUser(app.instance.db, t, `eve-${lose}`, "admin");
      const victim = await seedUser(app.instance.db, t, `victim-${lose}`, "admin");
      const invite = accounts.createInvite(eve, "admin", 30).token;
      const reset = accounts.issueResetLink(eve, victim).token;
      if (lose === "role") accounts.setRole(eve, "member");
      else accounts.setStatus(eve, "disabled");
      await expect(
        accounts.acceptInvite({ token: invite, username: "back", password: "back in by the side door" }),
      ).rejects.toMatchObject({ code: "invite.invalid" });
      await expect(accounts.acceptReset({ token: reset, password: "back in by the side door" })).rejects.toMatchObject({
        code: "invite.invalid",
      });
    }
    const reader = await seedUser(app.instance.db, t, "reader", "member");
    const own = accounts.issueResetLink(null, reader).token;
    accounts.setStatus(reader, "disabled");
    expect(() => accounts.issueResetLink(null, reader)).toThrow(expect.objectContaining({ code: "users.disabled" }));
    accounts.setStatus(reader, "active");
    await expect(accounts.acceptReset({ token: own, password: "back in by the side door" })).rejects.toMatchObject({
      code: "invite.invalid",
    });
  });

  it("limits guesses at the current password, and a change voids a waiting reset link", async () => {
    const { app, t } = await boot();
    const { accounts } = app;
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const s = accounts.sessions.create(id, "cookie");
    const change = (currentPassword: string) =>
      accounts.changePassword(id, s.id, { currentPassword, newPassword: "a brand new passphrase" });
    for (let i = 0; i < maxFailuresPerIdentifier; i++) {
      await expect(change("a wrong guess")).rejects.toMatchObject({ code: "auth.wrong-password" });
    }
    await expect(change(testPassword)).rejects.toMatchObject({ code: "rate.limited" });
    t.clock.advance(15 * 60 * 1000);
    const link = accounts.issueResetLink(null, id).token;
    await change(testPassword);
    await expect(accounts.acceptReset({ token: link, password: "yet another passphrase" })).rejects.toMatchObject({
      code: "invite.invalid",
    });
  });

  it("queues password checks and refuses past a short line rather than slowing everything down", async () => {
    const asked = Array.from({ length: maxHashesAtOnce + maxHashesWaiting + 5 }, () => hashPassword("some password"));
    const done = await Promise.allSettled(asked);
    expect(done.filter((d) => d.status === "rejected").map((d) => (d.reason as { code: string }).code)).toEqual(
      Array.from({ length: 5 }, () => "server.busy"),
    );
    await expect(hashPassword("afterwards")).resolves.toMatch(/^\$argon2id/);
  });

  it("keeps the other devices signed in when asked to, and still replaces this browser's session", async () => {
    const { app, t, api } = await boot();
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const mine = cookieFor(app, id).cookie!;
    const other = cookieFor(app, id).cookie!;
    const r = await api("PUT", "/api/v1/me/password", {
      cookie: mine,
      body: { currentPassword: testPassword, newPassword: "a brand new passphrase", revokeOtherSessions: false },
    });
    expect(r.body).toEqual({ revokedSessions: 0 });
    const status = async (cookie: string) => (await api("GET", "/api/v1/me", { cookie })).status;
    expect([await status(other), await status(r.cookie!), await status(mine)]).toEqual([200, 200, 401]);
  });

  it("does not hold a busy server's refusals against the reader signing in", async () => {
    const { app, t } = await boot();
    const { accounts } = app;
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const s = accounts.sessions.create(id, "cookie");
    const flood = Array.from({ length: maxHashesAtOnce + maxHashesWaiting }, () => hashPassword("some password"));
    for (let i = 0; i <= maxFailuresPerIdentifier; i++) {
      await expect(accounts.signIn("reader", testPassword, "10.0.0.1")).rejects.toMatchObject({ code: "server.busy" });
      await expect(
        accounts.changePassword(id, s.id, { currentPassword: testPassword, newPassword: "a brand new passphrase" }),
      ).rejects.toMatchObject({ code: "server.busy" });
    }
    await Promise.all(flood);
    await expect(accounts.signIn("reader", testPassword, "10.0.0.1")).resolves.toBeDefined();
    await accounts.changePassword(id, s.id, { currentPassword: testPassword, newPassword: "a brand new passphrase" });
  });

  it("asks the browser to drop its cache at sign-out (P7)", async () => {
    const { app, t, api } = await boot();
    const { cookie } = cookieFor(app, await seedUser(app.instance.db, t, "reader", "member"));
    const out = await api("POST", "/api/v1/auth/sign-out", { cookie: cookie! });
    expect(out.res.headers.get("clear-site-data")).toBe('"cache"');
  });

  it("resets a password with a single-use link and ends every session (SRV-26)", async () => {
    const { app, t, api } = await boot();
    const id = await seedUser(app.instance.db, t, "reader", "member");
    const old = cookieFor(app, id).cookie!;
    const link = await api("POST", `/api/v1/admin/users/${id}/reset-links`, { cookie: adminCookie(app) });
    expect(link.status).toBe(201);
    expect(link.body["url"]).toBe(`${testOrigin}/reset?token=${String(link.body["token"])}`);
    const used = await api("POST", "/api/v1/auth/reset", {
      body: { token: link.body["token"], password: "my second passphrase" },
    });
    expect(used.status).toBe(200);
    expect((await api("GET", "/api/v1/me", { cookie: old })).status).toBe(401);
    expect((await api("GET", "/api/v1/me", { cookie: used.cookie! })).status).toBe(200);
    expect(
      (
        await api("POST", "/api/v1/auth/reset", {
          body: { token: link.body["token"], password: "my third passphrase" },
        })
      ).status,
    ).toBe(404);
    // A reset link is not an invite, and an invite is not a reset link.
    const inv = await api("POST", "/api/v1/admin/invites", { cookie: adminCookie(app), body: { role: "member" } });
    expect(
      (await api("POST", "/api/v1/auth/reset", { body: { token: inv.body["token"], password: "my third passphrase" } }))
        .status,
    ).toBe(404);
  });

  it("always keeps one active admin (SRV-33)", async () => {
    const { app, api } = await boot();
    const admin = adminCookie(app);
    const self = (await api("GET", "/api/v1/me", { cookie: admin })).body["id"] as string;
    const demote = await api("PUT", `/api/v1/admin/users/${self}/role`, { cookie: admin, body: { role: "member" } });
    expect(demote.body["code"]).toBe("users.last-admin");
    const disable = await api("PUT", `/api/v1/admin/users/${self}/status`, {
      cookie: admin,
      body: { status: "disabled" },
    });
    expect(disable.body["code"]).toBe("users.last-admin");
  });

  it("lets users change their own username and email, kept unique case-insensitively (SRV-20)", async () => {
    const { app, t, api } = await boot();
    const id = await seedUser(app.instance.db, t, "reader", "member", "r@example.org");
    await seedUser(app.instance.db, t, "other", "member", "o@example.org");
    const cookie = cookieFor(app, id).cookie!;
    expect((await api("PATCH", "/api/v1/me", { cookie, body: { username: "OTHER" } })).body["code"]).toBe(
      "users.username-taken",
    );
    expect((await api("PATCH", "/api/v1/me", { cookie, body: { email: "O@example.org" } })).body["code"]).toBe(
      "users.email-taken",
    );
    const ok = await api("PATCH", "/api/v1/me", { cookie, body: { username: "renamed", email: null } });
    expect(ok.body).toMatchObject({ id, username: "renamed", email: null });
    expect(
      (await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "Renamed", password: testPassword } })).status,
    ).toBe(200);
  });

  it("logs no passwords or session tokens (SRV-66, SRV-I7)", async () => {
    const t = testEnv();
    const app = await startTestApp(t);
    running.push({ app, t });
    await seedUser(app.instance.db, t, "reader", "member");
    const api = client(app);
    const r = await api("POST", "/api/v1/auth/sign-in", { body: { identifier: "reader", password: testPassword } });
    await api("GET", "/api/v1/me", { cookie: r.cookie! });
    const all = t.logs.lines.join("\n");
    expect(all).not.toContain(testPassword);
    expect(all).not.toContain(r.cookie!.split("=")[1]!);
  });
});

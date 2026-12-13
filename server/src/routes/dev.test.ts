// SPDX-License-Identifier: AGPL-3.0-only
// The dev-agent sign-in (SRV-28): absent unless flagged, and refusing with a reason unless every
// condition holds.
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { seedUser, startTestApp, testEnv, testOrigin, type TestEnv } from "../testing/harness.ts";

const token = "d".repeat(40);
const running: { app: App; t: TestEnv }[] = [];
afterEach(async () => {
  for (const { app, t } of running.splice(0)) {
    await app.stop("test");
    t.cleanup();
  }
});

async function boot(env: Record<string, string>): Promise<App> {
  const t = testEnv(env);
  const app = await startTestApp(t);
  running.push({ app, t });
  await seedUser(app.instance.db, t, "agent");
  return app;
}

async function devSignIn(
  app: App,
  body: unknown,
  origin = testOrigin,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/dev/sign-in`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("dev-agent sign-in (SRV-28)", { tags: ["integration"] }, () => {
  it("does not exist unless enabled", async () => {
    const app = await boot({});
    expect(app.router.routes.some((r) => r.operationId === "devSignIn")).toBe(false);
    expect((await devSignIn(app, { token, username: "agent" })).status).toBe(404);
  });

  it("signs in on loopback with the token, and refuses otherwise with a reason", async () => {
    const app = await boot({ LORE_DEV__AGENT_LOGIN: "true", LORE_DEV__AGENT_TOKEN: token });
    const ok = await devSignIn(app, { token, username: "agent" });
    expect(ok.status).toBe(200);
    const wrong = await devSignIn(app, { token: "x".repeat(40), username: "agent" });
    expect(wrong).toMatchObject({ status: 403, body: { code: "dev.login-refused", detail: "the token is not right" } });
    // A non-loopback Origin fails the CSRF rule first, before the route runs.
    expect((await devSignIn(app, { token, username: "agent" }, "https://evil.example")).status).toBe(403);
  });

  it("refuses with a short token or a non-loopback public URL", async () => {
    const short = await boot({ LORE_DEV__AGENT_LOGIN: "true", LORE_DEV__AGENT_TOKEN: "short" });
    expect((await devSignIn(short, { token: "short", username: "agent" })).body["detail"]).toMatch(/at least 32/);
    const remote = await boot({
      LORE_DEV__AGENT_LOGIN: "true",
      LORE_DEV__AGENT_TOKEN: token,
      LORE_PUBLIC_URL: "https://lore.example.org",
    });
    const r = await devSignIn(remote, { token, username: "agent" }, "https://lore.example.org");
    expect(r.body["detail"]).toBe("the public URL is not a loopback address");
  });
});

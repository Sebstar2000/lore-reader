// SPDX-License-Identifier: AGPL-3.0-only
// The route guard test (SRV-35, acceptance 2 and 3; blocking from M02). It enumerates the route table and
// fails when an admin route lacks the admin level, when the public list differs from the reviewed
// snapshot, or when an anonymous or member request to a guarded route is not refused (401, 403).
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, testOrigin, type TestEnv } from "../testing/harness.ts";
import { routeGuardProblems, type PublicSnapshot } from "./route-guard.ts";
import type { RouteDef } from "./router.ts";

const publicSnapshot = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "public-routes.json"), "utf8"),
) as PublicSnapshot;

let app: App;
let t: TestEnv;
let memberHeaders: () => Record<string, string>;

beforeAll(async () => {
  t = testEnv();
  app = await startTestApp(t);
  const member = await seedUser(app.instance.db, t, "member");
  memberHeaders = () => cookieFor(app, member);
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const concrete = (p: string): string => p.replace(/\{[a-zA-Z]+\}/g, "x");
const call = (r: RouteDef, headers: Record<string, string>): Promise<Response> =>
  fetch(`http://127.0.0.1:${app.port()}${concrete(r.path)}`, {
    method: r.method,
    headers: { origin: testOrigin, ...headers },
  });

describe("route guard (SRV-35)", { tags: ["integration"] }, () => {
  it("the route table declares admin levels and the reviewed public list", () => {
    expect(routeGuardProblems(app.router.routes, publicSnapshot)).toEqual([]);
  });

  it("fails on an admin route without the admin level, or an unreviewed public route", () => {
    const unguarded: RouteDef = {
      method: "GET",
      path: "/api/v1/admin/unguarded",
      access: "user",
      operationId: "unguarded",
      handler: () => ({ status: 200, json: {} }),
    };
    const extraPublic: RouteDef = { ...unguarded, path: "/api/v1/open", access: "public", operationId: "open" };
    expect(routeGuardProblems([...app.router.routes, unguarded], publicSnapshot)).toEqual([
      "GET /api/v1/admin/unguarded is an admin route without the admin level",
    ]);
    expect(routeGuardProblems([...app.router.routes, extraPublic], publicSnapshot)).toEqual([
      "GET /api/v1/open is public but not in the reviewed public list",
    ]);
  });

  it("allows the dev-agent sign-in as a public route only from the devOnly list", async () => {
    const dev = testEnv({ LORE_DEV__AGENT_LOGIN: "true", LORE_DEV__AGENT_TOKEN: "d".repeat(40) });
    const devApp = await startTestApp(dev);
    try {
      expect(devApp.router.routes.some((r) => r.operationId === "devSignIn" && r.access === "public")).toBe(true);
      expect(routeGuardProblems(devApp.router.routes, publicSnapshot)).toEqual([]);
    } finally {
      await devApp.stop("test");
      dev.cleanup();
    }
  });

  it("refuses anonymous requests to every non-public route with 401", async () => {
    const guarded = app.router.routes.filter((r) => r.access !== "public");
    expect(guarded.length).toBeGreaterThan(10);
    for (const r of guarded) {
      const res = await call(r, {});
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
      expect(((await res.json()) as { code: string }).code).toBe("auth.required");
    }
  });

  it("refuses member requests to every admin route with 403", async () => {
    const admin = app.router.routes.filter((r) => r.access === "admin");
    expect(admin.length).toBeGreaterThan(5);
    for (const r of admin) {
      const res = await call(r, memberHeaders());
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("access.forbidden");
    }
  });
});

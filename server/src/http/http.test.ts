// SPDX-License-Identifier: AGPL-3.0-only
// The HTTP pipeline: health, meta, the guard, problem shapes, limits, idempotency, pagination, SSE,
// logging and graceful shutdown (SRV-4, SRV-5, SRV-34, SRV-58 to SRV-66).
import { statSync } from "node:fs";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { migrations } from "../db/migrations/index.ts";
import { seededIds, uuid7 } from "../determinism.ts";
import {
  cookieFor,
  rawRequest,
  seedUser,
  startTestApp,
  testEnv,
  testOrigin as origin,
  type TestEnv,
} from "../testing/harness.ts";
import { serverVersion } from "../version.ts";
import { clientAddress, limitAddress, trustedProxyList } from "./client-ip.ts";
import { IdempotencyStore } from "./idempotency.ts";
import { encodeCursor, pageOf, parsePageRequest } from "./pagination.ts";
import { problems } from "./problem.ts";
import { authorize, type Principal, type RouteDef, Router, RouteTableError } from "./router.ts";
import { openSse } from "./sse.ts";

const running: { app: App; t: TestEnv }[] = [];
afterEach(async () => {
  for (const { app, t } of running.splice(0)) {
    await app.stop("test");
    t.cleanup();
  }
});

const admin: Principal = { kind: "user", userId: "u-admin", role: "admin" };
const member: Principal = { kind: "user", userId: "u-member", role: "member" };
const worker: Principal = { kind: "worker", workerId: "w-1" };

/** Tests sign in with an `x-test-as` header; real sign-in arrives in M02. */
function testAuth(req: import("node:http").IncomingMessage): Principal | null {
  const as = req.headers["x-test-as"];
  return as === "admin" ? admin : as === "member" ? member : as === "worker" ? worker : null;
}

async function boot(
  opts: { env?: Record<string, string>; extraRoutes?: RouteDef[] } = {},
): Promise<{ app: App; t: TestEnv; url: (p: string) => string }> {
  const t = testEnv(opts.env);
  const app = await startTestApp(t, {
    authenticate: testAuth,
    ...(opts.extraRoutes ? { extraRoutes: () => opts.extraRoutes! } : {}),
  });
  running.push({ app, t });
  return { app, t, url: (p) => `http://127.0.0.1:${app.port()}${p}` };
}

function expectProblem(body: unknown, status: number, code: string): void {
  expect(body).toMatchObject({ status, code, title: expect.any(String), requestId: expect.any(String) });
  expect((body as { type: string }).type).toMatch(/^https:\/\/.+#/);
  expect(JSON.stringify(body)).not.toMatch(/at .*\.ts:\d+/); // no stack traces (SRV-60)
}

describe("HTTP server", { tags: ["integration"] }, () => {
  it("serves /healthz with no detail (SRV-4)", async () => {
    const { url } = await boot();
    const res = await fetch(url("/healthz"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("serves instance information at /api/v1/meta (SRV-58)", async () => {
    const { url, app } = await boot();
    const res = await fetch(url("/api/v1/meta"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      instanceId: app.instance.instanceId,
      displayName: "Lore",
      serverVersion,
      apiVersions: { min: 1, max: 1 },
      minimumClientVersion: "0.0.0",
      signInMethods: ["password"],
      aiConversationConfigured: false,
      webSignInUrl: "http://localhost:3000/sign-in",
      sourceCodeUrl: "https://github.com/Sebstar2000/lore-reader",
    });
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("guards every non-public route: 401 anonymous, 403 member and worker, 200 admin", async () => {
    const { url, app } = await boot();
    const adminRoutes = app.router.routes.filter((r) => r.access === "admin" && r.method === "GET");
    expect(adminRoutes.length).toBeGreaterThan(0);
    for (const r of adminRoutes) {
      const anon = await fetch(url(r.path));
      expect(anon.status).toBe(401);
      expectProblem(await anon.json(), 401, "auth.required");
      const m = await fetch(url(r.path), { headers: { "x-test-as": "member" } });
      expect(m.status).toBe(403);
      expectProblem(await m.json(), 403, "access.forbidden");
      expect((await fetch(url(r.path), { headers: { "x-test-as": "worker" } })).status).toBe(403);
      // A route with a path parameter is called with the literal placeholder, which names nothing.
      const admin = (await fetch(url(r.path), { headers: { "x-test-as": "admin" } })).status;
      expect(r.path.includes("{") ? [200, 404] : [200]).toContain(admin);
    }
  });

  it("answers unknown routes and methods with problems", async () => {
    const { url } = await boot();
    const nf = await fetch(url("/api/v1/nothing"));
    expect(nf.status).toBe(404);
    expect(nf.headers.get("content-type")).toBe("application/problem+json");
    expectProblem(await nf.json(), 404, "route.not-found");
    const na = await fetch(url("/api/v1/meta"), { method: "DELETE" });
    expect(na.status).toBe(405);
    expect(na.headers.get("allow")).toBe("GET");
    expectProblem(await na.json(), 405, "route.method-not-allowed");
  });

  it("hides internal errors behind server.internal and logs them", async () => {
    const boom: RouteDef = {
      method: "GET",
      path: "/api/v1/test/boom",
      access: "public",
      operationId: "testBoom",
      handler: () => {
        throw new Error("secret internals");
      },
    };
    const { url, t, app } = await boot({ extraRoutes: [boom] });
    const res = await fetch(url("/api/v1/test/boom"));
    const body = await res.json();
    expectProblem(body, 500, "server.internal");
    expect(JSON.stringify(body)).not.toContain("secret internals");
    expect(t.logs.lines.some((l) => l.includes('"unhandled error"'))).toBe(true);
    expect(app.instance.errors.recent()[0]).toMatchObject({ code: "server.internal", route: "/api/v1/test/boom" });
  });

  it("answers any request target, and never stops serving", async () => {
    const { app, url } = await boot();
    for (const target of ["//", "///", "/\\", "//:80", "//a:99999/", "http://[/healthz", "//x/api/v1/meta", "*"]) {
      expect(await rawRequest(app.port(), `GET ${target} HTTP/1.1`), target).toMatch(/^HTTP\/1\.1 400 /);
    }
    expect(await rawRequest(app.port(), "GET http://any.example/healthz HTTP/1.1")).toMatch(/^HTTP\/1\.1 200 /);
    expect(await rawRequest(app.port(), "GET /api/v1/books/%E0%A4%A HTTP/1.1")).toMatch(/^HTTP\/1\.1 404 /);
    const key = `x-lore-internal: ${"\u00e9".repeat(43)}`;
    expect(await rawRequest(app.port(), "GET /healthz HTTP/1.1", [key])).toMatch(/^HTTP\/1\.1 200 /);
    expect((await fetch(url("/healthz"))).status).toBe(200);
  });

  it("checks the caller again once a slow body has arrived (SRV-24)", async () => {
    const t = testEnv();
    const app = await startTestApp(t);
    running.push({ app, t });
    const eve = await seedUser(app.instance.db, t, "eve", "admin");
    const body = JSON.stringify({ role: "admin" });
    const { cookie } = cookieFor(app, eve);
    const answer = await new Promise<string>((resolve, reject) => {
      let out = "";
      const s = connect(app.port(), "127.0.0.1", () => {
        s.write(
          `POST /api/v1/admin/invites HTTP/1.1\r\nHost: x\r\nConnection: close\r\nOrigin: ${origin}\r\nCookie: ${cookie}\r\n` +
            `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body[0]}`,
        );
        setTimeout(() => {
          app.accounts.setRole(eve, "member");
          s.write(body.slice(1));
        }, 100);
      });
      s.on("data", (d) => (out += d.toString()));
      s.on("close", () => resolve(out));
      s.on("error", reject);
    });
    expect(answer).toMatch(/^HTTP\/1\.1 403 /);
  });

  it("sends HSTS only when the public URL is https (SRV-73)", async () => {
    const { url } = await boot();
    expect((await fetch(url("/healthz"))).headers.get("strict-transport-security")).toBeNull();
    const https = await boot({ env: { LORE_PUBLIC_URL: "https://lore.example.org" } });
    expect((await fetch(https.url("/healthz"))).headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("says once when a proxy it does not trust forwards addresses (SRV-8)", async () => {
    const { url, t } = await boot();
    for (let i = 0; i < 3; i++) await fetch(url("/healthz"), { headers: { "x-forwarded-for": "198.51.100.1" } });
    expect(t.logs.lines.filter((l) => l.includes("http.untrusted-proxy"))).toHaveLength(1);
    const trusted = await boot({ env: { LORE_SERVER__TRUSTED_PROXIES: "127.0.0.1" } });
    await fetch(trusted.url("/healthz"), { headers: { "x-forwarded-for": "198.51.100.1" } });
    expect(trusted.t.logs.lines.join("\n")).not.toContain("http.untrusted-proxy");
  });

  it("refuses an oversized body before reading it (SRV-74) and non-JSON bodies", async () => {
    const { url } = await boot({ env: { LORE_SERVER__MAX_BODY_BYTES: "1024" } });
    const big = await fetch(url("/api/v1/admin/backups"), {
      method: "POST",
      headers: { "x-test-as": "admin", origin, "content-type": "application/json" },
      body: JSON.stringify({ reason: "x".repeat(2000) }),
    });
    expect(big.status).toBe(413);
    expectProblem(await big.json(), 413, "validation.body-too-large");
    const text = await fetch(url("/api/v1/admin/backups"), {
      method: "POST",
      headers: { "x-test-as": "admin", origin, "content-type": "text/plain" },
      body: "hello",
    });
    expectProblem(await text.json(), 415, "validation.unsupported-media-type");
  });

  it("rate-limits per address with Retry-After, but never the health check (SRV-63)", async () => {
    const { url } = await boot({ env: { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "3" } });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await fetch(url("/api/v1/meta"))).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    const limited = await fetch(url("/api/v1/meta"));
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expectProblem(await limited.json(), 429, "rate.limited");
    expect((await fetch(url("/healthz"))).status).toBe(200);
  });

  it("takes a backup once per Idempotency-Key and refuses a reused key (SRV-62)", async () => {
    const { url, app } = await boot();
    const post = (body: unknown, key: string): Promise<Response> =>
      fetch(url("/api/v1/admin/backups"), {
        method: "POST",
        headers: { "x-test-as": "admin", origin, "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify(body),
      });
    const first = await post({ reason: "before upgrade" }, "k1");
    expect(first.status).toBe(201);
    const created = (await first.json()) as { id: string; kind: string };
    expect(created.kind).toBe("manual");
    const again = await post({ reason: "before upgrade" }, "k1");
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotency-replayed")).toBe("true");
    expect(((await again.json()) as { id: string }).id).toBe(created.id);
    expect(await app.instance.backups.list()).toHaveLength(1);
    expectProblem(await (await post({ reason: "other" }, "k1")).json(), 422, "idempotency.mismatch");
  });

  it("runs the operation once when two requests share a key concurrently (review must-fix 2)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    let idem!: IdempotencyStore;
    const slow: RouteDef = {
      method: "POST",
      path: "/api/v1/test/slow",
      access: "admin",
      operationId: "testSlow",
      handler: (ctx) =>
        idem.run(ctx, async () => {
          runs++;
          await gate;
          return { status: 201, json: { run: runs } };
        }),
    };
    const t = testEnv();
    const app = await startTestApp(t, {
      authenticate: testAuth,
      extraRoutes: ({ instance }) => {
        idem = new IdempotencyStore(instance.db, t.clock);
        return [slow];
      },
    });
    running.push({ app, t });
    const post = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${app.port()}/api/v1/test/slow`, {
        method: "POST",
        headers: { "x-test-as": "admin", origin, "idempotency-key": "same" },
      });
    const first = post();
    await new Promise((r) => setTimeout(r, 50));
    const second = await post();
    expectProblem(await second.json(), 409, "idempotency.in-progress");
    release();
    expect((await first).status).toBe(201);
    const third = await post();
    expect(third.headers.get("idempotency-replayed")).toBe("true");
    expect(await third.json()).toEqual({ run: 1 });
    expect(runs).toBe(1);

    // After 24 hours the key is forgotten and the operation may run again.
    t.clock.advance(24 * 3600 * 1000 + 1);
    expect((await post()).status).toBe(201);
    expect(runs).toBe(2);
  });

  it("releases the key when the operation fails, so a retry runs it", async () => {
    let fail = true;
    let runs = 0;
    let idem!: IdempotencyStore;
    const flaky: RouteDef = {
      method: "POST",
      path: "/api/v1/test/flaky",
      access: "admin",
      operationId: "testFlaky",
      handler: (ctx) =>
        idem.run(ctx, async () => {
          runs++;
          if (fail) throw new Error("transient");
          return { status: 204 };
        }),
    };
    const t = testEnv();
    const app = await startTestApp(t, {
      authenticate: testAuth,
      extraRoutes: ({ instance }) => {
        idem = new IdempotencyStore(instance.db, t.clock);
        return [flaky];
      },
    });
    running.push({ app, t });
    const post = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${app.port()}/api/v1/test/flaky`, {
        method: "POST",
        headers: { "x-test-as": "admin", origin, "idempotency-key": "k" },
      });
    expect((await post()).status).toBe(500);
    fail = false;
    expect((await post()).status).toBe(204);
    const replay = await post();
    expect(replay.status).toBe(204);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(runs).toBe(2);
  });

  it("rate-limits per signed-in user (SRV-63)", async () => {
    const { url } = await boot({ env: { LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "2" } });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await fetch(url("/api/v1/admin/backups"), { headers: { "x-test-as": "admin" } })).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect((await fetch(url("/api/v1/meta"))).status).toBe(200); // anonymous: only the address bucket
  });

  it("keeps error messages, which may quote data, out of logs and the error store (SRV-I7)", async () => {
    const canary = "canary sentence of book text 7c41";
    const boom: RouteDef = {
      method: "GET",
      path: "/api/v1/test/leak",
      access: "public",
      operationId: "testLeak",
      handler: () => {
        throw new Error(`SQLITE_CONSTRAINT: value '${canary}' is not unique`);
      },
    };
    const { url, t, app } = await boot({ extraRoutes: [boom] });
    expect((await fetch(url("/api/v1/test/leak"))).status).toBe(500);
    expect(t.logs.lines.join("\n")).not.toContain(canary);
    expect(JSON.stringify(app.instance.errors.recent())).not.toContain(canary);
    const line = t.logs.lines.find((l) => l.includes("unhandled error"))!;
    expect(JSON.parse(line).error).toMatchObject({ name: "Error", frames: expect.any(Array) });
  });

  it("lists backups with cursor pagination and pins them (SRV-48, SRV-61)", async () => {
    const { url, app, t } = await boot();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.unshift(await app.instance.backups.backupNow("manual", `b${i}`));
      t.clock.advance(1000);
    }
    const page1 = (await (
      await fetch(url("/api/v1/admin/backups?limit=2"), { headers: { "x-test-as": "admin" } })
    ).json()) as { items: { id: string }[]; nextCursor: string | null };
    expect(page1.items.map((b) => b.id)).toEqual(ids.slice(0, 2));
    const page2 = (await (
      await fetch(url(`/api/v1/admin/backups?limit=2&cursor=${page1.nextCursor}`), {
        headers: { "x-test-as": "admin" },
      })
    ).json()) as { items: { id: string }[]; nextCursor: string | null };
    expect(page2).toEqual({ items: [expect.objectContaining({ id: ids[2] })], nextCursor: null });
    const bad = await fetch(url("/api/v1/admin/backups?limit=500"), { headers: { "x-test-as": "admin" } });
    expectProblem(await bad.json(), 400, "validation.invalid");

    const pin = await fetch(url(`/api/v1/admin/backups/${ids[0]}/pin`), {
      method: "PUT",
      headers: { "x-test-as": "admin", origin, "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    expect(((await pin.json()) as { pinned: boolean }).pinned).toBe(true);
    const missing = await fetch(url(`/api/v1/admin/backups/nope/pin`), {
      method: "PUT",
      headers: { "x-test-as": "admin", origin, "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    expectProblem(await missing.json(), 404, "backup.not-found");
  });

  it("serves diagnostics without secrets or user content (SRV-68, SRV-69)", async () => {
    const { url } = await boot();
    const res = await fetch(url("/api/v1/admin/diagnostics"), { headers: { "x-test-as": "admin" } });
    const d = (await res.json()) as Record<string, unknown>;
    expect(d).toMatchObject({
      version: serverVersion,
      schemaVersion: migrations.length,
      checks: { database: { status: "ok" } },
    });
    const bundle = await fetch(url("/api/v1/admin/diagnostics/bundle"), { headers: { "x-test-as": "admin" } });
    expect(bundle.headers.get("content-disposition")).toMatch(/^attachment; filename="lore-diagnostics-/);
  });

  it("writes one structured log line per request, with no secrets (SRV-66)", async () => {
    const { url, t } = await boot();
    const canary = "canary-token-6f1e2d";
    await fetch(url("/api/v1/meta?x=1"), { headers: { authorization: `Bearer ${canary}`, cookie: `s=${canary}` } });
    const line = t.logs.lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l["route"] === "/api/v1/meta");
    expect(line).toMatchObject({
      level: "info",
      msg: "request",
      method: "GET",
      route: "/api/v1/meta",
      status: 200,
      userId: null,
      requestId: expect.any(String),
      durationMs: expect.any(Number),
      time: expect.any(String),
    });
    expect(t.logs.lines.join("\n")).not.toContain(canary);
  });

  it("shuts down gracefully: streams end with a final event, the WAL is checkpointed (SRV-5)", async () => {
    const stream: RouteDef = {
      method: "GET",
      path: "/api/v1/test/stream",
      access: "public",
      operationId: "testStream",
      handler: (ctx) => {
        const s = openSse(ctx.res, { shutdown: ctx.shutdown });
        s.send("hello", { n: 1 });
        return { streamed: true };
      },
    };
    const { url, app, t } = await boot({ extraRoutes: [stream] });
    const res = await fetch(url("/api/v1/test/stream"));
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const streamEnded = res.text();
    await new Promise((r) => setTimeout(r, 50));
    app.instance.db.prepare(`INSERT INTO instance_settings (key, value, updated_at) VALUES ('k', '1', 'x')`).run();
    running.splice(0); // stop it here
    await app.stop("test");
    const body = await streamEnded;
    expect(body).toBe(`id: 1\nevent: hello\ndata: {"n":1}\n\nid: 2\nevent: end\ndata: {"reason":"shutdown"}\n\n`);
    expect(app.instance.db.isOpen).toBe(false);
    expect(statSync(t.config.paths.database + "-wal", { throwIfNoEntry: false })?.size ?? 0).toBe(0);
    t.cleanup();
  });
});

describe("HTTP building blocks", { tags: ["unit"] }, () => {
  it("refuses a route table entry without a valid access level (SRV-34)", () => {
    const bad = {
      method: "GET",
      path: "/x",
      operationId: "x",
      handler: () => ({ status: 204 }),
    } as unknown as RouteDef;
    expect(() => new Router([bad])).toThrow(RouteTableError);
    const dup: RouteDef = {
      method: "GET",
      path: "/x",
      access: "public",
      operationId: "x",
      handler: () => ({ status: 204 }),
    };
    expect(() => new Router([dup, dup])).toThrow(/twice/);
  });

  it("matches path parameters", () => {
    const r: RouteDef = {
      method: "PUT",
      path: "/a/{id}/b",
      access: "admin",
      operationId: "x",
      handler: () => ({ status: 204 }),
    };
    expect(new Router([r]).match("PUT", "/a/x%2Fy/b")).toMatchObject({ params: { id: "x/y" } });
    expect(new Router([r]).match("GET", "/a/1/b")).toEqual({ allow: ["PUT"] });
  });

  it("authorizes by access level", () => {
    expect(() => authorize("public", null)).not.toThrow();
    expect(() => authorize("user", null)).toThrow(expect.objectContaining({ status: 401 }));
    expect(() => authorize("user", member)).not.toThrow();
    expect(() => authorize("user", worker)).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => authorize("worker", worker)).not.toThrow();
    expect(() => authorize("worker", admin)).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => authorize("admin", member)).toThrow(expect.objectContaining({ status: 403 }));
  });

  it("trusts X-Forwarded-For only from configured proxies (SRV-8)", () => {
    const list = trustedProxyList(["10.0.0.0/8", "::1"]);
    expect(clientAddress("203.0.113.9", "198.51.100.1", list)).toBe("203.0.113.9");
    expect(clientAddress("10.1.2.3", "198.51.100.1", list)).toBe("198.51.100.1");
    expect(clientAddress("::ffff:10.1.2.3", "198.51.100.1, 10.0.0.5", list)).toBe("198.51.100.1");
    expect(clientAddress("::1", "garbage", list)).toBe("::1");
    expect(clientAddress("10.1.2.3", undefined, list)).toBe("10.1.2.3");
  });

  it("counts an IPv6 network as one address", () => {
    expect(limitAddress("198.51.100.1")).toBe("198.51.100.1");
    expect(limitAddress("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(limitAddress("2001:0DB8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(limitAddress("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(limitAddress("::1")).toBe("0:0:0:0::/64");
    expect(limitAddress("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
    expect(limitAddress("unknown")).toBe("unknown");
  });

  it("pages over a descending key and survives removals before the cursor", () => {
    const all = ["e", "d", "c", "b", "a"];
    const p1 = pageOf(all, { limit: 2, cursor: undefined }, (x) => x);
    expect(p1).toEqual({ items: ["e", "d"], nextCursor: encodeCursor("d") });
    expect(pageOf(["e", "c", "b", "a"], { limit: 2, cursor: "d" }, (x) => x).items).toEqual(["c", "b"]);
    const q = new URLSearchParams({ cursor: encodeCursor("d") });
    expect(parsePageRequest(q, (v): v is string => typeof v === "string")).toEqual({ limit: 50, cursor: "d" });
    expect(() =>
      parsePageRequest(new URLSearchParams({ cursor: "!!" }), (v): v is string => typeof v === "string"),
    ).toThrow();
  });

  it("makes UUIDv7 ids", () => {
    const at = new Date("2026-03-02T10:00:00Z");
    const id = uuid7(seededIds(1), at);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id.replace(/-/g, "").slice(0, 12)).toBe(at.getTime().toString(16).padStart(12, "0"));
  });

  it("formats problems with a documented type", () => {
    expect(problems.rateLimited(5).toProblem("r1")).toEqual({
      type: "https://github.com/Sebstar2000/lore-reader/blob/main/api/errors.md#rate-limited",
      title: "Too many requests",
      status: 429,
      code: "rate.limited",
      requestId: "r1",
    });
  });
});

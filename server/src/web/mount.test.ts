// SPDX-License-Identifier: AGPL-3.0-only
// The web app mount (WEB-O1, WEB-1), tested with a stand-in build: a tiny "SvelteKit server" that echoes
// what it was given and calls the API through the caller the server hands it.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../app.ts";
import {
  askAndLeave,
  listsOpenFiles,
  openFiles,
  rawRequest,
  removeTemp,
  startTestApp,
  tempDir,
  testEnv,
  testOrigin,
  type TestEnv,
} from "../testing/harness.ts";

const fakeServer = `
export class Server {
  constructor(manifest) { this.manifest = manifest; }
  async init() {}
  async respond(request, { getClientAddress, platform }) {
    const url = new URL(request.url);
    if (url.pathname === "/me") {
      const r = await platform.api("/api/v1/me");
      return new Response(JSON.stringify({ status: r.status, body: await r.json() }), { headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/inspect") {
      const r = await platform.api("/api/v1/auth/links/inspect", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "x", kind: "invite" }),
      });
      return new Response(String(r.status));
    }
    if (url.pathname === "/mutate") {
      try {
        await platform.api("/api/v1/me/sessions/revoke-others", { method: "POST" });
        return new Response("called");
      } catch {
        return new Response("refused");
      }
    }
    let body = "";
    try {
      body = request.method === "POST" ? await request.text() : "";
    } catch {
      return new Response("unreadable body", { status: 500 });
    }
    return new Response(JSON.stringify({ path: url.pathname, origin: url.origin, address: getClientAddress(), body }), {
      status: url.pathname === "/missing" ? 404 : 200,
      headers: { "content-type": "application/json", "set-cookie": "a=1; Path=/" },
    });
  }
}`;

function fakeBuild(): string {
  const dir = tempDir("lore-web-");
  mkdirSync(path.join(dir, "server"), { recursive: true });
  mkdirSync(path.join(dir, "client", "_app", "immutable"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), `{"type":"module"}`);
  writeFileSync(path.join(dir, "server", "index.js"), fakeServer);
  writeFileSync(
    path.join(dir, "server", "manifest.js"),
    `export const manifest = { app_dir: "_app", assets: new Set(["favicon.svg"]) };`,
  );
  writeFileSync(path.join(dir, "client", "_app", "immutable", "a.js"), "export {};");
  writeFileSync(path.join(dir, "client", "favicon.svg"), "<svg/>");
  writeFileSync(path.join(dir, "secret.txt"), "no");
  return dir;
}

let app: App | undefined;
let t: TestEnv | undefined;
let build: string | undefined;
afterEach(async () => {
  await app?.stop("test");
  t?.cleanup();
  if (build) removeTemp(build);
  app = t = build = undefined;
});

async function boot(env: Record<string, string> = {}): Promise<(p: string, init?: RequestInit) => Promise<Response>> {
  t = testEnv(env);
  build = fakeBuild();
  app = await startTestApp(t, { webDir: build });
  const port = app.port();
  return (p, init) => fetch(`http://127.0.0.1:${port}${p}`, init);
}

describe("web app mount (WEB-O1)", { tags: ["integration"] }, () => {
  it("serves pages at the public origin and assets from the build, never other files", async () => {
    const get = await boot();
    const page = await get("/books/1");
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({ path: "/books/1", origin: testOrigin, address: "127.0.0.1" });
    expect(page.headers.get("set-cookie")).toBe("a=1; Path=/");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");

    const asset = await get("/_app/immutable/a.js");
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect((await get("/favicon.svg")).headers.get("cache-control")).toBe("no-cache");
    // Outside the client directory, a path falls through to the app (here, as a page), never to a file.
    expect(await (await get("/_app/..%2f..%2fsecret.txt")).text()).not.toBe("no");
    expect((await get("/missing")).status).toBe(404);
    // The API and health stay the server's.
    expect((await get("/api/v1/nope")).headers.get("content-type")).toBe("application/problem+json");
    expect(await (await get("/healthz")).text()).toBe("ok");
  });

  it.skipIf(!listsOpenFiles)("closes the file when a visitor leaves early, which would end the server", async () => {
    const get = await boot();
    const client = path.join(build!, "client");
    writeFileSync(path.join(client, "_app", "immutable", "big.js"), Buffer.alloc(400_000, 32));
    await askAndLeave(app!.port(), "/_app/immutable/big.js");
    await vi.waitFor(() => expect(openFiles(client)).toEqual([]));
    expect((await get("/healthz")).status).toBe(200);
  });

  it("refuses cross-origin and oversized posts to pages", async () => {
    const get = await boot({ LORE_SERVER__MAX_BODY_BYTES: "4096" });
    const post = (headers: Record<string, string>, body = "x=1") =>
      get("/sign-in", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body,
      });
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ origin: "null" })).status).toBe(403);
    const ok = await post({ origin: testOrigin });
    expect(await ok.json()).toMatchObject({ body: "x=1" });
    expect((await post({ origin: testOrigin }, "x".repeat(10_000))).status).toBe(413);
    // Without a declared length (chunked), the same limit applies while the body is read.
    const chunked = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("x".repeat(10_000)));
        c.close();
      },
    });
    const r = await get("/sign-in", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: testOrigin },
      body: chunked,
      duplex: "half",
    } as RequestInit);
    expect(r.status).toBe(413);
    expect(r.headers.get("connection")).toBe("close");
  });

  it("calls the API as the browser: its cookie and address, and the page's checks (WEB-1)", async () => {
    const get = await boot();
    const anonymous = await (await get("/me")).json();
    expect(anonymous).toMatchObject({ status: 401 });
    const adminId = (app!.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const { token } = app!.accounts.sessions.create(adminId, "cookie");
    const signedIn = await (await get("/me", { headers: { cookie: `lore_session=${token}` } })).json();
    expect(signedIn).toMatchObject({ status: 200, body: { username: "admin" } });
    // A page load may read through POST routes; the page request itself carried no unsafe method.
    expect(await (await get("/inspect")).text()).toBe("404");
    // Anything else unsafe needs an unsafe page request (a checked form post).
    expect(await (await get("/mutate")).text()).toBe("refused");
    const posted = await get("/mutate", { method: "POST", headers: { origin: testOrigin } });
    expect(await posted.text()).toBe("called");
  });

  it("ignores the internal headers when they come from outside", async () => {
    const get = await boot();
    const r = await get("/api/v1/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lore-internal": "guess",
        "x-lore-client-address": "203.0.113.9",
      },
      body: JSON.stringify({ identifier: "admin", password: "x" }),
    });
    expect(r.status).toBe(403); // no Origin: the CSRF rule still applies
    // As long as the real key in characters but not in bytes: compared without failing.
    const odd = await get("/healthz", { headers: { "x-lore-internal": "a".repeat(42) + "\u00e9" } });
    expect(odd.status).toBe(200);
  });

  it("answers bad escapes and methods the app has no use for", async () => {
    const get = await boot();
    expect((await get("/_app/%E0%A4%A")).status).toBeLessThan(500);
    const raw = await rawRequest(app!.port(), "TRACE /setup HTTP/1.1", [`Origin: ${testOrigin}`]);
    expect(raw).toMatch(/^HTTP\/1\.1 405 /);
  });

  it("serves the API alone when there is no build", async () => {
    t = testEnv();
    app = await startTestApp(t, { webDir: path.join(t.dir, "missing") });
    expect((await fetch(`http://127.0.0.1:${app.port()}/`)).status).toBe(404);
    expect(t.logs.lines.join("\n")).toContain("boot.no-web");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The OpenAPI contract test (SRV-59, acceptance 17): the server's route table and api/openapi.yaml must
// list the same operations with the same access levels, every error code the server can send must be
// documented, and real responses must validate against the described schemas.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, testPassword, type TestEnv } from "../testing/harness.ts";
import { libraryShelfId } from "../accounts/users.ts";
import { buildEpub } from "../testing/zip.ts";
import { importBook, type Json } from "../testing/library.ts";
import { recipes } from "../context/recipes.ts";
import { PNG } from "pngjs";
import { fakeSource, importerEnv } from "../testing/importers.ts";

const apiDir = path.resolve(import.meta.dirname, "../../../api");
const srcDir = path.resolve(import.meta.dirname, "..");

interface Operation {
  operationId: string;
  "x-lore-access": string;
  responses: Record<string, { $ref?: string; content?: Record<string, { schema: unknown }> }>;
}
type Doc = { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, unknown> } };

const doc = parse(readFileSync(path.join(apiDir, "openapi.yaml"), "utf8")) as Doc;
const methods = ["get", "post", "put", "patch", "delete"];

let app: App;
let t: TestEnv;
const as: Record<string, () => Record<string, string>> = {};
let memberId = "";
let bookId = "";
const devToken = "d".repeat(40);

beforeAll(async () => {
  // The dev-agent sign-in is on, so its operation is checked too (SRV-28; off by default).
  t = testEnv({ LORE_DEV__AGENT_LOGIN: "true", LORE_DEV__AGENT_TOKEN: devToken, ...importerEnv });
  app = await startTestApp(t, { importerTransport: fakeSource().transport, importerSleep: () => Promise.resolve() });
  const db = app.instance.db;
  const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  memberId = await seedUser(db, t, "member", "member", "member@example.org");
  bookId = "b-contract";
  db.prepare(`INSERT INTO books (id, owner_user_id, created_at) VALUES (?, ?, ?)`).run(
    bookId,
    memberId,
    "2026-01-01T00:00:00.000Z",
  );
  db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`).run(
    bookId,
    libraryShelfId(db),
    "2026-01-01T00:00:00.000Z",
  );
  as["admin"] = () => cookieFor(app, adminId);
  as["member"] = () => cookieFor(app, memberId);
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

function ajvFor(): InstanceType<typeof Ajv2020> {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat("uri", (s: string) => URL.canParse(s));
  ajv.addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)) && /T.*Z$/.test(s));
  ajv.addSchema({ $id: "openapi", components: doc.components } as object);
  return ajv;
}

/** Rewrite `#/components/...` refs to the registered document. */
function resolveRefs(schema: unknown): unknown {
  return JSON.parse(JSON.stringify(schema).replace(/"#\/components\//g, '"openapi#/components/'));
}

/** Check one real response against the operation's described responses. */
async function expectValid(
  ajv: InstanceType<typeof Ajv2020>,
  method: string,
  p: string,
  specPath: string,
  res: Response,
): Promise<void> {
  const op = doc.paths[specPath]![method.toLowerCase()]!;
  if (res.status === 204) {
    expect(op.responses["204"], `${method} ${p} -> 204`).toBeDefined();
    return;
  }
  const response = op.responses[String(res.status)] ?? op.responses["default"]!;
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!;
  const content = response.$ref
    ? { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } }
    : response.content!;
  if (!contentType.includes("json")) {
    await res.arrayBuffer();
    const described = Object.keys(content).some(
      (k) => k === contentType || (k.endsWith("/*") && contentType.startsWith(k.slice(0, -1))),
    );
    expect(described, `${method} ${p} -> ${res.status} ${contentType}`).toBe(true);
    return;
  }
  expect(Object.keys(content), `${method} ${p} -> ${res.status}`).toContain(contentType);
  const validate = ajv.compile(resolveRefs(content[contentType]!.schema) as object);
  const body: unknown = await res.json();
  expect(validate(body), `${method} ${p} -> ${res.status}: ${JSON.stringify(validate.errors)}`).toBe(true);
}

describe("OpenAPI contract (SRV-59)", { tags: ["integration"] }, () => {
  it("lists exactly the server's routes, with the same access levels", () => {
    const fromSpec = Object.entries(doc.paths)
      .flatMap(([p, item]) =>
        Object.entries(item)
          .filter(([m]) => methods.includes(m))
          .map(([m, op]) => `${m.toUpperCase()} ${p} ${op["x-lore-access"]} ${op.operationId}`),
      )
      .sort();
    const fromServer = app.router.routes.map((r) => `${r.method} ${r.path} ${r.access} ${r.operationId}`).sort();
    expect(fromServer).toEqual(fromSpec);
  });

  it("documents a Problem response for every operation", () => {
    for (const item of Object.values(doc.paths)) {
      for (const [m, op] of Object.entries(item)) {
        if (!methods.includes(m) || op.operationId === "health") continue;
        expect(op.responses["default"]?.$ref, op.operationId).toBe("#/components/responses/Problem");
      }
    }
  });

  it("documents every error code the server can send in api/errors.md", () => {
    const docs = readFileSync(path.join(apiDir, "errors.md"), "utf8");
    const codes = new Set<string>();
    const scan = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) scan(p);
        else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
          const text = readFileSync(p, "utf8");
          for (const m of text.matchAll(/(?:ProblemError|refused)\(\s*\d+,\s*"([a-z.-]+)"/g)) codes.add(m[1]!);
        }
      }
    };
    scan(srcDir);
    expect(codes.size).toBeGreaterThan(5);
    for (const code of codes) {
      expect(docs, `api/errors.md should document ${code}`).toContain("`" + code + "`");
      expect(docs).toContain(`## ${code.replace(/\./g, "-")}`);
    }
  });

  it("real responses validate against the described schemas", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    await app.instance.backups.backupNow("manual", "contract");
    const cases: { method: string; path: string; specPath: string; as?: string; body?: unknown }[] = [
      { method: "GET", path: "/api/v1/setup", specPath: "/api/v1/setup" },
      { method: "POST", path: "/api/v1/setup", specPath: "/api/v1/setup", body: { setupToken: "x" } },
      {
        method: "POST",
        path: "/api/v1/auth/sign-in",
        specPath: "/api/v1/auth/sign-in",
        body: { identifier: "member@example.org", password: testPassword },
      },
      {
        method: "POST",
        path: "/api/v1/auth/sign-in",
        specPath: "/api/v1/auth/sign-in",
        body: { identifier: "nobody", password: "wrong password" },
      },
      {
        method: "POST",
        path: "/api/v1/auth/invites/accept",
        specPath: "/api/v1/auth/invites/accept",
        body: { token: "x" },
      },
      {
        method: "POST",
        path: "/api/v1/auth/links/inspect",
        specPath: "/api/v1/auth/links/inspect",
        body: { token: "x", kind: "invite" },
      },
      {
        method: "POST",
        path: "/api/v1/auth/reset",
        specPath: "/api/v1/auth/reset",
        body: { token: "x", password: testPassword },
      },
      {
        method: "POST",
        path: "/api/v1/dev/sign-in",
        specPath: "/api/v1/dev/sign-in",
        body: { token: devToken, username: "member" },
      },
      { method: "GET", path: "/api/v1/me", specPath: "/api/v1/me", as: "member" },
      { method: "PATCH", path: "/api/v1/me", specPath: "/api/v1/me", as: "member", body: { displayName: "M" } },
      {
        method: "PUT",
        path: "/api/v1/me/password",
        specPath: "/api/v1/me/password",
        as: "member",
        body: { currentPassword: testPassword, newPassword: testPassword, revokeOtherSessions: false },
      },
      { method: "GET", path: "/api/v1/me/sessions", specPath: "/api/v1/me/sessions", as: "member" },
      { method: "DELETE", path: "/api/v1/me/sessions/nope", specPath: "/api/v1/me/sessions/{sessionId}", as: "member" },
      {
        method: "POST",
        path: "/api/v1/me/sessions/revoke-others",
        specPath: "/api/v1/me/sessions/revoke-others",
        as: "member",
      },
      { method: "GET", path: "/api/v1/books", specPath: "/api/v1/books", as: "member" },
      { method: "GET", path: `/api/v1/books/${bookId}`, specPath: "/api/v1/books/{bookId}", as: "member" },
      { method: "GET", path: "/api/v1/books/nope", specPath: "/api/v1/books/{bookId}", as: "member" },
      {
        method: "PUT",
        path: `/api/v1/books/${bookId}/visibility`,
        specPath: "/api/v1/books/{bookId}/visibility",
        as: "member",
        body: { visibility: "library" },
      },
      { method: "GET", path: "/api/v1/admin/users", specPath: "/api/v1/admin/users", as: "admin" },
      { method: "GET", path: "/api/v1/admin/users", specPath: "/api/v1/admin/users", as: "member" },
      {
        method: "PUT",
        path: `/api/v1/admin/users/${memberId}/role`,
        specPath: "/api/v1/admin/users/{userId}/role",
        as: "admin",
        body: { role: "member" },
      },
      {
        method: "PUT",
        path: `/api/v1/admin/users/${memberId}/status`,
        specPath: "/api/v1/admin/users/{userId}/status",
        as: "admin",
        body: { status: "active" },
      },
      {
        method: "POST",
        path: `/api/v1/admin/users/${memberId}/reset-links`,
        specPath: "/api/v1/admin/users/{userId}/reset-links",
        as: "admin",
      },
      {
        method: "POST",
        path: "/api/v1/admin/invites",
        specPath: "/api/v1/admin/invites",
        as: "admin",
        body: { role: "member" },
      },
      { method: "GET", path: "/api/v1/admin/invites", specPath: "/api/v1/admin/invites", as: "admin" },
      {
        method: "DELETE",
        path: "/api/v1/admin/invites/nope",
        specPath: "/api/v1/admin/invites/{inviteId}",
        as: "admin",
      },
      { method: "POST", path: "/api/v1/auth/sign-out", specPath: "/api/v1/auth/sign-out", as: "member" },
      { method: "GET", path: "/api/v1/meta", specPath: "/api/v1/meta" },
      { method: "GET", path: "/api/v1/admin/diagnostics", specPath: "/api/v1/admin/diagnostics", as: "admin" },
      {
        method: "GET",
        path: "/api/v1/admin/diagnostics/bundle",
        specPath: "/api/v1/admin/diagnostics/bundle",
        as: "admin",
      },
      { method: "GET", path: "/api/v1/admin/policy", specPath: "/api/v1/admin/policy", as: "admin" },
      {
        method: "PUT",
        path: "/api/v1/admin/policy",
        specPath: "/api/v1/admin/policy",
        as: "admin",
        body: { outsideInArguments: true },
      },
      { method: "GET", path: "/api/v1/admin/backups", specPath: "/api/v1/admin/backups", as: "admin" },
      { method: "GET", path: "/api/v1/admin/backups?limit=0", specPath: "/api/v1/admin/backups", as: "admin" },
      { method: "GET", path: "/api/v1/admin/backups", specPath: "/api/v1/admin/backups" },
      {
        method: "POST",
        path: "/api/v1/admin/backups",
        specPath: "/api/v1/admin/backups",
        as: "admin",
        body: { reason: "c" },
      },
      {
        method: "PUT",
        path: "/api/v1/admin/backups/nope/pin",
        specPath: "/api/v1/admin/backups/{backupId}/pin",
        as: "admin",
        body: { pinned: true },
      },
    ];
    for (const c of cases) {
      const res = await fetch(base + c.path, {
        method: c.method,
        headers: {
          origin: "http://localhost:3000",
          ...(c.as ? as[c.as]!() : {}),
          ...(c.body ? { "content-type": "application/json" } : {}),
        },
        ...(c.body ? { body: JSON.stringify(c.body) } : {}),
      });
      await expectValid(ajv, c.method, c.path, c.specPath, res);
    }
  });

  it("import and text responses validate against the described schemas (M04)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const headers = { origin: "http://localhost:3000", ...as["member"]!() };
    const call = async (method: string, p: string, specPath: string, body?: unknown, raw?: Buffer): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          ...headers,
          ...(raw
            ? { "content-type": "application/octet-stream" }
            : body !== undefined
              ? { "content-type": "application/json" }
              : {}),
        },
        ...(raw ? { body: new Uint8Array(raw) } : body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return (copy.headers.get("content-type") ?? "").includes("json") ? copy.json() : undefined;
    };
    const epub = buildEpub({
      title: "Contract Book",
      identifier: "urn:uuid:5b1f0a52-0000-4000-8000-000000000001",
      language: "en",
      chapters: [
        {
          id: "c1",
          title: "Chapter One",
          body: `<p>It was a <em>quiet</em> morning on the hill.</p><p><img src="dot.png" alt="A dot"/></p>`,
        },
        { id: "c2", title: "Chapter Two", body: "<p>The second chapter begins here.</p>" },
      ],
      extra: [{ name: "OEBPS/dot.png", data: PNG.sync.write(new PNG({ width: 2, height: 2 })) }],
      manifestExtra: `<item id="dot" href="dot.png" media-type="image/png"/>`,
    });
    const started = await call("POST", "/api/v1/imports?fileName=contract.epub", "/api/v1/imports", undefined, epub);
    await call(
      "POST",
      "/api/v1/imports?fileName=contract.pdf",
      "/api/v1/imports",
      undefined,
      Buffer.from("%PDF-1.7\n"),
    );
    await app.imports.idle();
    const rec = await call("GET", `/api/v1/imports/${started.id}`, "/api/v1/imports/{importId}");
    expect(rec.status).toBe("awaiting-confirmation");
    await call("GET", "/api/v1/imports/nope", "/api/v1/imports/{importId}");
    const edited = await call("POST", `/api/v1/imports/${rec.id}/preflight`, "/api/v1/imports/{importId}/preflight", {
      revision: rec.report.revision,
      edits: { title: "Contract Book Edited" },
    });
    await call("POST", `/api/v1/imports/${rec.id}/preflight`, "/api/v1/imports/{importId}/preflight", {
      revision: 0,
      edits: {},
    });
    const done = await call("POST", `/api/v1/imports/${rec.id}/confirm`, "/api/v1/imports/{importId}/confirm", {
      revision: edited.report.revision,
    });
    await call("POST", `/api/v1/imports/${rec.id}/cancel`, "/api/v1/imports/{importId}/cancel");
    const id = done.result.bookId as string;
    const book = await call("GET", `/api/v1/books/${id}`, "/api/v1/books/{bookId}");
    expect(book.title).toBe("Contract Book Edited");
    const manifest = await call("GET", `/api/v1/books/${id}/text`, "/api/v1/books/{bookId}/text");
    await call("GET", `/api/v1/books/${id}/text?version=cv-nope`, "/api/v1/books/{bookId}/text");
    const section = manifest.sections.find((s: Json) => s.role === "body");
    const sec = await call(
      "GET",
      `/api/v1/books/${id}/text/sections/${section.id}`,
      "/api/v1/books/{bookId}/text/sections/{sectionId}",
    );
    await call("GET", `/api/v1/books/${id}/text/sections/nope`, "/api/v1/books/{bookId}/text/sections/{sectionId}");
    const image = sec.blocks.find((b: Json) => b.type === "figure");
    expect(image).toBeDefined();
    await call("GET", `/api/v1/books/${id}/assets/${image.attrs.figure}`, "/api/v1/books/{bookId}/assets/{assetId}");
    await call("GET", `/api/v1/books/${id}/assets/nope`, "/api/v1/books/{bookId}/assets/{assetId}");
    await call("POST", `/api/v1/books/${id}/reconvert`, "/api/v1/books/{bookId}/reconvert", {});
    await app.imports.idle();
  });

  it("library responses validate against the described schemas (M05)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const call = async (
      who: string,
      method: string,
      p: string,
      specPath: string,
      body?: unknown,
      raw?: Buffer,
    ): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          origin: "http://localhost:3000",
          ...as[who]!(),
          ...(raw ? { "content-type": "image/png" } : body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(raw ? { body: new Uint8Array(raw) } : body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return (copy.headers.get("content-type") ?? "").includes("json") ? copy.json() : undefined;
    };
    const sample = await call("admin", "POST", "/api/v1/admin/sample-books", "/api/v1/admin/sample-books", {
      id: "stevenson-jekyll-hyde",
    });
    await call("admin", "POST", "/api/v1/admin/sample-books", "/api/v1/admin/sample-books", { id: "nope" });
    await call("admin", "GET", "/api/v1/admin/sample-books", "/api/v1/admin/sample-books");
    const id = sample.bookId as string;
    const book = await call("member", "GET", `/api/v1/books?q=jekyll&sort=title`, "/api/v1/books");
    expect(book.items[0].id).toBe(id);
    await call("member", "GET", `/api/v1/books?sort=bad`, "/api/v1/books");
    const b = await call("admin", "PATCH", `/api/v1/books/${id}/metadata`, "/api/v1/books/{bookId}/metadata", {
      revision: book.items[0].revision,
      metadata: { editionNote: "Sample" },
    });
    await call("member", "PATCH", `/api/v1/books/${id}/metadata`, "/api/v1/books/{bookId}/metadata", {
      revision: b.revision,
    });
    // A sample is a famous book: readers are told once that a model may remember it (FIC-9).
    expect(b.wellKnown).toBe(true);
    const voices = await call("member", "GET", `/api/v1/books/${id}/voices`, "/api/v1/books/{bookId}/voices");
    expect(voices.memoryNotice).not.toBeNull();
    await call("member", "POST", `/api/v1/books/${id}/who-is`, "/api/v1/books/{bookId}/who-is", { text: "Nobody" });
    await call("member", "POST", `/api/v1/books/${id}/who-is`, "/api/v1/books/{bookId}/who-is", {});
    await call("member", "GET", `/api/v1/books/${id}/recap`, "/api/v1/books/{bookId}/recap");
    await call("admin", "PUT", `/api/v1/books/${id}/profile`, "/api/v1/books/{bookId}/profile", {
      profileId: "fiction",
    });
    await call("member", "GET", `/api/v1/books/${id}/cover?size=small`, "/api/v1/books/{bookId}/cover");
    await call(
      "admin",
      "PUT",
      `/api/v1/books/${id}/cover`,
      "/api/v1/books/{bookId}/cover",
      undefined,
      PNG.sync.write(new PNG({ width: 4, height: 6 })),
    );
    await call("member", "GET", `/api/v1/books/${id}/cover`, "/api/v1/books/{bookId}/cover");
    await call("admin", "PUT", `/api/v1/books/${id}/cover/choice`, "/api/v1/books/{bookId}/cover/choice", {
      use: "generated",
    });
    await call("member", "GET", `/api/v1/books/${id}/cover`, "/api/v1/books/{bookId}/cover");
    await call("admin", "GET", `/api/v1/books/${id}/source`, "/api/v1/books/{bookId}/source");
    await call("member", "GET", `/api/v1/books/${id}/source`, "/api/v1/books/{bookId}/source");
    const contributors = await call("member", "GET", "/api/v1/contributors", "/api/v1/contributors");
    const cid = contributors.items[0].id as string;
    await call("admin", "PATCH", `/api/v1/admin/contributors/${cid}`, "/api/v1/admin/contributors/{contributorId}", {
      sortName: "Stevenson, R. L.",
    });
    await call(
      "admin",
      "POST",
      `/api/v1/admin/contributors/${cid}/merge`,
      "/api/v1/admin/contributors/{contributorId}/merge",
      {
        intoId: "nope",
      },
    );
    await call("member", "GET", "/api/v1/profiles", "/api/v1/profiles");
    await call("member", "GET", "/api/v1/me/notices", "/api/v1/me/notices");
    await call("member", "DELETE", "/api/v1/me/notices/nope", "/api/v1/me/notices/{noticeId}");
    await call("admin", "GET", "/api/v1/admin/storage", "/api/v1/admin/storage");
    await call("admin", "GET", "/api/v1/admin/library-settings", "/api/v1/admin/library-settings");
    await call("admin", "PUT", "/api/v1/admin/library-settings", "/api/v1/admin/library-settings", {
      membersMayAdd: true,
    });
    await call("admin", "DELETE", "/api/v1/admin/private-books/nope", "/api/v1/admin/private-books/{privateBookId}");
    await call("member", "GET", `/api/v1/books/${id}/deletion`, "/api/v1/books/{bookId}/deletion");
    await call("member", "DELETE", `/api/v1/books/${id}`, "/api/v1/books/{bookId}");
    await call("admin", "DELETE", `/api/v1/books/${id}`, "/api/v1/books/{bookId}");
  });

  it("sync, reading and activity responses validate against the described schemas (M08)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const call = async (who: string, method: string, p: string, specPath: string, body?: unknown): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          origin: "http://localhost:3000",
          ...as[who]!(),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return (copy.headers.get("content-type") ?? "").includes("json") ? copy.json() : undefined;
    };
    const rec = await importBook(
      { app, headers: as["member"]!() },
      buildEpub({
        identifier: "urn:uuid:00000000-0000-4000-8000-0000000000c8",
        chapters: [{ id: "c1", title: "One", body: "<p>The ship came in at dawn and the harbour woke.</p>" }],
      }),
      "sync.epub",
    );
    const id = rec.result!.bookId;
    const m = app.text.getManifest(id);
    const block = app.text.getSection(id, m.sections.find((s) => s.counts)!.id).blocks[0]!;
    const loc = { blockId: block.id, offset: 0 };
    const owner = `expectedOwner=${memberId}`;
    await call("member", "GET", `/api/v1/sync/changes?${owner}`, "/api/v1/sync/changes");
    await call("member", "GET", `/api/v1/sync/changes?expectedOwner=nobody`, "/api/v1/sync/changes");
    await call("member", "GET", `/api/v1/sync/changes?${owner}&cursor=bad`, "/api/v1/sync/changes");
    await call("member", "GET", `/api/v1/sync/types`, "/api/v1/sync/types");
    await call("member", "POST", `/api/v1/sync/push`, "/api/v1/sync/push", {
      expectedOwner: memberId,
      mutations: [
        {
          mutationId: "contract-01",
          type: "preferences",
          id: "contract-prefs-1",
          op: "create",
          set: { scope: "user", theme: "sepia" },
        },
        {
          mutationId: "contract-02",
          type: "preferences",
          id: "contract-prefs-1",
          op: "update",
          baseRevision: 9,
          set: { theme: "black" },
        },
        { mutationId: "contract-03", type: "nothing", id: "contract-none-1", op: "create" },
      ],
    });
    const reading = `/api/v1/books/${id}/reading`;
    await call("member", "GET", `${reading}?${owner}`, "/api/v1/books/{bookId}/reading");
    const r = await call("member", "POST", `${reading}/reports`, "/api/v1/books/{bookId}/reading/reports", {
      expectedOwner: memberId,
      contentVersion: m.contentVersion,
      basis: { passId: null, generation: 0 },
      reports: [
        {
          reportId: "contract-r1",
          kind: "span",
          from: loc,
          to: { blockId: block.id, offset: block.text.length },
          via: "reading",
        },
      ],
      position: { baseRevision: 0, locator: loc },
    });
    await call("member", "POST", `${reading}/reports`, "/api/v1/books/{bookId}/reading/reports", {
      expectedOwner: memberId,
      contentVersion: "nope",
      basis: { passId: null, generation: 0 },
    });
    const basis = { passId: r.state.body.passId, generation: r.state.body.generation };
    await call("member", "POST", `${reading}/mark-read`, "/api/v1/books/{bookId}/reading/mark-read", {
      expectedOwner: memberId,
      contentVersion: m.contentVersion,
      locator: loc,
      basis,
    });
    // Captured in a pass that is not current: nothing applies (SYNC-25a).
    await call("member", "POST", `${reading}/mark-read`, "/api/v1/books/{bookId}/reading/mark-read", {
      expectedOwner: memberId,
      contentVersion: m.contentVersion,
      locator: loc,
      basis: { passId: "an-earlier-pass", generation: 0 },
    });
    await call("member", "POST", `${reading}/reports`, "/api/v1/books/{bookId}/reading/reports", {
      expectedOwner: memberId,
      contentVersion: m.contentVersion,
      basis: { passId: "an-earlier-pass", generation: 0 },
      reports: [{ reportId: "contract-r2", kind: "jump", from: loc, to: loc, via: "reading" }],
      position: { baseRevision: 0, locator: loc },
    });
    await call("member", "POST", `${reading}/move-back`, "/api/v1/books/{bookId}/reading/move-back", {
      expectedOwner: memberId,
      contentVersion: m.contentVersion,
      locator: loc,
      baseRevision: 0,
      confirmed: true,
    });
    await call("member", "POST", `${reading}/start-again`, "/api/v1/books/{bookId}/reading/start-again", {
      expectedOwner: memberId,
      baseRevision: r.state.revision + 1,
      confirmed: true,
    });
    // Annotations (M09): created through sync, listed and exported here.
    await call("member", "POST", `/api/v1/sync/push`, "/api/v1/sync/push", {
      expectedOwner: memberId,
      mutations: [
        {
          mutationId: "contract-a1",
          type: "annotation",
          id: "contract-ann-1",
          op: "create",
          set: {
            bookId: id,
            kind: "highlight",
            colour: "yellow",
            noteText: "n",
            anchor: {
              contentVersion: m.contentVersion,
              range: { start: loc, end: { blockId: block.id, offset: 8 } },
              quote: { exact: "" },
            },
          },
        },
      ],
    });
    await call("member", "GET", `/api/v1/annotations?bookId=${id}`, "/api/v1/annotations");
    await call("member", "GET", `/api/v1/annotations?bookId=${id}&sort=date&kind=note`, "/api/v1/annotations");
    await call("member", "GET", `/api/v1/annotations`, "/api/v1/annotations");
    for (const format of ["json", "markdown", "web-annotation", "csv"]) {
      await call("member", "GET", `/api/v1/annotations/export?format=${format}`, "/api/v1/annotations/export");
    }
    await call("admin", "GET", "/api/v1/admin/activity", "/api/v1/admin/activity");
    await call("member", "GET", "/api/v1/admin/activity", "/api/v1/admin/activity");
    await call("admin", "PUT", "/api/v1/admin/activity/settings", "/api/v1/admin/activity/settings", { enabled: true });
  });

  it("importer responses validate against the described schemas (M20)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const call = async (who: string, method: string, p: string, specPath: string, body?: unknown): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          origin: "http://localhost:3000",
          ...as[who]!(),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return copy.json();
    };
    await call("member", "GET", "/api/v1/importers", "/api/v1/importers");
    await call("member", "GET", "/api/v1/importers/gutenberg/catalog", "/api/v1/importers/{source}/catalog");
    await call("admin", "GET", "/api/v1/admin/importers", "/api/v1/admin/importers");
    await call("admin", "PUT", "/api/v1/admin/importers", "/api/v1/admin/importers", { autoConfirm: false });
    await call("admin", "PUT", "/api/v1/admin/importers/gutenberg", "/api/v1/admin/importers/{source}", {
      enabled: true,
    });
    await call("admin", "PUT", "/api/v1/admin/importers/nope", "/api/v1/admin/importers/{source}", { enabled: true });
    await call("member", "GET", "/api/v1/importers/gutenberg/catalog", "/api/v1/importers/{source}/catalog");
    await call(
      "admin",
      "POST",
      "/api/v1/admin/importers/gutenberg/refresh",
      "/api/v1/admin/importers/{source}/refresh",
    );
    await app.importers.idle();
    await call("member", "GET", "/api/v1/importers", "/api/v1/importers");
    await call("member", "GET", "/api/v1/importers/gutenberg/catalog?q=bacon", "/api/v1/importers/{source}/catalog");
    const job = await call("admin", "POST", "/api/v1/importers/gutenberg/jobs", "/api/v1/importers/{source}/jobs", {
      sourceBookId: "575",
    });
    await call("member", "POST", "/api/v1/importers/gutenberg/jobs", "/api/v1/importers/{source}/jobs", {
      sourceBookId: "1",
    });
    await app.importers.idle();
    await app.imports.idle();
    const done = await call("admin", "GET", `/api/v1/importer-jobs/${job.id}`, "/api/v1/importer-jobs/{jobId}");
    await call("member", "GET", `/api/v1/importer-jobs/${job.id}`, "/api/v1/importer-jobs/{jobId}");
    const rec = await call("admin", "GET", `/api/v1/imports/${done.importId}`, "/api/v1/imports/{importId}");
    const confirmed = await call(
      "admin",
      "POST",
      `/api/v1/imports/${rec.id}/confirm`,
      "/api/v1/imports/{importId}/confirm",
      { revision: rec.report.revision },
    );
    const book = await call("member", "GET", `/api/v1/books/${confirmed.result.bookId}`, "/api/v1/books/{bookId}");
    expect(book.importedFrom.sourceBookId).toBe("575");
    await call("admin", "PUT", "/api/v1/admin/importers/gutenberg", "/api/v1/admin/importers/{source}", {
      enabled: false,
    });
  });

  it("provider admin and capability responses validate against the described schemas (M10)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const call = async (method: string, p: string, specPath: string, who: string, body?: unknown): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          origin: "http://localhost:3000",
          ...as[who]!(),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return (copy.headers.get("content-type") ?? "").includes("json") ? copy.json() : undefined;
    };
    await call("GET", `/api/v1/books/${bookId}/capability`, "/api/v1/books/{bookId}/capability", "member");
    await call("GET", "/api/v1/admin/ai", "/api/v1/admin/ai", "admin");
    await call("GET", "/api/v1/admin/ai", "/api/v1/admin/ai", "member");
    const provider = await call("POST", "/api/v1/admin/ai/providers", "/api/v1/admin/ai/providers", "admin", {
      name: "Local",
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "contract-key",
    });
    await call("POST", "/api/v1/admin/ai/providers", "/api/v1/admin/ai/providers", "admin", {
      name: "x",
      baseUrl: "ftp://x",
    });
    const pp = "/api/v1/admin/ai/providers/{providerId}";
    await call("PATCH", `/api/v1/admin/ai/providers/${provider.id}`, pp, "admin", { noStore: true });
    await call("PATCH", "/api/v1/admin/ai/providers/nope", pp, "admin", { noStore: true });
    const sp = "/api/v1/admin/ai/providers/{providerId}/secret";
    await call("PUT", `/api/v1/admin/ai/providers/${provider.id}/secret`, sp, "admin", { value: "k2" });
    await call("DELETE", `/api/v1/admin/ai/providers/${provider.id}/secret`, sp, "admin");
    await call("GET", "/api/v1/admin/ai/models", "/api/v1/admin/ai/models", "admin");
    const mp = "/api/v1/admin/ai/models/{modelId}";
    const entry = {
      adapter: "openai-compatible",
      model: "local-chat",
      roles: ["chat"],
      contextWindow: 8192,
      maxOutput: 1024,
      prices: { input: 0, output: 0 },
      data: { trainsOnInputs: "no" },
    };
    await call("PUT", "/api/v1/admin/ai/models/local:chat", mp, "admin", entry);
    await call("PUT", "/api/v1/admin/ai/models/local:chat", mp, "admin", entry);
    await call("PUT", "/api/v1/admin/ai/models/in-process:bge-small-en-v1.5", mp, "admin", entry);
    const bp = "/api/v1/admin/ai/bindings/{role}";
    await call("PUT", "/api/v1/admin/ai/bindings/chat", bp, "admin", {
      providerId: provider.id,
      modelId: "local:chat",
    });
    await call("PUT", "/api/v1/admin/ai/bindings/extract", bp, "admin", {
      providerId: provider.id,
      modelId: "openai-compatible:gemini-3.1-flash-lite",
    });
    await call("POST", "/api/v1/admin/ai/bindings/embed/test", "/api/v1/admin/ai/bindings/{role}/test", "admin");
    await call("POST", "/api/v1/admin/ai/bindings/tts/test", "/api/v1/admin/ai/bindings/{role}/test", "admin");
    await call("DELETE", "/api/v1/admin/ai/bindings/chat", bp, "admin");
    await call("DELETE", "/api/v1/admin/ai/bindings/nope", bp, "admin");
    await call("GET", "/api/v1/admin/ai/budget", "/api/v1/admin/ai/budget", "admin");
    await call("PATCH", "/api/v1/admin/ai/budget", "/api/v1/admin/ai/budget", "admin", { limit: 7.5 });
    await call("PATCH", "/api/v1/admin/ai/budget", "/api/v1/admin/ai/budget", "admin", { currency: "usd" });
    await call("GET", "/api/v1/admin/ai/calls?limit=2", "/api/v1/admin/ai/calls", "admin");
    await call("GET", "/api/v1/admin/ai/calls/summary?by=role", "/api/v1/admin/ai/calls/summary", "admin");
    await call("GET", "/api/v1/admin/ai/calls/export", "/api/v1/admin/ai/calls/export", "admin");
    await call("GET", "/api/v1/admin/ai/passages", "/api/v1/admin/ai/passages", "admin");
    await call("POST", "/api/v1/admin/ai/passages/approve", "/api/v1/admin/ai/passages/approve", "admin", {});
  });

  it("context trace and dry-run responses validate against the described schemas (M13)", async () => {
    const ajv = ajvFor();
    const base = `http://127.0.0.1:${app.port()}`;
    const call = async (who: string, method: string, p: string, specPath: string, body?: unknown): Promise<Json> => {
      const res = await fetch(base + p, {
        method,
        headers: {
          origin: "http://localhost:3000",
          ...as[who]!(),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const copy = res.clone();
      await expectValid(ajv, method, p, specPath, res);
      return {
        status: res.status,
        ...((copy.headers.get("content-type") ?? "").includes("json") ? await copy.json() : {}),
      };
    };
    const rec = await importBook(
      { app, headers: as["member"]!() },
      buildEpub({
        identifier: "urn:uuid:00000000-0000-4000-8000-0000000000d3",
        chapters: [
          {
            id: "c1",
            title: "One",
            body: "<p>The ship came in at dawn and the harbour woke.</p><p>Gulls cried over the quay.</p>",
          },
        ],
      }),
      "context.epub",
      { visibility: "library" },
    );
    const id = rec.result!.bookId;
    const dp = "/api/v1/admin/context/dry-run";
    const dry = await call("admin", "POST", dp, dp, {
      bookId: id,
      question: "Where did the ship come in?",
      position: { seq: 1, offset: 5 },
    });
    expect(dry.status).toBe(200);
    await call("admin", "POST", dp, dp, { bookId: id, question: "" });
    await call("admin", "POST", dp, dp, {
      bookId: id,
      question: "What is this?",
      position: { seq: 0, offset: 3 },
      selection: { start: { seq: 1, offset: 0 }, end: { seq: 1, offset: 8 } },
    });
    const assembly = await app.engine.assemble({
      voice: { id: `book:${id}`, identity: "book", stance: "default", persona: { snapshots: [], facts: [] } },
      rules: { text: "Rules.", templates: [] },
      boundary: app.boundary.resolve(memberId, { bookIds: [id] }, "whole"),
      question: "What happens?",
      recipe: recipes.chat,
    });
    const traceId = app.traces.save(memberId, assembly);
    const tp = "/api/v1/context-traces/{traceId}";
    await call("member", "GET", `/api/v1/context-traces/${traceId}`, tp);
    await call("admin", "GET", `/api/v1/context-traces/${traceId}`, tp);
    expect((await call("member", "GET", "/api/v1/context-traces/nope", tp)).status).toBe(404);
  });

  it("uses camelCase for every described property (SRV-65)", () => {
    const bad: string[] = [];
    const walk = (node: unknown, at: string): void => {
      if (!node || typeof node !== "object") return;
      const props = (node as { properties?: Record<string, unknown> }).properties;
      if (props) for (const k of Object.keys(props)) if (!/^[a-z][a-zA-Z0-9]*$/.test(k)) bad.push(`${at}.${k}`);
      for (const [k, v] of Object.entries(node)) walk(v, `${at}/${k}`);
    };
    walk(doc, "");
    expect(bad).toEqual([]);
  });
});

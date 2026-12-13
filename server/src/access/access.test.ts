// SPDX-License-Identifier: AGPL-3.0-only
// The book access rule (SRV-37, P2, LIB-36 to LIB-38; acceptance 5). The M02 done-when check "a private
// book's routes return 404 to others" runs over every route with a {bookId}, so routes added later are
// covered without touching this test.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { libraryShelfId, personalShelfId } from "../accounts/users.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { bookUserDataQueries, canAccess } from "./books.ts";

let app: App;
let t: TestEnv;
const u: Record<string, string> = {};

function addBook(id: string, owner: string | null, shelves: string[]): void {
  const db = app.instance.db;
  db.prepare(`INSERT INTO books (id, owner_user_id, created_at) VALUES (?, ?, ?)`).run(
    id,
    owner,
    "2026-01-01T00:00:00.000Z",
  );
  for (const s of shelves) {
    db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`).run(
      id,
      s,
      "2026-01-01T00:00:00.000Z",
    );
  }
}

beforeAll(async () => {
  t = testEnv();
  app = await startTestApp(t);
  const db = app.instance.db;
  u["admin"] = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  u["alice"] = await seedUser(db, t, "alice");
  u["bob"] = await seedUser(db, t, "bob");
  addBook("private-a", u["alice"], [personalShelfId(db, u["alice"])]);
  addBook("library-a", u["alice"], [libraryShelfId(db)]);
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

async function call(method: string, path: string, user: string, body?: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${app.port()}${path}`, {
    method,
    headers: {
      ...cookieFor(app, u[user]!),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("book access (SRV-37, P2)", { tags: ["integration"] }, () => {
  it("is one rule: own the book, or be a member of a shelf it is on", () => {
    const db = app.instance.db;
    expect(canAccess(db, u["alice"]!, "private-a")).toBe(true);
    expect(canAccess(db, u["bob"]!, "private-a")).toBe(false);
    expect(canAccess(db, u["admin"]!, "private-a")).toBe(false); // admins see only size and owner (M05)
    expect(canAccess(db, u["bob"]!, "library-a")).toBe(true);
    expect(canAccess(db, u["admin"]!, "library-a")).toBe(true);
    expect(canAccess(db, u["bob"]!, "missing")).toBe(false);
    // A shared shelf grants access to its members only (schema from M02; the UI arrives with M27).
    db.prepare(`INSERT INTO shelves (id, kind, name, created_at) VALUES ('shared-1', 'shared', 'Shared', 'x')`).run();
    db.prepare(`INSERT INTO shelf_memberships (shelf_id, user_id, granted_at) VALUES ('shared-1', ?, 'x')`).run(
      u["bob"]!,
    );
    addBook("shared-book", null, ["shared-1"]);
    expect(canAccess(db, u["bob"]!, "shared-book")).toBe(true);
    expect(canAccess(db, u["alice"]!, "shared-book")).toBe(false);
  });

  it("answers 404 on every book-scoped route for a private book of another user (M02 done-when)", async () => {
    const scoped = app.router.routes.filter((r) => r.path.includes("{bookId}"));
    expect(scoped.length).toBeGreaterThanOrEqual(2);
    for (const r of scoped) {
      const path = r.path.replace("{bookId}", "private-a").replace(/\{[a-zA-Z]+\}/g, "x");
      const body = r.method === "GET" ? undefined : { visibility: "library" };
      for (const who of ["bob", "admin"]) {
        const res = await call(r.method, path, who, body);
        expect(res.status, `${who}: ${r.method} ${r.path}`).toBe(404);
        const problem = (await res.json()) as { code: string };
        expect(problem.code).toBe("book.not-found");
        // Exactly as for a book that does not exist.
        const missing = await call(
          r.method,
          r.path.replace("{bookId}", "no-such-book").replace(/\{[a-zA-Z]+\}/g, "x"),
          who,
          body,
        );
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { code: string }).code).toBe("book.not-found");
      }
    }
    expect((await call("GET", "/api/v1/books/private-a", "alice")).status).toBe(200);
  });

  it("lists only accessible books, with the same rule", async () => {
    const ids = async (who: string): Promise<string[]> =>
      ((await (await call("GET", "/api/v1/books", who)).json()) as { items: { id: string }[] }).items
        .map((b) => b.id)
        .sort();
    expect(await ids("alice")).toEqual(["library-a", "private-a"]);
    expect(await ids("bob")).toEqual(["library-a", "shared-book"]);
    const book = (await (await call("GET", "/api/v1/books/private-a", "alice")).json()) as Record<string, unknown>;
    expect(book).toMatchObject({ id: "private-a", ownedByMe: true, private: true, shelves: [{ kind: "personal" }] });
  });

  it("lets the owner move a private book to the library, and only an admin make it private again (LIB-37, LIB-38)", async () => {
    expect((await call("PUT", "/api/v1/books/library-a/visibility", "bob", { visibility: "private" })).status).toBe(
      403,
    );
    // Only a private book moves to the library, so no other shelf is ever dropped.
    const notPrivate = await call("PUT", "/api/v1/books/library-a/visibility", "alice", { visibility: "library" });
    expect(notPrivate.status).toBe(409);
    expect(((await notPrivate.json()) as { code: string }).code).toBe("book.visibility-conflict");
    const toLibrary = await call("PUT", "/api/v1/books/private-a/visibility", "alice", { visibility: "library" });
    expect(toLibrary.status).toBe(200);
    expect(await toLibrary.json()).toMatchObject({ private: false, shelves: [{ kind: "library" }] });
    expect((await call("GET", "/api/v1/books/private-a", "bob")).status).toBe(200);
    expect((await call("PUT", "/api/v1/books/private-a/visibility", "bob", { visibility: "library" })).status).toBe(
      403,
    );
    expect((await call("PUT", "/api/v1/books/private-a/visibility", "alice", { visibility: "private" })).status).toBe(
      403,
    );
    // While another reader has data on the book, it stays in the library (LIB-38). Areas that own reading
    // state and notes (M08, M09) register their queries; this one stands in for them.
    bookUserDataQueries.push(`SELECT 1 FROM shelf_memberships WHERE ? IS NOT NULL AND user_id <> ? LIMIT 1`);
    try {
      const blocked = await call("PUT", "/api/v1/books/private-a/visibility", "admin", { visibility: "private" });
      expect(blocked.status).toBe(409);
    } finally {
      bookUserDataQueries.pop();
    }
    const back = await call("PUT", "/api/v1/books/private-a/visibility", "admin", { visibility: "private" });
    expect(back.status).toBe(200);
    expect((await call("GET", "/api/v1/books/private-a", "bob")).status).toBe(404);
    expect((await call("GET", "/api/v1/books/private-a", "alice")).status).toBe(200);
  });

  it("ignores an owner id sent by the client (P1)", async () => {
    // The only body on a book route takes no owner; an ownerId is ignored, not honoured.
    const res = await call("PUT", "/api/v1/books/private-a/visibility", "alice", {
      visibility: "library",
      ownerId: u["bob"],
    });
    expect(res.status).toBe(200);
    expect(app.instance.db.prepare(`SELECT owner_user_id FROM books WHERE id = 'private-a'`).get()).toEqual({
      owner_user_id: u["alice"],
    });
  });
});

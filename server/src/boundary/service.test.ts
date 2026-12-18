// SPDX-License-Identifier: AGPL-3.0-only
// The Boundary service on a real instance (BND-1, BND-7, BND-8, B1, B12): the boundary follows stored
// reading state and never the request, refuses each failure reason, drops books the user cannot see, and
// the term index follows the book's text. Real migrations, no model calls.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Locator } from "@lore/api";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { BoundaryError } from "./core.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_SYNC__FRONTIER_TOLERANCE_CHARS: "50",
};
const filler = "The tide went out across the flats and the gulls followed it, calling. ";
const names = ["Arvelin", "Brosk", "Corrimay", "Dunwold", "Esterath"];
function epub(n = 1): Buffer {
  return buildEpub({
    title: `Boundary Book ${n}`,
    identifier: `urn:uuid:00000000-0000-4000-8000-0000000000b${n}`,
    chapters: names.map((n, i) => ({
      id: `c${i + 1}`,
      title: `Chapter ${i + 1}`,
      body: [0, 1, 2]
        .map(
          (p) =>
            `<p>${p === 1 ? `That morning they met ${n} on the road, and ${n} smiled. ` : ""}${filler.repeat(3)}</p>`,
        )
        .join(""),
    })),
  });
}

let t: TestEnv;
let app: App;
let adminId = "";
let aliceId = "";
let bobId = "";
let bookId = "";
let privateId = "";
let version = "";
let body: { id: string; len: number }[] = [];
let rid = 0;
const as = (u: string): Client => ({ app, headers: cookieFor(app, u) });
const at = (i: number, offset = 0): Locator => ({ blockId: body[i]!.id, offset });
const end = (i: number): Locator => ({ blockId: body[i]!.id, offset: body[i]!.len });

async function read(
  userId: string,
  from: Locator,
  to: Locator,
  visible?: { start: Locator; end: Locator },
): Promise<void> {
  const s = (await api(as(userId), "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${userId}`)).json;
  const r = await api(as(userId), "POST", `/api/v1/books/${bookId}/reading/reports`, {
    expectedOwner: userId,
    basis: await readingBasis(as(userId), userId, bookId),
    contentVersion: version,
    reports: [{ reportId: `rep-${String(++rid).padStart(8, "0")}`, kind: "span", from, to, via: "reading" }],
    position: {
      baseRevision: s.revision,
      locator: visible?.start ?? to,
      ...(visible ? { visibleRange: visible } : {}),
    },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

beforeAll(async () => {
  t = testEnv(env);
  app = await startTestApp(t);
  const db = app.instance.db;
  adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  aliceId = await seedUser(db, t, "alice");
  bobId = await seedUser(db, t, "bob");
  const rec = await importBook(as(adminId), epub(), "boundary.epub");
  bookId = rec.result!.bookId;
  version = rec.result!.contentVersion;
  const v = app.text.view(bookId);
  body = v.blocks
    .filter((b) => v.counts(b.seq) && b.type === "paragraph")
    .map((b) => ({ id: b.id, len: b.text.length }));
  const priv = await importBook(as(bobId), epub(2), "private.epub", { visibility: "private" });
  privateId = priv.result!.bookId;
  await new Promise((r) => setImmediate(r));
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const future = (userId: string, mode: "follow" | "whole" = "follow"): string[] =>
  app.bounded
    .futureTerms(app.boundary.resolve(userId, { bookIds: [bookId] }, mode))
    .terms.map((x) => x.term)
    .sort();

describe("the Boundary service (BND-1 to BND-9)", { tags: ["integration", "deterministic"] }, () => {
  it("indexes the book's names when it becomes ready (ING-35, readable tier)", () => {
    const row = app.instance.db
      .prepare(`SELECT terms FROM term_index_builds WHERE book_id = ? AND content_version = ?`)
      .get(bookId, version) as { terms: number } | undefined;
    expect(row?.terms).toBeGreaterThanOrEqual(names.length);
  });

  it("is 'not started' for a new reader, with every name in the future set (B12)", async () => {
    const r = await api(as(aliceId), "GET", `/api/v1/books/${bookId}/boundary`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.books[0]).toMatchObject({ kind: "point", label: "Not started yet", policy: "progressive" });
    expect(future(aliceId)).toEqual(names);
    expect(future(aliceId, "whole")).toEqual([]);
  });

  it("follows the stored reading state, not the request (B1)", async () => {
    // Read chapter 1 and the start of chapter 2 (paragraph 4 holds the second name).
    await read(aliceId, at(0), end(3), { start: at(3), end: end(3) });
    expect(future(aliceId)).toEqual(names.slice(1));
    const b = (await api(as(aliceId), "GET", `/api/v1/books/${bookId}/boundary`)).json.books[0];
    expect(b.label).toBe("Grounded to Chapter 2");
    // A request range far ahead widens it only to the frontier plus the tolerance (50 characters here,
    // which reaches the second name at offset 27 of the next paragraph, and no further).
    const hinted = app.boundary.resolve(
      aliceId,
      { bookIds: [bookId] },
      "follow",
      {},
      { bookId, range: { start: at(3), end: end(12) } },
    );
    expect(hinted.books[0]!.point).toEqual({ seq: 4, offset: 50 });
    expect(
      app.bounded
        .futureTerms(hinted)
        .terms.map((x) => x.term)
        .sort(),
    ).toEqual(names.slice(2));
    expect(hinted.books[0]!.frontier).toEqual(
      app.boundary.resolve(aliceId, { bookIds: [bookId] }, "follow").books[0]!.frontier,
    );
  });

  it("bounds a reader who went back at what is on screen, and 'furthest' at the frontier (D03)", async () => {
    await read(aliceId, at(4), end(5));
    const back = app.boundary.resolve(
      aliceId,
      { bookIds: [bookId] },
      "follow",
      {},
      { bookId, range: { start: at(0), end: end(0) } },
    );
    expect(app.bounded.futureTerms(back).terms.map((x) => x.term)).toContain(names[0]);
    const furthest = app.boundary.resolve(
      aliceId,
      { bookIds: [bookId] },
      "furthest",
      {},
      { bookId, range: { start: at(0), end: end(0) } },
    );
    expect(app.bounded.futureTerms(furthest).terms.map((x) => x.term)).not.toContain(names[1]);
  });

  it("bounds server-side text search (BND-17)", () => {
    const b = app.boundary.resolve(aliceId, { bookIds: [bookId] }, "follow");
    expect(app.bounded.searchText(b, names[0]!).length).toBe(2);
    expect(app.bounded.searchText(b, names[4]!)).toEqual([]);
  });

  it("drops books the user cannot see without revealing them (BND-7, P2)", async () => {
    expect((await api(as(aliceId), "GET", `/api/v1/books/${privateId}/boundary`)).status).toBe(404);
    expect(() => app.boundary.resolve(aliceId, { bookIds: [privateId] }, "follow")).toThrow(
      expect.objectContaining({ code: "scope-empty" }),
    );
    const set = app.boundary.resolve(
      aliceId,
      {
        collection: {
          kind: "list",
          members: [
            { bookId, order: 0 },
            { bookId: privateId, order: 1 },
          ],
        },
      },
      "follow",
    );
    expect(set.books.map((x) => x.bookId)).toEqual([bookId]);
    expect(set.excluded).toEqual([]);
  });

  it("validates the mode", async () => {
    expect((await api(as(aliceId), "GET", `/api/v1/books/${bookId}/boundary?mode=everything`)).status).toBe(400);
  });
});

describe("fail closed (BND-8, B12)", { tags: ["integration", "deterministic"] }, () => {
  const db = () => app.instance.db;
  const refused = async (userId: string, reason: string): Promise<void> => {
    const r = await api(as(userId), "GET", `/api/v1/books/${bookId}/boundary`);
    expect(r.status, JSON.stringify(r.json)).toBe(409);
    expect(r.json).toMatchObject({ code: "boundary.unavailable", reason });
    expect(() => app.boundary.resolve(userId, { bookIds: [bookId] }, "follow")).toThrow(BoundaryError);
  };

  it("refuses an unresolvable stored locator", async () => {
    await read(bobId, at(0), end(1));
    const row = db()
      .prepare(`SELECT id, body FROM sync_records WHERE owner_id = ? AND type = 'readingState' AND book_id = ?`)
      .get(bobId, bookId) as Json;
    const saved = row.body as string;
    const bodyJson = JSON.parse(saved);
    db()
      .prepare(`UPDATE sync_records SET body = ? WHERE owner_id = ? AND type = 'readingState' AND id = ?`)
      .run(JSON.stringify({ ...bodyJson, frontier: { blockId: "blk-gone", offset: 0 } }), bobId, row.id);
    await refused(bobId, "unresolvable-locator");
    // A state on a version that cannot be carried forward (SYNC-26) is a failed remap.
    db()
      .prepare(`UPDATE sync_records SET body = ? WHERE owner_id = ? AND type = 'readingState' AND id = ?`)
      .run(JSON.stringify({ ...bodyJson, contentVersion: "cv-unknown" }), bobId, row.id);
    await refused(bobId, "remap-failed");
    db()
      .prepare(`UPDATE sync_records SET body = ? WHERE owner_id = ? AND type = 'readingState' AND id = ?`)
      .run(saved, bobId, row.id);
    expect((await api(as(bobId), "GET", `/api/v1/books/${bookId}/boundary`)).status).toBe(200);
  });

  it("refuses a missing policy", async () => {
    const saved = db().prepare(`SELECT * FROM book_profiles WHERE book_id = ?`).get(bookId) as Json;
    db().prepare(`DELETE FROM book_profiles WHERE book_id = ?`).run(bookId);
    try {
      await refused(aliceId, "missing-policy");
    } finally {
      db()
        .prepare(
          `INSERT INTO book_profiles (book_id, profile_id, facets, policy, confidence, signals, confirmed_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          saved.book_id,
          saved.profile_id,
          saved.facets,
          saved.policy,
          saved.confidence,
          saved.signals,
          saved.confirmed_by,
          saved.updated_at,
        );
    }
  });

  it("refuses a book with no current content version", async () => {
    db().prepare(`UPDATE books SET current_content_version = NULL WHERE id = ?`).run(bookId);
    try {
      expect(() => app.boundary.resolve(aliceId, { bookIds: [bookId] }, "follow")).toThrow(
        expect.objectContaining({ reason: "no-content-version" }),
      );
    } finally {
      db().prepare(`UPDATE books SET current_content_version = ? WHERE id = ?`).run(version, bookId);
    }
  });
});

describe("term exemptions (BND-26)", { tags: ["integration", "deterministic"] }, () => {
  it("lets an admin exempt a term for one book, dropping it from the future set", async () => {
    const put = await api(as(adminId), "PUT", `/api/v1/admin/term-exemptions/${bookId}`, { terms: [names[4], " "] });
    expect(put.status).toBe(400);
    const ok = await api(as(adminId), "PUT", `/api/v1/admin/term-exemptions/${bookId}`, {
      terms: [names[4]!.toUpperCase()],
    });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.terms).toEqual([names[4]!.toLowerCase()]);
    expect(future(aliceId)).not.toContain(names[4]);
    expect((await api(as(adminId), "GET", `/api/v1/admin/term-exemptions`)).json.books).toEqual([
      { bookId, terms: [names[4]!.toLowerCase()] },
    ]);
    expect((await api(as(aliceId), "GET", `/api/v1/admin/term-exemptions`)).status).toBe(403);
    // A private book of someone else is not the admin's to tune, and is answered as missing (P2).
    const priv = await api(as(adminId), "PUT", `/api/v1/admin/term-exemptions/${privateId}`, { terms: ["x"] });
    expect(priv.status).toBe(404);
    await api(as(adminId), "PUT", `/api/v1/admin/term-exemptions/${bookId}`, { terms: [] });
    expect(future(aliceId)).toContain(names[4]);
  });
});

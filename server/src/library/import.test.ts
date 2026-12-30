// SPDX-License-Identifier: AGPL-3.0-only
// M04 done-when checks, through the HTTP API with real conversions: every fixture imports; the same file
// on two instances yields identical content ids; plus preflight edits, duplicates, visibility, expiry,
// re-import with remap, and that a failed or cancelled import leaves nothing visible (LIB-25).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { App } from "../app.ts";
import {
  askAndLeave,
  cookieFor,
  listsOpenFiles,
  openFiles,
  seedUser,
  startTestApp,
  testEnv,
  type TestEnv,
} from "../testing/harness.ts";
import { api, type Client, fixtureEpub, fixturesDir, importBook, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { PNG } from "pngjs";

const fixtureIds = readdirSync(path.join(fixturesDir, "books")).sort();
const storyTxt = readFileSync(
  path.join(fixturesDir, "synthetic", "synthetic-story", "the-lamplighter-of-vessmoor.txt"),
);

/** Reading every section of nine books is more requests than the default rate limit allows. */
const unlimited = { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" };

let t: TestEnv;
let app: App;
let alice: Client;
let bob: Client;
let admin: Client;

beforeAll(async () => {
  t = testEnv(unlimited);
  app = await startTestApp(t);
  const db = app.instance.db;
  const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  const aliceId = await seedUser(db, t, "alice");
  const bobId = await seedUser(db, t, "bob");
  admin = { app, headers: cookieFor(app, adminId) };
  alice = { app, headers: cookieFor(app, aliceId) };
  bob = { app, headers: cookieFor(app, bobId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

function count(table: string): number {
  return (app.instance.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe("import (M04)", { tags: ["integration"] }, () => {
  const imported = new Map<string, { bookId: string; contentVersion: string }>();

  it.each(fixtureIds)("imports the %s fixture and serves its text", async (id) => {
    const rec = await importBook(admin, fixtureEpub(id), `${id}.epub`, { allowDuplicate: "true" });
    expect(rec.status).toBe("confirmed");
    imported.set(id, rec.result!);
    const m = await api(alice, "GET", `/api/v1/books/${rec.result!.bookId}/text`);
    expect(m.status).toBe(200);
    expect(m.json.contentVersion).toBe(rec.result!.contentVersion);
    expect(m.json.sections.length).toBeGreaterThan(0);
    expect(m.json.sections.some((s: { counts: boolean }) => s.counts)).toBe(true);
    // seq is dense across the book and every block belongs to exactly one section (LIB-I3).
    let expected = 0;
    for (const s of m.json.sections) {
      const sec = await api(alice, "GET", `/api/v1/books/${rec.result!.bookId}/text/sections/${s.id}`);
      expect(sec.status).toBe(200);
      for (const b of sec.json.blocks) {
        expect(b.seq).toBe(expected++);
        expect(b.sectionId).toBe(s.id);
      }
    }
    expect(expected).toBe(m.json.stats.blocks);
  });

  it("imports the synthetic story as plain text with its chapters", async () => {
    const rec = await importBook(alice, storyTxt, "the-lamplighter-of-vessmoor.txt");
    const m = await api(alice, "GET", `/api/v1/books/${rec.result!.bookId}/text`);
    const body = m.json.sections.filter((s: { role: string }) => s.role === "body");
    expect(body.map((s: { title: string }) => s.title)).toEqual([
      "I. THE HARBOUR OFFICE",
      "II. THE FIRST LETTER",
      "III. THE BOATHOUSE",
      "IV. THE SECOND LETTER",
      "V. THE ROPEWALK",
      "VI. THE NAME IN THE OLD BOOK",
      "VII. THE GREY FACTOR",
      "VIII. SPRING",
    ]);
    expect(m.json.sections.at(-1).role).toBe("notes");
  });

  it("gives the same file the same content version and ids on two instances (LD1, LIB-16)", async () => {
    const t2 = testEnv(unlimited);
    const app2 = await startTestApp(t2);
    try {
      const adminId2 = (
        app2.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }
      ).id;
      const c2: Client = { app: app2, headers: cookieFor(app2, adminId2) };
      for (const id of ["stevenson-jekyll-hyde", "epictetus-long-short-works", "bacon-essays"]) {
        const here = imported.get(id)!;
        const there = (await importBook(c2, fixtureEpub(id), `${id}.epub`)).result!;
        expect(there.bookId).not.toBe(here.bookId);
        expect(there.contentVersion).toBe(here.contentVersion);
        const ids = (a: App, bookId: string): string[] =>
          (
            a.instance.db.prepare(`SELECT id FROM blocks WHERE book_id = ? ORDER BY seq`).all(bookId) as {
              id: string;
            }[]
          ).map((r) => r.id);
        const secs = (a: App, bookId: string): string[] =>
          (
            a.instance.db.prepare(`SELECT id FROM sections WHERE book_id = ? ORDER BY ordinal`).all(bookId) as {
              id: string;
            }[]
          ).map((r) => r.id);
        expect(ids(app2, there.bookId)).toEqual(ids(app, here.bookId));
        expect(secs(app2, there.bookId)).toEqual(secs(app, here.bookId));
      }
    } finally {
      await app2.stop("test");
      t2.cleanup();
    }
  });

  it("offers the existing book instead of a second copy, unless asked (LIB-7)", async () => {
    const up = await upload(alice, fixtureEpub("stevenson-jekyll-hyde"), "again.epub");
    expect(up.status).toBe(409);
    expect(up.json.code).toBe("import.duplicate");
    expect(up.json.bookId).toBe(imported.get("stevenson-jekyll-hyde")!.bookId);
    expect(readdirSync(app.imports.stagingRoot)).toEqual([]);
  });

  it("keeps a private book away from everyone else, and its duplicate check too (P2, LIB-36)", async () => {
    const bytes = buildEpub({
      identifier: "urn:lore-test:private",
      chapters: [{ id: "c1", title: "One", body: "<p>A private page.</p>" }],
    });
    const rec = await importBook(bob, bytes, "private.epub", { visibility: "private" });
    const bookId = rec.result!.bookId;
    expect((await api(bob, "GET", `/api/v1/books/${bookId}`)).json.private).toBe(true);
    expect((await api(alice, "GET", `/api/v1/books/${bookId}/text`)).status).toBe(404);
    expect((await api(alice, "GET", `/api/v1/books`)).json.items.map((b: { id: string }) => b.id)).not.toContain(
      bookId,
    );
    // Alice importing the same file is not told the private book exists.
    const again = await upload(alice, bytes, "private.epub");
    expect(again.status).toBe(202);
    expect(again.json.report.source.duplicates).toEqual([]);
    expect((await api(alice, "POST", `/api/v1/imports/${again.json.id}/cancel`)).status).toBe(200);
    // Bob cannot read Alice's import record.
    expect((await api(bob, "GET", `/api/v1/imports/${again.json.id}`)).status).toBe(404);
  });

  it("applies preflight edits: roles, exclusion, merge and split, with revisions (LIB-23, LIB-24)", async () => {
    const bytes = buildEpub({
      identifier: "urn:lore-test:preflight",
      chapters: [
        { id: "pre", title: "Preface", body: "<h1>Preface</h1><p>Written later, with hindsight.</p>" },
        {
          id: "c1",
          title: "Chapter One",
          body: "<h1>Chapter One</h1><p>First.</p><h2>An inner heading</h2><p>Second.</p>",
        },
        { id: "c2", title: "Chapter Two", body: "<h1>Chapter Two</h1><p>Third.</p>" },
        { id: "lic", title: "Licence", body: "<h1>Licence</h1><p>The Full Project Gutenberg License applies.</p>" },
      ],
    });
    const up = await upload(alice, bytes, "preflight.epub");
    const r = up.json.report;
    expect(r.sections.map((s: { proposedRole: string }) => s.proposedRole)).toEqual(["front", "body", "body", "body"]);
    expect(r.sections[3].preselectedExclusion).toBe("the source's licence text");
    expect(r.sections[3].excluded).toBe(true);
    const c1 = r.sections[1];
    expect(c1.splitPoints).toHaveLength(1);

    const stale = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, { revision: 99, edits: {} });
    expect(stale.json.code).toBe("import.stale-revision");
    const bad = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: 1,
      edits: { sections: { nope: { role: "body" } } },
    });
    expect(bad.status).toBe(400);

    const edited = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: 1,
      edits: {
        title: "Edited title",
        splits: [c1.splitPoints[0].blockKey],
        sections: { [r.sections[2].key]: { mergeWithPrevious: true }, [r.sections[0].key]: { role: "back" } },
      },
    });
    expect(edited.status).toBe(200);
    expect(edited.json.report.revision).toBe(2);
    // The report lists the split-off section, so it can be given its own role before confirming.
    const splitRow = edited.json.report.sections.find((s: { splitAt: string | null }) => s.splitAt !== null);
    expect(splitRow.splitAt).toBe(c1.splitPoints[0].blockKey);
    expect(splitRow.title).toBe("An inner heading");
    const roled = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: 2,
      edits: { sections: { [splitRow.key]: { role: "back" } } },
    });
    expect(roled.status).toBe(200);
    const done = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: 3 });
    expect(done.status).toBe(200);
    const m = (await api(alice, "GET", `/api/v1/books/${done.json.result.bookId}/text`)).json;
    expect(m.sections.map((s: { title: string; role: string }) => `${s.role}:${s.title}`)).toEqual([
      "back:Preface",
      "body:Chapter One",
      "back:An inner heading",
    ]);
    const merged = (
      await api(alice, "GET", `/api/v1/books/${done.json.result.bookId}/text/sections/${m.sections[2].id}`)
    ).json;
    expect(merged.blocks.map((b: { text: string }) => b.text)).toEqual([
      "An inner heading",
      "Second.",
      "Chapter Two",
      "Third.",
    ]);
    expect((await api(alice, "GET", `/api/v1/books/${done.json.result.bookId}`)).json.title).toBe("Edited title");
  });

  it("expires unconfirmed imports and removes their files (LIB-27)", async () => {
    const bytes = buildEpub({
      identifier: "urn:lore-test:expire",
      chapters: [{ id: "c1", title: "One", body: "<p>Soon gone.</p>" }],
    });
    const up = await upload(alice, bytes, "expire.epub");
    const dir = path.join(app.imports.stagingRoot, up.json.id);
    expect(existsSync(dir)).toBe(true);
    t.clock.advance(6 * 86_400_000);
    expect(await app.imports.expire()).toBe(0);
    t.clock.advance(2 * 86_400_000);
    expect(await app.imports.expire()).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect((await api(alice, "GET", `/api/v1/imports/${up.json.id}`)).json.status).toBe("expired");
  });

  it("keeps the stored source when one re-import is confirmed twice at once (LIB-7, LIB-25)", async () => {
    const chapters = (word: string) => [
      { id: "c1", title: "One", body: `<p>The ${word} lamp was lit at dusk by the keeper of the hill road.</p>` },
      { id: "c2", title: "Two", body: "<p>The second chapter stays the same in both editions.</p>" },
    ];
    const first = await importBook(
      alice,
      buildEpub({ identifier: "urn:lore-test:double", chapters: chapters("old") }),
      "d.epub",
    );
    const bookId = first.result!.bookId;
    const second = buildEpub({ identifier: "urn:lore-test:double", chapters: chapters("new") });
    const up = await upload(alice, second, "d2.epub", { targetBookId: bookId });
    expect(up.json.status).toBe("awaiting-confirmation");
    const path_ = `/api/v1/imports/${up.json.id}/confirm`;
    const body = { revision: up.json.report.revision };
    const [a, b] = await Promise.all([api(alice, "POST", path_, body), api(alice, "POST", path_, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const cv = (a.status === 200 ? a : b).json.result.contentVersion as string;
    const row = app.instance.db
      .prepare(`SELECT source_file, source_hash FROM content_versions WHERE book_id = ? AND id = ?`)
      .get(bookId, cv) as { source_file: string; source_hash: string };
    const stored = readFileSync(path.join(app.instance.config.paths.data, row.source_file));
    expect(createHash("sha256").update(stored).digest("hex")).toBe(row.source_hash);
    expect(stored.equals(second)).toBe(true);
  });

  it("replaces a truncated source left at the final path by a crash (LIB-7)", async () => {
    const chapters = (word: string) => [
      { id: "c1", title: "One", body: `<p>The ${word} bell rang twice over the harbour wall.</p>` },
    ];
    const first = await importBook(
      alice,
      buildEpub({ identifier: "urn:lore-test:trunc", chapters: chapters("old") }),
      "t.epub",
    );
    const bookId = first.result!.bookId;
    const second = buildEpub({ identifier: "urn:lore-test:trunc", chapters: chapters("new") });
    const up = await upload(alice, second, "t2.epub", { targetBookId: bookId });
    const cv = up.json.report.contentVersion as string;
    const dir = path.join(app.instance.config.paths.data, "books", bookId, cv);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "source.epub"), second.subarray(0, 100));
    const r = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
    expect(r.status).toBe(200);
    expect(r.json.result.contentVersion).toBe(cv);
    expect(readFileSync(path.join(dir, "source.epub")).equals(second)).toBe(true);
  });

  it("answers a missing asset file with a server error and keeps serving (LIB-7)", async () => {
    const png = PNG.sync.write(new PNG({ width: 2, height: 2 }));
    const rec = await importBook(
      alice,
      buildEpub({
        identifier: "urn:lore-test:asset",
        chapters: [{ id: "c1", title: "One", body: `<p>Text.</p><p><img src="a.png" alt="A"/></p>` }],
        extra: [{ name: "OEBPS/a.png", data: png }],
        manifestExtra: `<item id="a" href="a.png" media-type="image/png"/>`,
      }),
      "asset.epub",
    );
    const bookId = rec.result!.bookId;
    const asset = app.instance.db.prepare(`SELECT id, file FROM assets WHERE book_id = ?`).get(bookId) as {
      id: string;
      file: string;
    };
    // A reader who leaves while a file is opened leaves none open: one left behind would end the server.
    if (listsOpenFiles) {
      const books = path.join(app.instance.config.paths.data, "books", bookId);
      const cookie = [`Cookie: ${alice.headers["cookie"]!}`];
      for (const file of [`assets/${asset.id}`, "source"])
        await askAndLeave(app.port(), `/api/v1/books/${bookId}/${file}`, cookie, 60);
      await vi.waitFor(() => expect(openFiles(books)).toEqual([]));
    }
    rmSync(path.join(app.instance.config.paths.data, asset.file));
    const r = await api(alice, "GET", `/api/v1/books/${bookId}/assets/${asset.id}`);
    expect(r.status).toBe(500);
    expect((await api(alice, "GET", `/api/v1/books/${bookId}`)).status).toBe(200);
  });

  it("leaves nothing visible when an import fails or is cancelled (LIB-25)", async () => {
    const books = count("books");
    const versions = count("content_versions");
    const timedOut = await startTestApp(testEnvShared(), { conversionTimeoutMs: 1 });
    try {
      const adminId = (
        timedOut.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }
      ).id;
      const c: Client = { app: timedOut, headers: cookieFor(timedOut, adminId) };
      const up = await upload(c, fixtureEpub("baum-oz-1"), "slow.epub");
      expect(up.json.status).toBe("failed");
      expect(up.json.error.code).toBe("conversion-timeout");
      expect(readdirSync(timedOut.imports.stagingRoot)).toEqual([]);
      expect((timedOut.instance.db.prepare(`SELECT COUNT(*) AS n FROM books`).get() as { n: number }).n).toBe(0);
    } finally {
      await timedOut.stop("test");
    }
    const up = await upload(
      alice,
      buildEpub({ identifier: "urn:lore-test:cancel", chapters: [{ id: "c", title: "C", body: "<p>x</p>" }] }),
      "c.epub",
    );
    await api(alice, "POST", `/api/v1/imports/${up.json.id}/cancel`);
    expect((await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: 1 })).status).toBe(409);
    expect(count("books")).toBe(books);
    expect(count("content_versions")).toBe(versions);
  });
});

let shared: TestEnv | undefined;
function testEnvShared(): TestEnv {
  shared ??= testEnv(unlimited);
  return shared;
}
afterAll(() => shared?.cleanup());

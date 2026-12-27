// SPDX-License-Identifier: AGPL-3.0-only
// M20 checks: the Project Gutenberg importer through the HTTP API against a fake source (no network).
// Done when: an admin imports a listed fixture from the catalogue with provenance and the rights label.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { fakeSource, type FakeSource, importerEnv, sourceShapedEpub } from "../testing/importers.ts";
import { api, type Client, type Json } from "../testing/library.ts";
import { ZipReader } from "../library/zip.ts";
import { confidentReport } from "../library/imports.ts";
import { ContentPolicy } from "../policy/policy.ts";
import { csvRows } from "./csv.ts";
import { parseGutenbergCatalog } from "./gutenberg.ts";
import { stripGutenbergEpub } from "./gutenberg-strip.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fetchTransport, importerUserAgent, SourceClient } from "./http.ts";

const unlimited = { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" };
const limits = { maxEntries: 10_000, maxTotalBytes: 1e9, maxRatio: 200 };

interface World {
  t: TestEnv;
  app: App;
  source: FakeSource;
  admin: Client;
  member: Client;
}

async function world(): Promise<World> {
  const t = testEnv({ ...unlimited, ...importerEnv });
  const source = fakeSource();
  const app = await startTestApp(t, { importerTransport: source.transport, importerSleep: () => Promise.resolve() });
  const db = app.instance.db;
  const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  const memberId = await seedUser(db, t, "member");
  return {
    t,
    app,
    source,
    admin: { app, headers: cookieFor(app, adminId) },
    member: { app, headers: cookieFor(app, memberId) },
  };
}

async function settle(app: App): Promise<void> {
  await app.importers.idle();
  await app.imports.idle();
  await app.importers.idle();
}

async function enableAndRefresh(w: World): Promise<void> {
  expect((await api(w.admin, "PUT", "/api/v1/admin/importers/gutenberg", { enabled: true })).status).toBe(200);
  expect((await api(w.admin, "POST", "/api/v1/admin/importers/gutenberg/refresh")).status).toBe(202);
  await settle(w.app);
}

async function runJob(c: Client, sourceBookId: string, visibility = "library"): Promise<Json> {
  const r = await api(c, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId, visibility });
  expect(r.status, JSON.stringify(r.json)).toBe(202);
  await settle(c.app);
  return (await api(c, "GET", `/api/v1/importer-jobs/${r.json.id}`)).json;
}

describe("Project Gutenberg importer (M20)", { tags: ["integration"] }, () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => {
    await w.app.stop("test");
    w.t.cleanup();
  });

  it("is off by default and never reaches the source until an admin asks (LIB-53, LIB-54)", async () => {
    expect((await api(w.member, "GET", "/api/v1/importers")).json.items).toEqual([]);
    const admin = await api(w.admin, "GET", "/api/v1/admin/importers");
    expect(admin.json.autoConfirm).toBe(false);
    expect(admin.json.items[0]).toMatchObject({ id: "gutenberg", enabled: false, access: "catalogue-dump" });
    expect(admin.json.items[0].catalog).toMatchObject({ entries: 0, refreshedAt: null });
    const search = await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?q=essays");
    expect(search.status).toBe(409);
    expect(search.json.code).toBe("importer.disabled");
    expect((await api(w.member, "PUT", "/api/v1/admin/importers/gutenberg", { enabled: true })).status).toBe(403);
    expect((await api(w.member, "GET", "/api/v1/importers/nope/catalog")).status).toBe(404);
    expect(w.source.requests).toEqual([]);
  });

  it("refreshes the offline catalogue on demand, text entries only, with a generic client name", async () => {
    await enableAndRefresh(w);
    const admin = await api(w.admin, "GET", "/api/v1/admin/importers");
    expect(admin.json.items[0].catalog).toMatchObject({ entries: 4, refreshing: false, lastError: null });
    expect(w.source.requests.map((r) => r.url)).toEqual(["https://catalogue.test/pg_catalog.csv.gz"]);
    expect(w.source.requests[0]!.headers["user-agent"]).toBe(importerUserAgent);
    expect(importerUserAgent).not.toMatch(/localhost|admin|@/);
    const list = await api(w.member, "GET", "/api/v1/importers");
    expect(list.json.items).toMatchObject([{ id: "gutenberg", displayName: "Project Gutenberg" }]);
  });

  it("searches the cached catalogue by words, author and number (WEB-17)", async () => {
    const s = await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?q=ESSAYS%20bacon");
    expect(s.status).toBe(200);
    expect(s.json.items.map((e: Json) => e.id)).toEqual(["575"]);
    expect(s.json.items[0]).toMatchObject({ title: "The Essays or Counsels, Civil and Moral", bookId: null });
    const byId = await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?q=%2316950");
    expect(byId.json.items.map((e: Json) => e.id)).toEqual(["16950"]);
    const all = await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?limit=2");
    expect(all.json.total).toBe(4);
    expect(all.json.items).toHaveLength(2);
    const next = await api(
      w.member,
      "GET",
      `/api/v1/importers/gutenberg/catalog?limit=2&cursor=${all.json.nextCursor}`,
    );
    expect(next.json.items).toHaveLength(2);
    expect(next.json.nextCursor).toBeNull();
    expect((await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?q=recording")).json.items).toEqual([]);
  });

  it("an admin imports a listed book with provenance and the rights label (Done when)", async () => {
    const before = w.source.requests.length;
    const job = await runJob(w.admin, "575");
    expect(job).toMatchObject({ status: "imported", sourceBookId: "575", error: null });
    // The catalogue record first (rights), then the book; both from the mirror.
    expect(w.source.requests.slice(before).map((r) => r.url)).toEqual([
      "https://mirror.test/cache/epub/575/pg575.rdf",
      "https://mirror.test/cache/epub/575/pg575-images-3.epub",
    ]);
    const rec = (await api(w.admin, "GET", `/api/v1/imports/${job.importId}`)).json;
    expect(rec.status).toBe("awaiting-confirmation");
    expect(rec.report.rights).toEqual({
      label: "public-domain",
      source: "Project Gutenberg",
      sourceId: "575",
      note: "Public domain in the US; check your country.",
    });
    expect(rec.report.metadata.identifiers).toEqual([{ scheme: "gutenberg", value: "575" }]);
    expect(rec.report.metadata.title).toBe("The Essays or Counsels, Civil and Moral");
    // The catalogue record fills what the file lacks: the summary and its subject heading, and the
    // author in reading order, all marked as coming from the importer.
    expect(rec.report.metadata.contributors).toEqual([
      { name: "Francis Bacon", role: "author", sortName: "Bacon, Francis" },
    ]);
    expect(rec.report.metadata.description).toMatch(/^A test summary of a book of short essays\./);
    expect(rec.report.metadata.subjects).toContain("Test subject heading");
    // Nothing of the source's wrapping survives into the sections.
    expect(rec.report.sections.some((s: Json) => /gutenberg|licen[cs]e/i.test(s.title ?? ""))).toBe(false);
    const done = await api(w.admin, "POST", `/api/v1/imports/${rec.id}/confirm`, { revision: rec.report.revision });
    expect(done.status).toBe(200);
    const bookId = done.json.result.bookId as string;
    const book = (await api(w.member, "GET", `/api/v1/books/${bookId}`)).json;
    expect(book.rights).toMatchObject({ label: "public-domain", source: "Project Gutenberg", sourceId: "575" });
    // The source says who wrote it, so its author may speak in the first person (D22 as amended).
    const policy = new ContentPolicy({ db: w.app.instance.db, clock: w.t.clock, settings: w.app.instance.settings });
    expect(policy.authorKnown(bookId)).toBe(true);
    // The confirmed book keeps what the record filled in.
    expect(JSON.stringify(book)).toContain("Francis Bacon");
    expect(JSON.stringify(book)).toContain("Test subject heading");
    expect(book.importedFrom).toMatchObject({
      source: "gutenberg",
      sourceBookId: "575",
      sourceUrl: "https://mirror.test/cache/epub/575/pg575-images-3.epub",
      edition: "eBook #575, released June 1, 1996, last updated October 14, 2013",
      treatment: "stripped",
    });
    expect(book.importedFrom.removed).toEqual(
      expect.arrayContaining(["generated cover and cover page", "source licence footer"]),
    );
    expect(book.importedFrom.retrievedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(book.private).toBe(false);
    // The canonical text never names the source.
    const manifest = (await api(w.member, "GET", `/api/v1/books/${bookId}/text`)).json;
    for (const s of manifest.sections) {
      const sec = (await api(w.member, "GET", `/api/v1/books/${bookId}/text/sections/${s.id}`)).json;
      for (const b of sec.blocks) expect(b.text).not.toMatch(/gutenberg/i);
    }
    // The search now points at the book.
    const s = await api(w.member, "GET", "/api/v1/importers/gutenberg/catalog?q=bacon");
    expect(s.json.items[0].bookId).toBe(bookId);
  });

  it("a second fetch of the same book finds the first, from the download cache", async () => {
    const before = w.source.requests.length;
    const job = await runJob(w.member, "575");
    expect(job.status).toBe("failed");
    expect(job.error.code).toBe("import.duplicate");
    expect(job.existingBookId).toBeTruthy();
    expect(w.source.requests.length).toBe(before);
  });

  it("excludes works the source marks as copyrighted, without downloading them (LIB-57)", async () => {
    const job = await runJob(w.admin, "99999");
    expect(job.status).toBe("failed");
    expect(job.error.code).toBe("importer.excluded");
    expect(w.source.requests.some((r) => r.url.includes("pg99999-images"))).toBe(false);
    expect((await api(w.admin, "GET", "/api/v1/importers/gutenberg/catalog?q=synthetic")).json.items).toEqual([]);
    const again = await api(w.admin, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId: "99999" });
    expect(again.status).toBe(422);
    expect(again.json.code).toBe("importer.excluded");
  });

  it("keeps a book that names the source in its own text unchanged, licence included (LIB-55)", async () => {
    const job = await runJob(w.member, "16950", "private");
    expect(job.status).toBe("imported");
    const rec = (await api(w.member, "GET", `/api/v1/imports/${job.importId}`)).json;
    expect(rec.status).toBe("awaiting-confirmation");
    // The licence stays in the file, shown and preselected for exclusion as for any upload (LIB-24).
    expect(rec.report.sections.some((s: Json) => s.preselectedExclusion !== null && s.excluded)).toBe(true);
    const done = await api(w.member, "POST", `/api/v1/imports/${rec.id}/confirm`, { revision: rec.report.revision });
    const book = (await api(w.member, "GET", `/api/v1/books/${done.json.result.bookId}`)).json;
    expect(book.private).toBe(true);
    expect(book.importedFrom).toMatchObject({ treatment: "unchanged", removed: [] });
  });

  it("refuses unknown books, and members when only admins add to the library", async () => {
    const unknown = await api(w.member, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId: "123456" });
    expect(unknown.status).toBe(404);
    expect(unknown.json.code).toBe("importer.book-not-found");
    expect((await api(w.admin, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: false })).status).toBe(200);
    const lib = await api(w.member, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId: "575" });
    expect(lib.status).toBe(403);
    expect(lib.json.code).toBe("import.library-admins-only");
    await api(w.admin, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: true });
    const bad = await api(w.member, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId: 575 });
    expect(bad.status).toBe(400);
    expect((await api(w.member, "GET", "/api/v1/importer-jobs/nope")).status).toBe(404);
  });

  it("an admin can turn a source off again", async () => {
    await api(w.admin, "PUT", "/api/v1/admin/importers/gutenberg", { enabled: false });
    expect((await api(w.member, "GET", "/api/v1/importers")).json.items).toEqual([]);
    const r = await api(w.member, "POST", "/api/v1/importers/gutenberg/jobs", { sourceBookId: "575" });
    expect(r.json.code).toBe("importer.disabled");
  });
});

describe("automatic confirmation of importer jobs (LIB-26)", { tags: ["integration"] }, () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    await enableAndRefresh(w);
  });
  afterAll(async () => {
    await w.app.stop("test");
    w.t.cleanup();
  });

  it("confirms a confident report by itself only when an admin allows it", async () => {
    // Off by default: a confident report still waits for a person.
    const waiting = await runJob(w.admin, "43", "private");
    expect((await api(w.admin, "GET", `/api/v1/imports/${waiting.importId}`)).json.status).toBe(
      "awaiting-confirmation",
    );
    await api(w.admin, "POST", `/api/v1/imports/${waiting.importId}/cancel`);
    expect((await api(w.admin, "PUT", "/api/v1/admin/importers", { autoConfirm: true })).json.autoConfirm).toBe(true);
    const job = await runJob(w.admin, "43");
    const rec = (await api(w.admin, "GET", `/api/v1/imports/${job.importId}`)).json;
    expect(rec.status).toBe("confirmed");
    const book = (await api(w.admin, "GET", `/api/v1/books/${rec.result.bookId}`)).json;
    expect(book.rights.label).toBe("public-domain");
    expect(book.importedFrom.sourceBookId).toBe("43");
    // A report with uncertain section roles waits for a person even then.
    const unsure = await runJob(w.admin, "575");
    const unsureRec = (await api(w.admin, "GET", `/api/v1/imports/${unsure.importId}`)).json;
    expect(unsureRec.status).toBe("awaiting-confirmation");
    expect(confidentReport(unsureRec.report)).toBe(false);
  });
});

describe("the order of search results (WEB-17)", { tags: ["integration"] }, () => {
  it("lists an exact title before titles that only contain the words", async () => {
    const w = await world();
    try {
      const row = (id: string, title: string): string =>
        `${id},Text,2000-01-01,"${title}",en,"Example, Invented",Testing`;
      const csv = [
        "Text#,Type,Issued,Title,Language,Authors,Subjects",
        row("1", "A Guide to the Placeholder Title"),
        row("2", "Return of the Placeholder Title"),
        row("3", "The Placeholder Title"),
        row("4", "The Placeholder Title"),
        row("5", "A Title for the Placeholder"),
      ].join("\n");
      w.source.routes.set(importerEnv.LORE_IMPORTERS__GUTENBERG_CATALOG_URL, Buffer.from(csv));
      await enableAndRefresh(w);
      const ids = async (q: string): Promise<string[]> =>
        (await api(w.member, "GET", `/api/v1/importers/gutenberg/catalog?q=${encodeURIComponent(q)}`)).json.items.map(
          (e: Json) => e.id,
        );
      expect(await ids("The Placeholder Title")).toEqual(["3", "4", "1", "5", "2"]);
      // Case, punctuation and the leading article do not matter.
      expect(await ids("placeholder title")).toEqual(["3", "4", "1", "5", "2"]);
      // With no exact title, title order as before.
      expect(await ids("placeholder")).toEqual(["1", "5", "2", "3", "4"]);
    } finally {
      await w.app.stop("test");
      w.t.cleanup();
    }
  });
});

describe("the cached catalogue across a restart (LIB-54)", { tags: ["integration"] }, () => {
  it("keeps the catalogue and its summary without asking the source again", async () => {
    const w = await world();
    try {
      await enableAndRefresh(w);
      await w.app.stop("restart");
      const source = fakeSource();
      const app = await startTestApp(w.t, {
        importerTransport: source.transport,
        importerSleep: () => Promise.resolve(),
      });
      try {
        const db = app.instance.db;
        const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
        const admin = { app, headers: cookieFor(app, adminId) };
        const view = await api(admin, "GET", "/api/v1/admin/importers");
        expect(view.json.items[0]).toMatchObject({ enabled: true, catalog: { entries: 4 } });
        const s = await api(admin, "GET", "/api/v1/importers/gutenberg/catalog?q=bacon");
        expect(s.json.items.map((e: Json) => e.id)).toEqual(["575"]);
        expect(source.requests).toEqual([]);
        // A job whose import was already recorded is never fetched or imported again on resume.
        const count = (): number => (db.prepare(`SELECT COUNT(*) AS n FROM imports`).get() as { n: number }).n;
        const before = count();
        db.prepare(
          `INSERT INTO importer_jobs (id, source, source_book_id, requested_by, visibility, status, import_id, created_at, updated_at)
           VALUES ('job-resumed', 'gutenberg', '575', ?, 'library', 'fetching', 'imp-x', 'now', 'now')`,
        ).run(adminId);
        app.importers.resume();
        await app.importers.idle();
        expect(app.importers.job("job-resumed", adminId).status).toBe("imported");
        expect(count()).toBe(before);
        expect(source.requests).toEqual([]);
      } finally {
        await app.stop("test");
      }
    } finally {
      w.t.cleanup();
    }
  });
});

describe("importer pieces", { tags: ["unit"] }, () => {
  it("reads quoted CSV fields with commas, quotes and line breaks", () => {
    const rows = [...csvRows('a,b\r\n1,"x, ""y""\nz"\n2,')];
    expect(rows).toEqual([
      ["a", "b"],
      ["1", 'x, "y"\nz'],
      ["2", ""],
    ]);
    const cat = parseGutenbergCatalog('Text#,Type,Title,Authors\n1,Text,"A\n Title","B, C"\n2,Sound,D,E\nx,Text,F,G\n');
    expect(cat).toEqual([{ id: "1", title: "A Title", authors: "B, C", language: "", issued: "", subjects: "" }]);
  });

  it("strips completely and deterministically, or not at all", () => {
    const input = sourceShapedEpub("bacon-essays", "575");
    const a = stripGutenbergEpub(input, "575", limits);
    const b = stripGutenbergEpub(input, "575", limits);
    expect(a.treatment).toBe("stripped");
    expect(a.bytes.equals(b.bytes)).toBe(true);
    expect(a.rights).toBe("Public domain in the USA.");
    const z = new ZipReader(a.bytes, limits);
    expect(z.names[0]).toBe("mimetype");
    for (const n of z.names) if (/\.(x?html|opf|ncx|css)$/.test(n)) expect(z.readText(n)).not.toMatch(/gutenberg/i);
    expect(z.names.some((n) => /wrap0000|pg-footer|cover\.png/.test(n))).toBe(false);
    expect(a.isbns).toEqual([]);
    const withIsbn = stripGutenbergEpub(
      sourceShapedEpub("bacon-essays", "575", { isbn: "978-0-00-000000-2" }),
      "575",
      limits,
    );
    expect(withIsbn.treatment).toBe("stripped");
    expect(withIsbn.isbns).toEqual(["9780000000002"]);
    const kept = stripGutenbergEpub(sourceShapedEpub("bacon-essays", "575", { mention: true }), "575", limits);
    expect(kept.treatment).toBe("unchanged");
    expect(kept.removed).toEqual([]);
  });

  it("follows a redirect only on the requested host (SRV-75)", async () => {
    const server = createServer((req, res) => {
      const port = (server.address() as AddressInfo).port;
      if (req.url === "/same") res.writeHead(302, { location: `http://127.0.0.1:${port}/file` }).end();
      else if (req.url === "/away") res.writeHead(302, { location: `http://localhost:${port}/file` }).end();
      else res.writeHead(200).end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const init = { headers: {}, maxBytes: 100, timeoutMs: 5000 };
    try {
      expect((await fetchTransport(`${base}/same`, init)).body.toString()).toBe("ok");
      await expect(fetchTransport(`${base}/away`, init)).rejects.toThrow(/another host/);
      await expect(fetchTransport(`${base}/same`, { ...init, maxBytes: 1 })).rejects.toThrow(/larger/);
    } finally {
      server.close();
    }
  });

  it("waits between requests to a source and caches downloads (LIB-54)", async () => {
    let now = 1000;
    const waits: number[] = [];
    let calls = 0;
    const { tempDir, removeTemp } = await import("../testing/harness.ts");
    const dir = tempDir();
    try {
      const c = new SourceClient({
        transport: () => {
          calls++;
          now += 100;
          return Promise.resolve({ status: 200, body: Buffer.from("ok") });
        },
        minIntervalMs: 2000,
        now: () => now,
        sleep: (ms) => {
          waits.push(ms);
          now += ms;
          return Promise.resolve();
        },
        cache: { dir, maxAgeMs: 1e15 },
      });
      await Promise.all([c.get("https://s.test/a", 10), c.get("https://s.test/b", 10)]);
      expect(waits).toEqual([2000]);
      expect((await c.get("https://s.test/c", 10, true)).toString()).toBe("ok");
      expect((await c.get("https://s.test/c", 10, true)).toString()).toBe("ok");
      expect(calls).toBe(3);
      await expect(
        new SourceClient({
          transport: () => Promise.resolve({ status: 503, body: Buffer.alloc(0) }),
          minIntervalMs: 0,
        }).get("https://s.test/x", 10),
      ).rejects.toThrow(/503/);
    } finally {
      removeTemp(dir);
    }
  });
});

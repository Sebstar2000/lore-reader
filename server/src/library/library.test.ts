// SPDX-License-Identifier: AGPL-3.0-only
// M05 checks through the HTTP API: metadata and identifiers from the file, contributors as shared
// records, covers, rights labels, profile detection, preflight edits that never make a content version,
// browsing and search, deleting a book and downloading its source, storage, settings and sample books.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { restore } from "../backups/restore.ts";
import { api, type Client, fixtureEpub, importBook, type Json, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { generatedCoverSvg, makeCover } from "./covers.ts";
import { libraryDataFiles } from "./files.ts";
import { collectBookFiles } from "./gc.ts";
import { readOpfMetadata } from "./opf-metadata.ts";
import { ContentPolicy } from "../policy/policy.ts";
import { parseXml, findFirst } from "./xml.ts";
import { convertTxt } from "./txt.ts";
import { proposeProfile, detectStructure } from "./profiles.ts";
import type { RawBook } from "./types.ts";

const unlimited = { LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" };

let t: TestEnv;
let app: App;
let admin: Client;
let alice: Client;
let bob: Client;
let aliceId = "";

beforeAll(async () => {
  t = testEnv(unlimited);
  app = await startTestApp(t);
  const db = app.instance.db;
  const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  aliceId = await seedUser(db, t, "alice");
  const bobId = await seedUser(db, t, "bob");
  admin = { app, headers: cookieFor(app, adminId) };
  alice = { app, headers: cookieFor(app, aliceId) };
  bob = { app, headers: cookieFor(app, bobId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const chapters = (
  n: number,
  text = "The ship came in at dawn and the harbour woke.",
): { id: string; title: string; body: string }[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `c${i + 1}`,
    title: `Chapter ${i + 1}`,
    body: `<p>${text} Part ${i + 1}.</p>`,
  }));

let uid = 0;
function epub(
  opts: { title?: string; metadata?: string; manifest?: string; extra?: { name: string; data: Buffer }[] } = {},
): Buffer {
  return buildEpub({
    title: opts.title ?? "A Test Book",
    identifier: `urn:uuid:00000000-0000-4000-8000-${String(++uid).padStart(12, "0")}`,
    chapters: chapters(3),
    ...(opts.metadata ? { metadataExtra: opts.metadata } : {}),
    ...(opts.manifest ? { manifestExtra: opts.manifest } : {}),
    ...(opts.extra ? { extra: opts.extra } : {}),
  });
}

function png(width: number, height: number): Buffer {
  const img = new PNG({ width, height });
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = 200;
    img.data[i + 1] = 40;
    img.data[i + 2] = 40;
    img.data[i + 3] = 255;
  }
  return PNG.sync.write(img);
}

const RICH = `
<dc:title id="sub">A Subtitle Here</dc:title><meta refines="#sub" property="title-type">subtitle</meta>
<dc:creator id="a1">Émile Zolá-Test</dc:creator><meta refines="#a1" property="role" scheme="marc:relators">aut</meta>
<meta refines="#a1" property="file-as">Zolá-Test, Émile</meta>
<dc:contributor id="t1">Tess Translator</dc:contributor><meta refines="#t1" property="role" scheme="marc:relators">trl</meta>
<dc:contributor id="p1">Some Producer</dc:contributor><meta refines="#p1" property="role" scheme="marc:relators">bkp</meta>
<dc:description>&lt;p&gt;A &lt;b&gt;fine&lt;/b&gt; book.&lt;script&gt;alert(1)&lt;/script&gt;&lt;/p&gt;</dc:description>
<dc:publisher>Test Press</dc:publisher>
<dc:subject>Fiction</dc:subject><dc:subject>Sea stories</dc:subject>
<dc:date>2019-05-01</dc:date>
<dc:identifier>urn:isbn:978-0-00-000000-2</dc:identifier>
<meta property="belongs-to-collection" id="s1">The Harbour Cycle</meta>
<meta refines="#s1" property="collection-type">series</meta><meta refines="#s1" property="group-position">2</meta>`;

describe("metadata from the file (LIB-28, LIB-29, LIB-28a)", { tags: ["unit"] }, () => {
  it("reads EPUB 3 refinements, roles, dates, subjects, description and series", () => {
    const meta = findFirst(parseXml(`<package><metadata>${RICH}</metadata></package>`), "metadata");
    const m = readOpfMetadata(meta);
    expect(m.subtitle).toBe("A Subtitle Here");
    expect(m.contributors).toEqual([
      { name: "Émile Zolá-Test", role: "author", sortName: "Zolá-Test, Émile" },
      { name: "Tess Translator", role: "translator" },
    ]);
    expect(m.description).toBe("A fine book.");
    expect(m.publisher).toBe("Test Press");
    expect(m.subjects).toEqual(["Fiction", "Sea stories"]);
    expect(m.editionDate).toBe("2019-05-01");
    expect(m.originalPublished).toBeUndefined();
    expect(m.series).toEqual({ name: "The Harbour Cycle", index: 2 });
  });

  it("reads EPUB 2 attributes and Calibre series", () => {
    const meta = findFirst(
      parseXml(`<package><metadata xmlns:opf="http://www.idpf.org/2007/opf">
        <dc:creator opf:role="aut" opf:file-as="Doe, Jane">Jane Doe</dc:creator>
        <dc:date opf:event="original-publication">1851</dc:date><dc:date opf:event="publication">2001-02</dc:date>
        <meta name="calibre:series" content="Old Tales"/><meta name="calibre:series_index" content="3.5"/>
      </metadata></package>`),
      "metadata",
    );
    const m = readOpfMetadata(meta);
    expect(m.contributors).toEqual([{ name: "Jane Doe", role: "author", sortName: "Doe, Jane" }]);
    expect(m.originalPublished).toBe("1851");
    expect(m.editionDate).toBe("2001-02");
    expect(m.series).toEqual({ name: "Old Tales", index: 3.5 });
  });

  it("reads plain-text header fields and the ebook number", () => {
    const raw = convertTxt(
      Buffer.from(
        "Title: The Quiet Hill\n\nAuthor: Anna Example and Ben Sample\n\nTranslator: Carl Third\n\nRelease Date: March 3, 2004 [EBook #12345]\n\nLanguage: English\n\n\nCHAPTER I\n\nIt was quiet.\n",
      ),
      "hill.txt",
    );
    expect(raw.metadata.contributors).toEqual([
      { name: "Anna Example", role: "author" },
      { name: "Ben Sample", role: "author" },
      { name: "Carl Third", role: "translator" },
    ]);
    expect(raw.metadata.identifiers).toEqual([{ scheme: "gutenberg", value: "12345" }]);
    expect(raw.metadata.strongestIdentifier).toBe("gutenberg:12345");
    expect(raw.metadata.language).toBe("en");
    expect(raw.metadata.editionDate).toBe("2004-03-03");
  });
});

describe("covers (LIB-32)", { tags: ["unit"] }, () => {
  it("scales covers down to the standard sizes, never up, as JPEG", () => {
    const r = makeCover(png(1000, 1500), 40_000_000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.images.map((i) => [i.size, i.width, i.height, i.mediaType])).toEqual([
      ["small", 160, 240, "image/jpeg"],
      ["medium", 400, 600, "image/jpeg"],
      ["large", 800, 1200, "image/jpeg"],
    ]);
    const tiny = makeCover(png(100, 150), 40_000_000);
    expect(tiny.ok && tiny.images.every((i) => i.width === 100)).toBe(true);
    expect(makeCover(Buffer.from("not an image"), 40_000_000).ok).toBe(false);
  });

  it("generates a typographic cover with escaped text", () => {
    const svg = generatedCoverSvg('Tom & "Jerry" <b>', ["A. Writer"]);
    expect(svg).toContain("Tom &#38;");
    expect(svg).not.toMatch(/<b>|<script/);
    expect(generatedCoverSvg("Same", [])).toBe(generatedCoverSvg("Same", []));
  });
});

describe("profile detection (LIB-18 to LIB-21)", { tags: ["unit", "deterministic"] }, () => {
  const raw = (subjects: string[] | undefined, text: string): RawBook => ({
    format: "epub",
    converter: { id: "x", version: "1" },
    metadata: { identifiers: [], ...(subjects ? { subjects } : {}) },
    assets: [],
    warnings: [],
    sections: Array.from({ length: 6 }, (_, i) => ({
      key: `s${i}`,
      sourceRef: `s${i}`,
      title: `Chapter ${i + 1}`,
      level: 1,
      proposal: { role: "body" as const, confidence: 1, reason: "" },
      blocks: [{ key: `b${i}`, type: "paragraph" as const, text, marks: [], attrs: {} }],
    })),
  });
  const story = `“Come here,” said Marrow to Tellis. Then Marrow saw Quill and Tellis by the Vessel.`;
  const argument = `Therefore the good is what reason chooses; it follows that virtue is enough. Thus we must conclude so. Hence again.`;

  it("proposes fiction from a fiction subject, with structure signals", () => {
    const b = raw(["Fiction"], story);
    const p = proposeProfile(b, detectStructure(b));
    expect(p.profileId).toBe("fiction");
    expect(p.policy).toBe("progressive");
    expect(p.facets).toEqual(["prose", "narrative"]);
    expect(p.confidence).toBeGreaterThanOrEqual(0.6);
    expect(p.signals.some((s) => s.kind === "sample")).toBe(true);
  });

  it("proposes the open philosophy profile only from metadata", () => {
    const withSubject = raw(["Philosophy, Ancient"], argument);
    expect(proposeProfile(withSubject, detectStructure(withSubject)).profileId).toBe("philosophy-essays");
    const silent = raw(undefined, argument);
    const p = proposeProfile(silent, detectStructure(silent));
    expect(p.profileId).toBeNull();
    expect(p.policy).toBe("progressive");
    expect(p.note).toMatch(/leans towards essays/);
  });

  it("proposes no profile and progressive when metadata is silent and no model is bound (LIB-21)", async () => {
    // The Stevenson fixture has no subjects: it reads, with the safest policy.
    const up = await upload(alice, fixtureEpub("stevenson-jekyll-hyde"), "jh.epub");
    expect(up.json.report.profile.profileId).toBeNull();
    expect(up.json.report.profile.chosen.policy).toBe("progressive");
    expect(up.json.report.profile.modelCall).toBeNull();
    expect(up.json.report.structure.facets[0]).toMatchObject({ facet: "prose", applied: true });
    await api(alice, "POST", `/api/v1/imports/${up.json.id}/cancel`);
  });
});

describe("preflight and the book record (LIB-23, LIB-31, LIB-33, LIB-34)", { tags: ["integration"] }, () => {
  it("reports metadata with provenance, takes edits, and edits never change the content version", async () => {
    const bytes = epub({ title: "Harbour Lights", metadata: RICH });
    const up = await upload(alice, bytes, "harbour.epub");
    const r = up.json.report;
    expect(r.metadata).toMatchObject({
      title: "Harbour Lights",
      subtitle: "A Subtitle Here",
      publisher: "Test Press",
      series: { name: "The Harbour Cycle", index: 2 },
    });
    expect(r.metadata.identifiers).toContainEqual({ scheme: "isbn", value: "urn:isbn:978-0-00-000000-2" });
    expect(r.metadata.provenance.title).toEqual({ kind: "source" });
    expect(r.profile.profileId).toBe("fiction");
    expect(r.rights).toEqual({ label: "user-supplied" });
    const before = r.contentVersion;

    const refused = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: r.revision,
      edits: { rights: { label: "public-domain" } },
    });
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe("book.rights-not-allowed");

    const edited = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: r.revision,
      edits: {
        metadata: { subtitle: "Second Light", editionNote: "Corrected text", workId: "harbour-lights" },
        profile: { profileId: null, policy: "progressive" },
        cover: "generated",
      },
    });
    expect(edited.status).toBe(200);
    const e = edited.json.report;
    expect(e.contentVersion).toBe(before);
    expect(e.metadata.subtitle).toBe("Second Light");
    expect(e.metadata.provenance.subtitle).toMatchObject({ kind: "edited", userId: aliceId });
    expect(e.profile.chosen.profileId).toBeNull();

    const bad = await api(alice, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: e.revision,
      edits: { metadata: { originalPublished: "last year" } },
    });
    expect(bad.status).toBe(400);

    const done = await api(alice, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: e.revision });
    expect(done.status).toBe(200);
    expect(done.json.result.contentVersion).toBe(before);
    const book = (await api(alice, "GET", `/api/v1/books/${done.json.result.bookId}`)).json;
    expect(book).toMatchObject({
      title: "Harbour Lights",
      subtitle: "Second Light",
      editionNote: "Corrected text",
      workId: "harbour-lights",
      editionDate: "2019-05-01",
      subjects: ["Fiction", "Sea stories"],
      rights: { label: "user-supplied" },
      cover: { kind: "generated" },
      profile: { profileId: null, policy: "progressive", confirmed: true },
      capability: { tier: "readable" },
      permissions: { edit: true, downloadSource: true },
    });
    expect(book.contributors.map((c: Json) => [c.name, c.role, c.sortName])).toEqual([
      ["Émile Zolá-Test", "author", "Zolá-Test, Émile"],
      ["Tess Translator", "translator", "Translator, Tess"],
    ]);
  });

  it("stores the source's cover in standard sizes and serves it, and a generated one otherwise", async () => {
    const cover = png(600, 900);
    const rec = await importBook(
      alice,
      epub({
        title: "With A Cover",
        manifest: `<item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/>`,
        extra: [{ name: "OEBPS/cover.png", data: cover }],
      }),
      "cover.epub",
    );
    const id = rec.result!.bookId;
    const book = (await api(alice, "GET", `/api/v1/books/${id}`)).json;
    expect(book.cover.kind).toBe("source");
    const small = await fetch(`http://127.0.0.1:${app.port()}${book.cover.url}&size=small`, { headers: alice.headers });
    expect(small.status).toBe(200);
    expect(small.headers.get("content-type")).toBe("image/jpeg");
    expect(small.headers.get("cache-control")).toContain("immutable");
    expect(small.headers.get("vary")).toBe("Cookie"); // Another account in this browser asks again (P7).
    expect((await small.arrayBuffer()).byteLength).toBeGreaterThan(100);

    // Upload a replacement, then go back to the source cover, then to a generated one.
    const up = await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/cover`, {
      method: "PUT",
      headers: { ...alice.headers, "content-type": "image/png" },
      body: new Uint8Array(png(300, 450)),
    });
    expect(up.status).toBe(200);
    expect(((await up.json()) as Json).cover.kind).toBe("upload");
    const back = await api(alice, "PUT", `/api/v1/books/${id}/cover/choice`, { use: "source" });
    expect(back.json.cover.kind).toBe("source");
    // The uploaded cover's files are pruned once it is no longer current.
    const files = app.instance.db.prepare(`SELECT DISTINCT kind FROM book_covers WHERE book_id = ?`).all(id) as Json[];
    expect(files.map((f) => f.kind)).toEqual(["source"]);
    const gen = await api(alice, "PUT", `/api/v1/books/${id}/cover/choice`, { use: "generated" });
    const svg = await fetch(`http://127.0.0.1:${app.port()}${gen.json.cover.url}`, { headers: alice.headers });
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    expect(await svg.text()).toContain("With A Cover");

    const notImage = await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/cover`, {
      method: "PUT",
      headers: { ...alice.headers, "content-type": "image/png" },
      body: "nope",
    });
    expect(notImage.status).toBe(422);
    // Bob can read the library book but cannot change it.
    expect((await api(bob, "PUT", `/api/v1/books/${id}/cover/choice`, { use: "generated" })).status).toBe(403);
  });

  it("keeps an uploaded cover through a re-import unless the preflight picks another", async () => {
    const withCover = (): Buffer =>
      epub({
        title: "Cover Kept",
        manifest: `<item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/>`,
        extra: [{ name: "OEBPS/cover.png", data: png(300, 450) }],
      });
    const id = (await importBook(alice, withCover(), "kept.epub")).result!.bookId as string;
    const up = await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/cover`, {
      method: "PUT",
      headers: { ...alice.headers, "content-type": "image/png" },
      body: new Uint8Array(png(200, 300)),
    });
    expect(up.status).toBe(200);

    // The report says the upload stays, and confirming as reported keeps it.
    const again = await upload(alice, withCover(), "kept2.epub", { targetBookId: id });
    expect(again.json.report.cover).toMatchObject({ current: "upload", chosen: "keep" });
    let r = await api(alice, "POST", `/api/v1/imports/${again.json.id}/confirm`, {
      revision: again.json.report.revision,
    });
    expect(r.status).toBe(200);
    expect((await api(alice, "GET", `/api/v1/books/${id}`)).json.cover.kind).toBe("upload");

    // Picking a cover replaces it; picking `keep` again drops that choice.
    const third = await upload(alice, withCover(), "kept3.epub", { targetBookId: id });
    let edit = await api(alice, "POST", `/api/v1/imports/${third.json.id}/preflight`, {
      revision: third.json.report.revision,
      edits: { cover: "generated" },
    });
    expect(edit.json.report.cover.chosen).toBe("generated");
    edit = await api(alice, "POST", `/api/v1/imports/${third.json.id}/preflight`, {
      revision: edit.json.report.revision,
      edits: { cover: "keep" },
    });
    expect(edit.json.report.cover.chosen).toBe("keep");
    edit = await api(alice, "POST", `/api/v1/imports/${third.json.id}/preflight`, {
      revision: edit.json.report.revision,
      edits: { cover: "source" },
    });
    r = await api(alice, "POST", `/api/v1/imports/${third.json.id}/confirm`, { revision: edit.json.report.revision });
    expect(r.status).toBe(200);
    expect((await api(alice, "GET", `/api/v1/books/${id}`)).json.cover.kind).toBe("source");
  });

  it("edits metadata with compare-and-swap, shares contributors, and lets only admins label public domain", async () => {
    const a = (
      await importBook(
        alice,
        epub({ title: "First of Two", metadata: `<dc:creator>Ann Shared</dc:creator>` }),
        "a.epub",
      )
    ).result!.bookId;
    const b = (
      await importBook(
        bob,
        epub({ title: "Second of Two", metadata: `<dc:creator>ann  shared</dc:creator>` }),
        "b.epub",
      )
    ).result!.bookId;
    const ba = (await api(alice, "GET", `/api/v1/books/${a}`)).json;
    const bb = (await api(alice, "GET", `/api/v1/books/${b}`)).json;
    expect(ba.contributors[0].id).toBe(bb.contributors[0].id);

    const stale = await api(alice, "PATCH", `/api/v1/books/${a}/metadata`, {
      revision: ba.revision + 5,
      metadata: { title: "X" },
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("book.stale-revision");
    const ok = await api(alice, "PATCH", `/api/v1/books/${a}/metadata`, {
      revision: ba.revision,
      metadata: { title: "The First of Two", series: { name: "Pairs", index: 1 } },
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ title: "The First of Two", sortTitle: "First of Two", revision: ba.revision + 1 });
    expect(ok.json.contentVersion).toBe(ba.contentVersion);
    expect(
      (await api(bob, "PATCH", `/api/v1/books/${a}/metadata`, { revision: ok.json.revision, metadata: {} })).status,
    ).toBe(403);
    expect(
      (
        await api(alice, "PATCH", `/api/v1/books/${a}/metadata`, {
          revision: ok.json.revision,
          rights: { label: "public-domain" },
        })
      ).status,
    ).toBe(403);
    const pd = await api(admin, "PATCH", `/api/v1/books/${a}/metadata`, {
      revision: ok.json.revision,
      rights: { label: "public-domain", source: "Test archive", sourceId: "42" },
    });
    expect(pd.json.rights).toEqual({ label: "public-domain", source: "Test archive", sourceId: "42" });

    // Admin renames and merges contributors; search follows.
    const c = ba.contributors[0].id;
    const ren = await api(admin, "PATCH", `/api/v1/admin/contributors/${c}`, {
      name: "Ann Sharéd",
      sortName: "Sharéd, Ann",
    });
    expect(ren.status).toBe(200);
    expect((await api(alice, "GET", `/api/v1/books?q=shared%20ann`)).json.items.map((x: Json) => x.id).sort()).toEqual(
      [a, b].sort(),
    );
    const other = (
      await importBook(alice, epub({ title: "Third", metadata: `<dc:creator>A. Shared</dc:creator>` }), "c.epub")
    ).result!.bookId;
    const otherC = (await api(alice, "GET", `/api/v1/books/${other}`)).json.contributors[0].id;
    expect((await api(admin, "PATCH", `/api/v1/admin/contributors/${otherC}`, { name: "Ann Sharéd" })).status).toBe(
      409,
    );
    const merged = await api(admin, "POST", `/api/v1/admin/contributors/${otherC}/merge`, { intoId: c });
    expect(merged.status).toBe(200);
    expect((await api(alice, "GET", `/api/v1/books/${other}`)).json.contributors[0].id).toBe(c);
    // A later import with the merged-away spelling matches the merged record.
    const later = (
      await importBook(alice, epub({ title: "Fourth", metadata: `<dc:creator>A. Shared</dc:creator>` }), "d.epub")
    ).result!.bookId;
    expect((await api(alice, "GET", `/api/v1/books/${later}`)).json.contributors[0].id).toBe(c);
    expect((await api(alice, "PATCH", `/api/v1/admin/contributors/${c}`, { name: "x" })).status).toBe(403);
  });

  it("changes the profile with updateBookProfile", async () => {
    const id = (await importBook(alice, epub({ title: "Profiled" }), "p.epub")).result!.bookId;
    const r = await api(alice, "PUT", `/api/v1/books/${id}/profile`, { profileId: "philosophy-essays" });
    expect(r.json.profile).toMatchObject({ profileId: "philosophy-essays", policy: "open", confirmed: true });
    expect((await api(alice, "PUT", `/api/v1/books/${id}/profile`, { profileId: "nope" })).status).toBe(400);
    expect(
      (await api(alice, "PUT", `/api/v1/books/${id}/profile`, { profileId: null, policy: "per-unit" })).status,
    ).toBe(400);
    expect((await api(bob, "PUT", `/api/v1/books/${id}/profile`, { profileId: null })).status).toBe(403);
    const list = await api(alice, "GET", "/api/v1/profiles");
    expect(list.json.items.map((p: Json) => p.id)).toEqual(["fiction", "philosophy-essays"]);
  });
});

describe("browse and search (LIB-61, LIB-62, LIB-I8)", { tags: ["integration"] }, () => {
  it("searches case- and diacritic-insensitively, filters, sorts and pages, and never shows another user's private book", async () => {
    const pub = (
      await importBook(
        alice,
        epub({
          title: "Brontë Weather",
          metadata: `<dc:creator>Cara Moorland</dc:creator><dc:subject>Moors</dc:subject>`,
        }),
        "w.epub",
      )
    ).result!.bookId;
    const priv = (await importBook(alice, epub({ title: "Bronte Diary" }), "d.epub", { visibility: "private" })).result!
      .bookId;

    const mine = await api(alice, "GET", "/api/v1/books?q=BRONTE");
    expect(mine.json.items.map((b: Json) => b.id).sort()).toEqual([pub, priv].sort());
    const theirs = await api(bob, "GET", "/api/v1/books?q=bronte");
    expect(theirs.json.items.map((b: Json) => b.id)).toEqual([pub]);
    expect((await api(bob, "GET", `/api/v1/books/${priv}`)).status).toBe(404);
    expect((await api(alice, "GET", "/api/v1/books?q=moorland")).json.items.map((b: Json) => b.id)).toEqual([pub]);
    expect((await api(alice, "GET", "/api/v1/books?q=moors")).json.items.map((b: Json) => b.id)).toEqual([pub]);
    expect((await api(alice, "GET", "/api/v1/books?q=100%25")).json.items).toEqual([]);

    expect((await api(alice, "GET", "/api/v1/books?visibility=private")).json.items.map((b: Json) => b.id)).toEqual([
      priv,
    ]);
    const rev = (await api(alice, "GET", `/api/v1/books/${pub}`)).json.revision;
    await api(alice, "PATCH", `/api/v1/books/${pub}/metadata`, { revision: rev, metadata: { language: "fr-FR" } });
    expect((await api(alice, "GET", "/api/v1/books?language=fr")).json.items.map((b: Json) => b.id)).toEqual([pub]);
    // LIKE wildcards in the filter are literal.
    expect((await api(alice, "GET", "/api/v1/books?language=__")).json.items).toEqual([]);
    const contributor = (await api(alice, "GET", `/api/v1/books/${pub}`)).json.contributors[0].id;
    expect(
      (await api(alice, "GET", `/api/v1/books?contributorId=${contributor}`)).json.items.map((b: Json) => b.id),
    ).toEqual([pub]);
    expect((await api(alice, "GET", "/api/v1/books?tier=full")).json.items).toEqual([]);
    expect((await api(alice, "GET", "/api/v1/books?sort=nope")).status).toBe(400);
    const contributors = await api(bob, "GET", "/api/v1/contributors");
    expect(contributors.json.items.some((c: Json) => c.name === "Cara Moorland")).toBe(true);

    // Title order, paged two at a time, visits every book once.
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 50; i++) {
      const page = await api(alice, "GET", `/api/v1/books?sort=title&limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.json.items.map((b: Json) => b.sortTitle.toLowerCase()));
      if (!page.json.nextCursor) break;
      cursor = page.json.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    const folded = seen.map((s) => s.normalize("NFKD").replace(/\p{M}/gu, ""));
    expect(folded).toEqual([...folded].sort());
  });
});

describe("delete a book and download its source (LIB-39, LIB-40, SRV-42)", { tags: ["integration"] }, () => {
  it("lets the owner or an admin download the original file", async () => {
    const bytes = epub({ title: "Download Me" });
    const id = (await importBook(alice, bytes, "dl.epub")).result!.bookId;
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/source`, { headers: alice.headers });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/epub+zip");
    expect(res.headers.get("content-disposition")).toContain("Download Me.epub");
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    expect(
      (await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/source`, { headers: bob.headers })).status,
    ).toBe(403);
    expect(
      (await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/source`, { headers: admin.headers })).status,
    ).toBe(200);
  });

  it("takes a backup, removes the book and its files, and keeps it from every list", async () => {
    const id = (await importBook(alice, epub({ title: "Delete Me" }), "del.epub")).result!.bookId;
    const preview = await api(alice, "GET", `/api/v1/books/${id}/deletion`);
    expect(preview.json).toEqual({ usersWithData: 0, private: false, allowed: true });
    expect((await api(bob, "DELETE", `/api/v1/books/${id}`)).status).toBe(403);
    const before = new Set((await app.instance.backups.list()).map((b) => b.id));
    const del = await api(alice, "DELETE", `/api/v1/books/${id}`);
    expect(del.status).toBe(200);
    expect(del.json).toEqual({ usersWithData: 0 });
    const list = await app.instance.backups.list();
    const made = list.filter((b) => !before.has(b.id));
    expect(made.length).toBe(1);
    // The files stay while a retained backup names them, so that backup can still be restored (SRV-O1 b).
    const pre = made[0]!;
    const named = pre.dataFiles.filter((f) => f.path.startsWith(`books/${id}/`));
    expect(named.length).toBeGreaterThan(0);
    for (const f of named) expect(existsSync(path.join(t.config.paths.data, f.path))).toBe(true);
    const later = new Date(Date.now() + 2 * 3600_000); // file times are real, not the test clock
    const kept = await collectBookFiles({
      db: app.instance.db,
      dataDir: t.config.paths.data,
      backupsDir: t.config.paths.backups,
      now: later,
    });
    expect(kept.removed.filter((r) => r.startsWith(`books/${id}/`))).toEqual([]);
    // Once no backup names them, the garbage pass removes them, and nothing a live book needs.
    const gone = await collectBookFiles({
      db: app.instance.db,
      dataDir: t.config.paths.data,
      backupsDir: path.join(t.dir, "no-backups"),
      now: later,
    });
    expect(gone.removed.length).toBeGreaterThan(0);
    expect(gone.removed.every((r) => !libraryDataFiles(app.instance.db).includes(r))).toBe(true);
    expect(existsSync(path.join(t.config.paths.data, "books", id))).toBe(false);
    expect((await api(alice, "GET", `/api/v1/books/${id}`)).status).toBe(404);
    expect((await api(alice, "GET", "/api/v1/books?q=delete%20me")).json.items).toEqual([]);
    expect(app.instance.db.prepare(`SELECT status FROM books WHERE id = ?`).get(id)).toEqual({ status: "deleted" });
  });

  it("lists in a backup's manifest exactly the files its own snapshot names, even if covers change meanwhile", async () => {
    const withCover = epub({
      title: "Cover Race",
      manifest: `<item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/>`,
      extra: [{ name: "OEBPS/cover.png", data: png(300, 450) }],
    });
    const id = (await importBook(alice, withCover, "race.epub")).result!.bookId;
    const live = app.instance.db;
    const cover = live.prepare(`SELECT rowid, file FROM book_covers WHERE book_id = ? LIMIT 1`).get(id) as {
      rowid: number;
      file: string;
    };
    expect(cover).toBeDefined();
    // Replace the cover in the live database between the snapshot and the file listing (review finding 4).
    const svc = app.instance.backups as unknown as { deps: { dataFiles: (db: unknown) => string[] } };
    const original = svc.deps.dataFiles;
    let sawLive = false;
    svc.deps.dataFiles = (db) => {
      sawLive ||= db === live;
      live.prepare(`UPDATE book_covers SET file = ? WHERE rowid = ?`).run(`books/${id}/replaced.png`, cover.rowid);
      return original(db);
    };
    let backupId: string;
    try {
      backupId = await app.instance.backups.backupNow("manual", "cover race");
    } finally {
      svc.deps.dataFiles = original;
      live.prepare(`UPDATE book_covers SET file = ? WHERE rowid = ?`).run(cover.file, cover.rowid);
    }
    expect(sawLive).toBe(false);
    const m = (await app.instance.backups.list()).find((b) => b.id === backupId)!;
    const files = m.dataFiles.map((f) => f.path);
    expect(files).toContain(cover.file);
    expect(files).not.toContain(`books/${id}/replaced.png`);
    // And the file the snapshot names is pinned by that manifest against garbage collection.
    const later = new Date(Date.now() + 2 * 3600_000);
    const gc = await app.instance.backups.exclusive(() =>
      collectBookFiles({ db: live, dataDir: t.config.paths.data, backupsDir: t.config.paths.backups, now: later }),
    );
    expect(gc.removed).not.toContain(cover.file);
    expect(existsSync(path.join(t.config.paths.data, cover.file))).toBe(true);
  });

  it("keeps the books of the state a restore replaced, so its safety backup can be restored (SRV-51, SRV-O1 b)", async () => {
    const own = testEnv(unlimited);
    try {
      const start = async (): Promise<{ app: App; client: Client }> => {
        const a = await startTestApp(own);
        const u = a.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string };
        return { app: a, client: { app: a, headers: cookieFor(a, u.id) } };
      };
      const common = { config: own.config, clock: own.clock, ids: own.ids, log: own.logs.log };
      const first = await start();
      const empty = await first.app.instance.backups.backupNow("manual", "before any book");
      const id = (await importBook(first.client, epub({ title: "Added Since" }), "since.epub")).result!.bookId;
      const files = libraryDataFiles(first.app.instance.db);
      await first.app.stop("test");

      const { safetyBackupId } = await restore({ ...common, backup: empty });
      const second = await start();
      expect(second.app.instance.db.prepare(`SELECT COUNT(*) AS n FROM books`).get()).toEqual({ n: 0 });
      const later = new Date(Date.now() + 2 * 3600_000);
      const dirs = { dataDir: own.config.paths.data, backupsDir: own.config.paths.backups };
      expect((await collectBookFiles({ db: second.app.instance.db, ...dirs, now: later })).removed).toEqual([]);
      await second.app.stop("test");

      await restore({ ...common, backup: safetyBackupId! });
      const third = await start();
      expect((await api(third.client, "GET", `/api/v1/books/${id}`)).status).toBe(200);
      for (const f of files) expect(existsSync(path.join(own.config.paths.data, f)), f).toBe(true);
      await third.app.stop("test");

      // A book file that is already lost is a reason to restore, so it does not stop one.
      rmSync(path.join(own.config.paths.data, files[0]!));
      await expect(restore({ ...common, backup: empty })).resolves.toMatchObject({ restored: { id: empty } });
    } finally {
      own.cleanup();
    }
  });

  it("never runs garbage collection between a backup's snapshot and its manifest", async () => {
    const order: string[] = [];
    const backup = app.instance.backups.backupNow("manual", "ordering").then(() => order.push("backup"));
    const gc = app.instance.backups.exclusive(async () => {
      order.push("gc");
    });
    await Promise.all([backup, gc]);
    expect(order).toEqual(["backup", "gc"]);
  });

  it("lets an admin delete a private book for storage, and tells its owner", async () => {
    const id = (await importBook(alice, epub({ title: "Private Big" }), "pb.epub", { visibility: "private" })).result!
      .bookId;
    const storage = await api(admin, "GET", "/api/v1/admin/storage");
    expect(storage.status).toBe(200);
    const row = storage.json.books.find((b: Json) => b.bookId === id);
    expect(row).toMatchObject({ title: null, private: true, owner: { id: aliceId } });
    expect(row.sourceBytes).toBeGreaterThan(0);
    expect(row.textBytes).toBeGreaterThan(0);
    expect(storage.json.users.find((u: Json) => u.id === aliceId).privateBooks).toBeGreaterThan(0);
    expect(storage.json.freeBytes).toBeGreaterThan(0);
    expect(JSON.stringify(storage.json)).not.toContain("Private Big");

    expect((await api(admin, "GET", `/api/v1/books/${id}`)).status).toBe(404);
    expect((await api(alice, "DELETE", `/api/v1/admin/private-books/${id}`)).status).toBe(403);
    const del = await api(admin, "DELETE", `/api/v1/admin/private-books/${id}`);
    expect(del.status, t.logs.lines.filter((l) => l.includes("error")).join("\n")).toBe(200);
    // Every user also has the activity-log notice from their first sign-in (SRV-39a, M08).
    const notices = await api(alice, "GET", "/api/v1/me/notices");
    const deleted = notices.json.items.find((n: Json) => n.kind !== "activity-log");
    expect(deleted).toMatchObject({ kind: "book.deleted-by-admin" });
    expect(deleted.message).toContain("Private Big");
    expect((await api(alice, "DELETE", `/api/v1/me/notices/${deleted.id}`)).status).toBe(204);
    const left = (await api(alice, "GET", "/api/v1/me/notices")).json.items as Json[];
    expect(left.map((n) => n.kind)).toEqual(["activity-log"]);
    expect((await api(admin, "DELETE", `/api/v1/admin/private-books/${id}`)).status).toBe(404);
  });
});

describe("library settings (SRV-41)", { tags: ["integration"] }, () => {
  it("restricts library uploads to admins and enforces the private quota", async () => {
    const r = await api(admin, "PUT", "/api/v1/admin/library-settings", {
      membersMayAdd: false,
      privateQuotaBytes: 5000,
    });
    expect(r.json).toMatchObject({ membersMayAdd: false, privateQuotaBytes: 5000 });
    try {
      const refused = await upload(bob, epub({ title: "Not Allowed" }), "na.epub");
      expect(refused.status).toBe(403);
      expect(refused.json.code).toBe("import.library-admins-only");
      const quota = await upload(bob, Buffer.concat([epub({ title: "Too Big" }), Buffer.alloc(6000)]), "big.epub", {
        visibility: "private",
      });
      expect(quota.status).toBe(413);
      expect(quota.json.code).toBe("import.quota-exceeded");
      expect((await upload(admin, epub({ title: "Admin May" }), "am.epub")).status).toBe(202);

      // The settings are checked again at confirm: an import that waited in preflight is held to them.
      await api(admin, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: true, privateQuotaBytes: 0 });
      const waitingLibrary = await upload(bob, epub({ title: "Waited" }), "w.epub");
      const waitingPrivate = await upload(
        bob,
        Buffer.concat([epub({ title: "Waited Too" }), Buffer.alloc(6000)]),
        "w2.epub",
        {
          visibility: "private",
        },
      );
      expect([waitingLibrary.status, waitingPrivate.status]).toEqual([202, 202]);
      await api(admin, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: false, privateQuotaBytes: 5000 });
      const late = await api(bob, "POST", `/api/v1/imports/${waitingLibrary.json.id}/confirm`, {
        revision: waitingLibrary.json.report.revision,
      });
      expect([late.status, late.json.code]).toEqual([403, "import.library-admins-only"]);
      const full = await api(bob, "POST", `/api/v1/imports/${waitingPrivate.json.id}/confirm`, {
        revision: waitingPrivate.json.report.revision,
      });
      expect([full.status, full.json.code]).toEqual([413, "import.quota-exceeded"]);
      expect((await api(bob, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: true })).status).toBe(403);
      expect((await api(admin, "PUT", "/api/v1/admin/library-settings", { nope: 1 })).status).toBe(400);
      const audit = app.instance.db.prepare(`SELECT action FROM audit_events WHERE action = 'settings.library'`).all();
      expect(audit.length).toBeGreaterThan(0);
    } finally {
      await api(admin, "PUT", "/api/v1/admin/library-settings", { membersMayAdd: true, privateQuotaBytes: 0 });
    }
  });
});

describe("bundled sample book (WEB-9, SRV-16)", { tags: ["integration"] }, () => {
  it("imports the sample into the library with its public-domain label, once", async () => {
    const list = await api(admin, "GET", "/api/v1/admin/sample-books");
    expect(list.json.items.map((s: Json) => s.id)).toEqual(["stevenson-jekyll-hyde"]);
    const r = await api(admin, "POST", "/api/v1/admin/sample-books", { id: "stevenson-jekyll-hyde" });
    expect(r.status).toBe(201);
    const book = (await api(alice, "GET", `/api/v1/books/${r.json.bookId}`)).json;
    expect(book.rights).toMatchObject({
      label: "public-domain",
      sourceId: "robert-louis-stevenson_the-strange-case-of-dr-jekyll-and-mr-hyde",
    });
    expect(book.contributors.map((c: Json) => c.name)).toEqual(["Robert Louis Stevenson"]);
    expect(book.provenance.title).toEqual({ kind: "importer" });
    // Its author is known from the source (D22 as amended), until somebody edits the byline.
    const policy = new ContentPolicy({ db: app.instance.db, clock: t.clock, settings: app.instance.settings });
    const known = (): boolean => policy.authorKnown(r.json.bookId);
    expect(known()).toBe(true);
    const metadata = { contributors: [{ name: "Somebody Else", role: "author" }] };
    const edited = await api(admin, "PATCH", `/api/v1/books/${r.json.bookId}/metadata`, {
      revision: book.revision,
      metadata,
    });
    expect(edited.status, JSON.stringify(edited.json)).toBe(200);
    expect(known()).toBe(false);
    const again = await api(admin, "POST", "/api/v1/admin/sample-books", { id: "stevenson-jekyll-hyde" });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe("import.duplicate");
    expect((await api(admin, "POST", "/api/v1/admin/sample-books", { id: "nope" })).status).toBe(404);
    // The sample's manifest entry and files ship together (Dockerfile copies the same directory).
    expect(readFileSync(path.resolve(import.meta.dirname, "../../../Dockerfile"), "utf8")).toContain(
      "fixtures/books/stevenson-jekyll-hyde",
    );
  });
});

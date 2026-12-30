// SPDX-License-Identifier: AGPL-3.0-only
// Hostile images and imports that are cut short (LIB-6, LIB-11, SRV-75): none may use more memory, time or
// disk than the server allows, and none may keep the server from starting again.
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { rehearse } from "./convert-worker.ts";
import { makeCover } from "./covers.ts";
import { makeCoverInWorker } from "./cover-worker.ts";
import { sanitiseImage, sanitiseSvg } from "./images.ts";
import { DISK_RESERVE_BYTES } from "./imports.ts";
import { convertTxt } from "./txt.ts";

const maxPixels = 40_000_000;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function header(width: number, height: number): Buffer {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(width, 0);
  b.writeUInt32BE(height, 4);
  b[8] = 8;
  b[9] = 6;
  return chunk("IHDR", b);
}

const magic = Buffer.from("89504e470d0a1a0a", "hex");

/** A picture of its own for each `i`, well under one block of a disk. */
function tinyPng(i: number): Buffer {
  const png = new PNG({ width: 2, height: 2 });
  png.data.fill(i + 1);
  return PNG.sync.write(png);
}
const end = chunk("IEND", Buffer.alloc(0));

describe("hostile images (LIB-11)", { tags: ["unit", "deterministic"] }, () => {
  const refusedBoth = (bytes: Buffer): void => {
    expect(sanitiseImage(bytes, { maxPixels }).ok).toBe(false);
    expect(makeCover(bytes, maxPixels).ok).toBe(false);
  };

  it("refuses a PNG whose second header or pixel data is far larger than its first header says", () => {
    const row = deflateSync(Buffer.alloc(5));
    refusedBoth(Buffer.concat([magic, header(1, 1), header(30_000, 30_000), chunk("IDAT", row), end]));
    const started = performance.now();
    const bomb = deflateSync(Buffer.alloc(200_000_000));
    refusedBoth(Buffer.concat([magic, header(1, 1), chunk("IDAT", bomb), end]));
    expect(performance.now() - started).toBeLessThan(5000);
    expect(sanitiseImage(Buffer.concat([magic, header(1, 1), chunk("IDAT", row), end]), { maxPixels }).ok).toBe(true);
  });

  it("refuses a GIF frame outside its canvas and a JPEG with thousands of scans", () => {
    const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    expect(sanitiseImage(gif, { maxPixels }).ok).toBe(true);
    const outside = Buffer.from(gif);
    const frame = outside.indexOf(0x2c);
    outside.writeUInt16LE(60_000, frame + 5);
    outside.writeUInt16LE(60_000, frame + 7);
    refusedBoth(outside);
    const jpg = jpeg.encode({ data: Buffer.alloc(16 * 16 * 4, 200), width: 16, height: 16 }, 80).data;
    expect(sanitiseImage(jpg, { maxPixels }).ok).toBe(true);
    const scan = jpg.subarray(jpg.indexOf("ffda", 0, "hex"), jpg.length - 2);
    refusedBoth(Buffer.concat([jpg.subarray(0, jpg.length - 2), ...Array<Buffer>(100).fill(scan)]));
  });

  it("refuses an SVG whose parts multiply, or that hides a reference with an escape", () => {
    const svg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
    let levels = `<g id="l0"><rect width="1" height="1"/></g>`;
    for (let i = 1; i < 12; i++) levels += `<g id="l${i}">${`<use href="#l${i - 1}"/>`.repeat(10)}</g>`;
    expect(sanitiseSvg(svg(levels)).ok).toBe(false);
    expect(sanitiseSvg(svg(`<g id="a"><use href="#a"/></g>`)).ok).toBe(false);
    expect(sanitiseSvg(svg(`<rect fill="u\\72l(https://example.org/x)"/>`)).ok).toBe(false);
    expect(sanitiseSvg(svg(`<defs><rect id="r" width="1"/></defs><use href="#r"/><use href="#r"/>`)).ok).toBe(true);
  });

  it("decodes covers in a worker, and gives up on one that takes too long", async () => {
    const png = PNG.sync.write(new PNG({ width: 40, height: 60 }));
    const r = await makeCoverInWorker(png, maxPixels);
    expect(r.ok && Buffer.isBuffer(r.images[0]!.data) && r.id).toBe((makeCover(png, maxPixels) as { id: string }).id);
    expect(await makeCoverInWorker(png, maxPixels, 1)).toMatchObject({ ok: false });
  });

  it("refuses a book the server could not prepare in time", () => {
    const book = convertTxt(Buffer.from("Chapter 1\n\nA line of text.\n"), "a.txt");
    expect(() => rehearse(book)).not.toThrow();
    expect(() => rehearse(book, 0)).toThrow(/too complex/);
  });
});

describe("imports that are cut short", { tags: ["integration"] }, () => {
  let t: TestEnv;
  let app: App;
  let admin: Client;
  let ann: Client;
  let annId: string;
  let free = Number.MAX_SAFE_INTEGER;
  let disk: (() => Promise<number>) | null = null;

  beforeAll(async () => {
    t = testEnv();
    app = await startTestApp(t, { freeBytes: () => disk?.() ?? Promise.resolve(free) });
    const db = app.instance.db;
    const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
    annId = await seedUser(db, t, "ann");
    admin = { app, headers: cookieFor(app, adminId) };
    ann = { app, headers: cookieFor(app, annId) };
  });
  afterAll(async () => {
    await app.stop("test");
    t.cleanup();
  });

  const book = (id: string, text = "Plain text."): Buffer =>
    buildEpub({ identifier: `urn:lore-test:${id}`, chapters: [{ id: "c1", title: "One", body: `<p>${text}</p>` }] });

  it("takes no upload when the disk is nearly full, and says so", async () => {
    free = 1000;
    const r = await upload(ann, book("full"), "full.epub");
    free = Number.MAX_SAFE_INTEGER;
    expect([r.status, r.json.code]).toEqual([507, "import.disk-full"]);
    expect((await upload(ann, book("full"), "full.epub")).status).toBe(202);
  });

  it("never takes the free space below the reserve, however many uploads arrive together", async () => {
    // A disk with room for one of these uploads and part of the other.
    const mb = 1024 * 1024;
    const size = 20 * mb;
    const used = (): number =>
      readdirSync(app.imports.stagingRoot, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .reduce((n, f) => n + statSync(path.join(f.parentPath, f.name)).size, 0);
    const start = used();
    let lowest = Number.POSITIVE_INFINITY;
    const look = (): number => {
      const left = DISK_RESERVE_BYTES + 1.5 * size - (used() - start);
      lowest = Math.min(lowest, left);
      return left;
    };
    disk = () => Promise.resolve(look());
    async function* body(): AsyncGenerator<Buffer> {
      for (let sent = 0; sent < size; sent += mb) {
        yield Buffer.alloc(mb, 1);
        await new Promise((r) => setTimeout(r, 1));
        look();
      }
    }
    const both = await Promise.allSettled([app.imports.receive(body()), app.imports.receive(body())]);
    look();
    expect(lowest).toBeGreaterThanOrEqual(DISK_RESERVE_BYTES);
    const refused = both.filter((r) => r.status === "rejected");
    expect(refused.length).toBeGreaterThanOrEqual(1);
    for (const r of refused) expect(r.reason).toMatchObject({ code: "import.disk-full" });
    for (const r of both) if (r.status === "fulfilled") await app.imports.discard(r.value);
    // The refused upload's room is given back, so one alone fits.
    const alone = await app.imports.receive(body());
    expect(alone.size).toBe(size);
    expect(lowest).toBeGreaterThanOrEqual(DISK_RESERVE_BYTES);
    await app.imports.discard(alone);
    disk = null;
  });

  it("asks for room before a conversion or a confirmed book is written", async () => {
    const small = book("room", "word ".repeat(2000));
    // Room for the upload, which is compressed, and not for the text it unpacks to.
    let asked = 0;
    disk = () => Promise.resolve(DISK_RESERVE_BYTES + (asked++ === 0 ? small.length + 32_768 : 1000));
    const up = await upload(ann, small, "room.epub");
    expect(asked).toBeGreaterThan(1);
    expect([up.json.status, up.json.error?.code]).toEqual(["failed", "disk-full"]);
    disk = null;
    const again = await upload(ann, small, "room.epub");
    const at = `/api/v1/imports/${again.json.id}`;
    const confirm = () => api(ann, "POST", `${at}/confirm`, { revision: again.json.report.revision });
    free = DISK_RESERVE_BYTES + 1000;
    const r = await confirm();
    free = Number.MAX_SAFE_INTEGER;
    expect([r.status, r.json.code]).toEqual([507, "import.disk-full"]);
    // Nothing was lost: it confirms once there is room.
    expect((await confirm()).status).toBe(200);
  });

  it("counts the whole blocks that many small files take, not only their length", async () => {
    const images = Array.from({ length: 40 }, (_, i) => `i${i}.png`);
    const epub = buildEpub({
      identifier: "urn:lore-test:blocks",
      chapters: [
        {
          id: "c1",
          title: "One",
          body: `<p>Text.</p>${images.map((n) => `<p><img src="${n}" alt="A"/></p>`).join("")}`,
        },
      ],
      extra: images.map((n, i) => ({ name: `OEBPS/${n}`, data: tinyPng(i) })),
      manifestExtra: images.map((n, i) => `<item id="i${i}" href="${n}" media-type="image/png"/>`).join(""),
    });
    // What the files and directories take on a disk with 4 KB blocks, and what they hold.
    const data = app.instance.config.paths.data;
    const taken = (): { disk: number; length: number } => {
      const all = [path.join(data, "imports"), path.join(data, "books")]
        .filter(existsSync)
        .flatMap((dir) =>
          readdirSync(dir, { recursive: true, withFileTypes: true }).map((f) =>
            f.isFile() ? statSync(path.join(f.parentPath, f.name)).size : -1,
          ),
        );
      return {
        disk: all.reduce((n, size) => n + (size < 0 ? 4096 : Math.ceil(size / 4096) * 4096), 0),
        length: all.reduce((n, size) => n + Math.max(0, size), 0),
      };
    };
    let start = taken();
    let room = 0;
    let lowest = Number.POSITIVE_INFINITY;
    const look = (): number => {
      const left = DISK_RESERVE_BYTES + room - (taken().disk - start.disk);
      lowest = Math.min(lowest, left);
      return left;
    };
    disk = () => Promise.resolve(look());
    try {
      // Room for what the book holds several times over, and not for the blocks its images take.
      room = 128 * 1024;
      const refused = await upload(ann, epub, "blocks.epub");
      look();
      expect([refused.json.status, refused.json.error?.code]).toEqual(["failed", "disk-full"]);

      disk = null;
      const up = await upload(ann, epub, "blocks.epub");
      expect(up.json.status).toBe("awaiting-confirmation");
      const confirm = () =>
        api(ann, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
      disk = () => Promise.resolve(look());
      start = taken();
      expect([(await confirm()).status, taken()]).toEqual([507, start]);
      room = 1024 * 1024;
      expect((await confirm()).status).toBe(200);
      look();
      expect(taken().length - start.length).toBeLessThan(128 * 1024);
      expect(lowest).toBeGreaterThanOrEqual(DISK_RESERVE_BYTES);
    } finally {
      disk = null;
    }
  });

  it("gives up on a conversion that took the server down twice", async () => {
    const up = await upload(ann, book("crash"), "crash.epub");
    const dir = path.join(app.imports.stagingRoot, up.json.id);
    const crashed = (times: number): void => {
      app.instance.db.prepare(`UPDATE imports SET status = 'converting' WHERE id = ?`).run(up.json.id);
      writeFileSync(path.join(dir, "attempts"), String(times));
      app.imports.resume();
    };
    crashed(1);
    await app.imports.idle();
    expect((await api(ann, "GET", `/api/v1/imports/${up.json.id}`)).json.status).toBe("awaiting-confirmation");
    expect(existsSync(path.join(dir, "attempts"))).toBe(false);
    crashed(2);
    await app.imports.idle();
    const r = (await api(ann, "GET", `/api/v1/imports/${up.json.id}`)).json;
    expect([r.status, r.error.code]).toEqual(["failed", "conversion-interrupted"]);
  });

  it("removes staged files that no import names, once they are a day old", async () => {
    const make = (name: string, ageMs: number): string => {
      const dir = path.join(app.imports.stagingRoot, name);
      mkdirSync(dir, { recursive: true });
      const at = new Date(t.clock.now().getTime() - ageMs);
      utimesSync(dir, at, at);
      return dir;
    };
    const old = make("00000000-0000-7000-8000-000000000001", 2 * 86_400_000);
    const fresh = make("00000000-0000-7000-8000-000000000002", 60_000);
    await app.imports.expire();
    expect([existsSync(old), existsSync(fresh)]).toEqual([false, true]);
  });

  it("checks who may replace a book's text again when the import is edited and confirmed", async () => {
    const mine = await importBook(admin, book("shared"), "shared.epub");
    const bookId = mine.result!.bookId;
    app.instance.db.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`).run(annId);
    const up = await upload(ann, book("shared", "Other text."), "shared-2.epub", { targetBookId: bookId });
    expect(up.json.status).toBe("awaiting-confirmation");
    app.instance.db.prepare(`UPDATE users SET role = 'member' WHERE id = ?`).run(annId);
    const at = `/api/v1/imports/${up.json.id}`;
    const revision = up.json.report.revision as number;
    expect((await api(ann, "POST", `${at}/preflight`, { revision, edits: { title: "X" } })).status).toBe(403);
    expect((await api(ann, "POST", `${at}/confirm`, { revision })).status).toBe(403);
    app.instance.db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(bookId);
    expect((await api(ann, "GET", at)).json.report).toBeNull();
  });

  it("counts a private book's unpacked size against the quota", async () => {
    const text = "word ".repeat(200_000);
    const bytes = book("packed", text);
    expect(bytes.length).toBeLessThan(20_000);
    const quota = app.instance.db.prepare(
      `INSERT INTO instance_settings (key, value, revision, updated_by, updated_at) VALUES ('library.privateQuotaBytes', ?, 1, NULL, '')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    );
    quota.run("500000");
    const up = await upload(ann, bytes, "packed.epub", { visibility: "private" });
    expect(up.status).toBe(202);
    const r = await api(ann, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
    expect([r.status, r.json.code]).toEqual([413, "import.quota-exceeded"]);
  });

  it("refuses covers past a short line, and takes them again once it has cleared", async () => {
    const id = (await importBook(admin, book("covered"), "covered.epub")).result!.bookId;
    const png = PNG.sync.write(new PNG({ width: 40, height: 60 }));
    const put = () =>
      fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${id}/cover`, {
        method: "PUT",
        headers: { ...admin.headers, "content-type": "image/png" },
        body: new Uint8Array(png),
      });
    const line = Array.from({ length: 8 }, () => makeCoverInWorker(png, maxPixels));
    const refused = await put();
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).not.toBeNull();
    expect(((await refused.json()) as { code: string }).code).toBe("server.busy");
    await Promise.all(line);
    expect((await put()).status).toBe(200);
  });

  it("goes by the role an admin has when a slow request's body arrives, not when it started (SRV-24)", async () => {
    const id = (await importBook(admin, book("slow"), "slow.epub")).result!.bookId;
    const bobId = await seedUser(app.instance.db, t, "bob", "admin");
    const body = JSON.stringify({ visibility: "private" });
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        `http://127.0.0.1:${app.port()}/api/v1/books/${id}/visibility`,
        {
          method: "PUT",
          headers: { ...cookieFor(app, bobId), "content-type": "application/json", "content-length": body.length },
        },
        (res) => resolve(res.resume().statusCode!),
      );
      req.on("error", reject);
      req.write(body[0]);
      setTimeout(() => {
        app.accounts.setRole(bobId, "member");
        req.end(body.slice(1));
      }, 100);
    });
    expect(status).toBe(403);
    expect((await api(admin, "GET", `/api/v1/books/${id}`)).json.private).toBe(false);
  });

  it("holds each account to a number of open imports", async () => {
    const insert = app.instance.db.prepare(
      `INSERT INTO imports (id, requested_by, kind, file_name, format, source_hash, size, status, choices, options, created_at, updated_at, expires_at)
       SELECT 'fill-' || ?, requested_by, kind, file_name, format, source_hash, size, 'awaiting-confirmation', choices, options, created_at, updated_at, expires_at
       FROM imports WHERE requested_by = ? LIMIT 1`,
    );
    for (let i = 0; i < 200; i++) insert.run(String(i), annId);
    const r = await upload(ann, book("one-more"), "more.epub");
    expect([r.status, r.json.code]).toEqual([409, "import.too-many-open"]);
    expect((await upload(admin, book("one-more"), "more.epub")).status).toBe(202);
  });
});

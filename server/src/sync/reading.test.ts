// SPDX-License-Identifier: AGPL-3.0-only
// M08 reading state checks (sync-and-offline §10.4, SRV-39a): the frontier rules (opening, jumps,
// apparatus and reading past the frontier never move it; in-order reading does), mark as read, "Move my
// progress back to here", "Start again" keeping the old pass, position conflicts between devices, racing
// devices never lowering the frontier, re-import remapping, reading sessions and the activity log.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Envelope, Locator, ReadingStateBody } from "@lore/api";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, testSeed, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { bookUsersWithData } from "../access/books.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_SYNC__FRONTIER_TOLERANCE_CHARS: "100",
};

let t: TestEnv;
let app: App;
let adminId = "";
let aliceId = "";
let bobId = "";
let bookId = "";
let version = "";
/** Body blocks of the book in reading order, and the front matter's first block. */
let body: { id: string; len: number; sectionId: string }[] = [];
let front: { id: string; len: number } | undefined;
let rid = 0;

const sentence = "The lamplighter walked the long street at dusk, counting doors and humming as he went. ";
function epub(chapter1 = "First"): Buffer {
  return buildEpub({
    title: "Reading State Book",
    identifier: "urn:uuid:00000000-0000-4000-8000-0000000000f8",
    chapters: [
      { id: "c0", title: "Preface", body: `<p>${sentence.repeat(2)}</p>` },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `c${i + 1}`,
        title: `Chapter ${i + 1}`,
        body: Array.from(
          { length: 4 },
          (_, p) => `<p>${i === 0 ? chapter1 : "Then"} paragraph ${p + 1}. ${sentence.repeat(3)}</p>`,
        ).join(""),
      })),
    ],
    guide: [
      ["preface", "c0"],
      ["text", "c1"],
    ],
  });
}

function loadBlocks(): void {
  const m = app.text.getManifest(bookId);
  version = m.contentVersion;
  body = [];
  front = undefined;
  for (const s of m.sections) {
    const blocks = app.text.getSection(bookId, s.id).blocks;
    if (s.role === "front") front ??= { id: blocks[0]!.id, len: blocks[0]!.text.length };
    if (s.counts) for (const b of blocks) body.push({ id: b.id, len: b.text.length, sectionId: s.id });
  }
}

const fresh = { passId: null, generation: 0 };
const at = (i: number, offset = 0): Locator => ({ blockId: body[i]!.id, offset });
const end = (i: number): Locator => ({ blockId: body[i]!.id, offset: body[i]!.len });
const nextId = (): string => `rep-${String(++rid).padStart(8, "0")}`;
const as = (userId: string): Client => ({ app, headers: cookieFor(app, userId) });

async function state(userId: string, book = bookId): Promise<Envelope & { body: ReadingStateBody }> {
  const r = await api(as(userId), "GET", `/api/v1/books/${book}/reading?expectedOwner=${userId}`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
}

async function report(
  userId: string,
  reports: Json[],
  position?: Json,
  client?: Client,
): Promise<{ status: number; json: Json }> {
  return api(client ?? as(userId), "POST", `/api/v1/books/${bookId}/reading/reports`, {
    expectedOwner: userId,
    basis: await readingBasis(client ?? as(userId), userId, bookId),
    contentVersion: version,
    reports,
    ...(position ? { position } : {}),
  });
}

const span = (from: Locator, to: Locator, via = "reading"): Json => ({
  reportId: nextId(),
  kind: "span",
  from,
  to,
  via,
});
const jump = (from: Locator, to: Locator): Json => ({ reportId: nextId(), kind: "jump", from, to, via: "reading" });

beforeAll(async () => {
  t = testEnv(env);
  app = await startTestApp(t);
  const db = app.instance.db;
  adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  aliceId = await seedUser(db, t, "alice");
  bobId = await seedUser(db, t, "bob");
  const rec = await importBook({ app, headers: cookieFor(app, adminId) }, epub(), "reading.epub");
  bookId = rec.result!.bookId;
  loadBlocks();
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

describe("reading state and the frontier (SYNC-21 to SYNC-29, B6)", { tags: ["integration", "deterministic"] }, () => {
  it("has a defined not-started state, and opening writes nothing (B12, SYNC-22)", async () => {
    const s = await state(aliceId);
    expect(s.revision).toBe(0);
    expect(s.body).toMatchObject({ passId: null, frontier: null, position: null, reachedUnits: [] });
    const feed = await api(as(aliceId), "GET", `/api/v1/sync/changes?expectedOwner=${aliceId}`);
    expect(feed.json.changes).toEqual([]);
  });

  it("advances on in-order reading from the start, and records a session", async () => {
    const r = await report(aliceId, [span(at(0), end(1))], { baseRevision: 0, locator: at(2) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.results[0]).toMatchObject({ status: "applied", advanced: true });
    expect(r.json.position).toBe("applied");
    const s = await state(aliceId);
    expect(s.body.frontier).toEqual(end(1));
    expect(s.body.position).toEqual(at(2));
    expect(s.body.passId).toBeTruthy();
    expect(s.body.frontierPercent).toBeGreaterThan(0);
    const sessions = app.instance.db
      .prepare(`SELECT medium, from_seq, to_seq FROM reading_sessions WHERE user_id = ?`)
      .all(aliceId) as Json[];
    expect(sessions.length).toBe(1);
  });

  it("does not move on jumps, far reading past it, or apparatus (B6, SYNC-23, SYNC-24)", async () => {
    const before = (await state(aliceId)).body.frontier;
    const r = await report(aliceId, [
      jump(at(2), at(10)),
      span(at(10), end(11)),
      ...(front ? [span({ blockId: front.id, offset: 0 }, { blockId: front.id, offset: front.len })] : []),
    ]);
    expect(r.json.results.map((x: Json) => x.advanced)).toEqual(front ? [false, false, false] : [false, false]);
    expect((await state(aliceId)).body.frontier).toEqual(before);
    expect(front, "the test book has front matter").toBeDefined();
  });

  it("advances when a span starts within the tolerance past the frontier (SO2)", async () => {
    // The frontier is at the end of block 1; block 2 starts right after it.
    const r = await report(aliceId, [span(at(2, 10), end(2))]);
    expect(r.json.results[0].advanced).toBe(true);
    expect((await state(aliceId)).body.frontier).toEqual(end(2));
  });

  it("treats a resent report as a duplicate (SYNC-21)", async () => {
    const s = span(at(3), end(3));
    expect((await report(aliceId, [s])).json.results[0].status).toBe("applied");
    expect((await report(aliceId, [s])).json.results[0].status).toBe("duplicate");
  });

  it("marks as read up to a point, never backwards (SYNC-24)", async () => {
    const r = await api(as(aliceId), "POST", `/api/v1/books/${bookId}/reading/mark-read`, {
      expectedOwner: aliceId,
      basis: await readingBasis(as(aliceId), aliceId, bookId),
      contentVersion: version,
      locator: at(12),
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.body.frontier).toEqual(at(12));
    const again = await api(as(aliceId), "POST", `/api/v1/books/${bookId}/reading/mark-read`, {
      expectedOwner: aliceId,
      basis: await readingBasis(as(aliceId), aliceId, bookId),
      contentVersion: version,
      locator: at(4),
    });
    expect(again.json.body.frontier).toEqual(at(12));
  });

  it("moves progress back only when confirmed, on the current revision, and only backwards (SYNC-25)", async () => {
    const s = await state(aliceId);
    const url = `/api/v1/books/${bookId}/reading/move-back`;
    const base = { expectedOwner: aliceId, contentVersion: version, locator: at(5) };
    expect((await api(as(aliceId), "POST", url, { ...base, baseRevision: s.revision })).json.code).toBe(
      "reading.confirmation-required",
    );
    const stale = await api(as(aliceId), "POST", url, { ...base, baseRevision: s.revision - 1, confirmed: true });
    expect(stale).toMatchObject({ status: 409, json: { code: "reading.conflict", record: { revision: s.revision } } });
    const ahead = await api(as(aliceId), "POST", url, {
      ...base,
      locator: at(15),
      baseRevision: s.revision,
      confirmed: true,
    });
    expect(ahead.json.code).toBe("reading.not-behind");
    const ok = await api(as(aliceId), "POST", url, { ...base, baseRevision: s.revision, confirmed: true });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.body.frontier).toEqual(at(5));
    expect(ok.json.body.position).toEqual(at(5));
  });

  it('"Start again" begins a new pass and keeps the old one (SYNC-25a)', async () => {
    const s = await state(aliceId);
    const oldPass = s.body.passId;
    const r = await api(as(aliceId), "POST", `/api/v1/books/${bookId}/reading/start-again`, {
      expectedOwner: aliceId,
      baseRevision: s.revision,
      confirmed: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.body.passId).not.toBe(oldPass);
    expect(r.json.body.frontier).toBeNull();
    const feed = await api(
      as(aliceId),
      "GET",
      `/api/v1/sync/changes?expectedOwner=${aliceId}&types=readingPass&bookId=${bookId}`,
    );
    const passes = feed.json.changes as Envelope[];
    expect(passes.length).toBe(2);
    const old = passes.find((p) => p.id === oldPass)!;
    expect(old.body).toMatchObject({ frontier: at(5), contentVersion: version });
    expect(old.body!["endedAt"]).toBeTruthy();
    // Reading in the new pass starts from the start again.
    const next = await report(aliceId, [span(at(0), end(0))]);
    expect(next.json.results[0].advanced).toBe(true);
    // Clients cannot write reading state or passes through push (SYNC-8, B1).
    const push = await api(as(aliceId), "POST", "/api/v1/sync/push", {
      expectedOwner: aliceId,
      mutations: [
        {
          mutationId: "m-rs-00001",
          type: "readingState",
          id: r.json.id,
          op: "update",
          baseRevision: r.json.revision,
          set: { frontier: end(body.length - 1) },
        },
      ],
    });
    expect(push.json.results[0]).toMatchObject({ status: "rejected", reason: "server-only-type" });
  });

  it("lets the active device win the position, and never lets a stale one overwrite it (SYNC-29)", async () => {
    const phone = as(bobId);
    const tablet = as(bobId);
    const first = await report(bobId, [span(at(0), end(0))], { baseRevision: 0, locator: at(1) }, phone);
    const rev = first.json.state.revision as number;
    // The phone keeps reading; the tablet still holds the old revision.
    const moved = await report(bobId, [span(at(1), end(1))], { baseRevision: rev, locator: at(2) }, phone);
    expect(moved.json.position).toBe("applied");
    const stale = await report(bobId, [], { baseRevision: rev, locator: at(0) }, tablet);
    expect(stale.json.position).toBe("conflict");
    expect(stale.json.state.body.position).toEqual(at(2));
    // The tablet, now open and moved, rebases on the new revision and wins.
    const rebased = await report(
      bobId,
      [jump(at(2), at(4))],
      { baseRevision: stale.json.state.revision, locator: at(4) },
      tablet,
    );
    expect(rebased.json.position).toBe("applied");
    expect(rebased.json.state.body.position).toEqual(at(4));
    // Reading on either device still advances the frontier; spans need no base revision.
    expect(rebased.json.state.body.frontier).toEqual(end(1));
  });

  it("never lowers the frontier when devices race (SYNC-I6, §10.3)", async () => {
    const u = await seedUser(app.instance.db, t, `racer${rid}`);
    const seed = testSeed();
    let s = seed >>> 0;
    const rand = (): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const devices = [as(u), as(u), as(u)];
    const seen: [number, number][] = [];
    const idx = (f: Locator | null): number => (f ? body.findIndex((x) => x.id === f.blockId) * 1e6 + f.offset : -1);
    for (let round = 0; round < 15; round++) {
      // Every device sends a batch at the same time; some resend a report they sent before.
      await Promise.all(
        devices.map(async (dev) => {
          const batch: Json[] = [];
          for (let i = 0; i < 1 + Math.floor(rand() * 3); i++) {
            const k = Math.floor(rand() * (body.length - 1));
            batch.push(rand() < 0.3 ? jump(at(k), at(k + 1)) : span(at(k), end(k)));
          }
          if (rand() < 0.3) batch.push(batch[0]);
          const r = await report(u, batch, undefined, dev);
          expect(r.status).toBe(200);
          seen.push([r.json.state.revision as number, idx(r.json.state.body.frontier as Locator | null)]);
        }),
      );
    }
    // Ordered by revision, the frontier every response saw never goes down.
    seen.sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < seen.length; i++) expect(seen[i]![1], `seed ${seed}`).toBeGreaterThanOrEqual(seen[i - 1]![1]);
  });

  it("reaches every unit a span overlaps, not only those at its ends (SYNC-28)", async () => {
    const u = await seedUser(app.instance.db, t, "unitreader");
    const seq = (i: number): number => app.text.toPoint(bookId, at(i), version).seq;
    const add = app.instance.db.prepare(
      `INSERT INTO units (book_id, content_version, id, kind, ordinal, start_seq, end_seq) VALUES (?, ?, ?, 'story', ?, ?, ?)`,
    );
    for (const i of [1, 2, 3]) add.run(bookId, version, `unit-${i}`, i, seq(i), seq(i));
    try {
      await report(u, [span(at(0), end(0)), span(at(1), end(3))]);
      expect((await state(u)).body.reachedUnits.sort()).toEqual(["unit-1", "unit-2", "unit-3"]);
    } finally {
      app.instance.db.prepare(`DELETE FROM units WHERE book_id = ? AND id LIKE 'unit-%'`).run(bookId);
    }
  });

  it("refuses reports on an unknown content version (B12)", async () => {
    const r = await api(as(aliceId), "POST", `/api/v1/books/${bookId}/reading/reports`, {
      expectedOwner: aliceId,
      basis: await readingBasis(as(aliceId), aliceId, bookId),
      contentVersion: "nope",
      reports: [],
    });
    expect(r).toMatchObject({ status: 404, json: { code: "reading.unknown-content-version" } });
  });

  it("counts reading state as another user's data on the book (LIB-38)", () => {
    expect(bookUsersWithData(app.instance.db, bookId).has(aliceId)).toBe(true);
  });

  it("carries the state forward when the book is re-imported, and reports on the old version still count (SYNC-26)", async () => {
    const before = await state(aliceId);
    const oldVersion = version;
    const oldEnd = end(1);
    await importBook({ app, headers: cookieFor(app, adminId) }, epub("Revised"), "reading-2.epub", {
      targetBookId: bookId,
    });
    loadBlocks();
    expect(version).not.toBe(oldVersion);
    const after = await state(aliceId);
    expect(after.body.contentVersion).toBe(version);
    expect(after.revision).toBeGreaterThan(before.revision);
    // The frontier was at the end of the first body block, which changed: it rounds down, never up.
    const f = after.body.frontier!;
    expect(body.findIndex((b) => b.id === f.blockId)).toBeLessThanOrEqual(0);
    // A report still queued from the old version is carried down before use.
    const r = await api(as(aliceId), "POST", `/api/v1/books/${bookId}/reading/reports`, {
      expectedOwner: aliceId,
      basis: await readingBasis(as(aliceId), aliceId, bookId),
      contentVersion: oldVersion,
      reports: [span({ ...oldEnd, offset: 0 }, oldEnd)],
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.results[0].status).toBe("applied");
  });

  it("keeps the whole state on its old version when the position does not carry over (SYNC-26, B12)", async () => {
    const u = await seedUser(app.instance.db, t, "remapreader");
    await report(u, [span(at(0), end(1))], { baseRevision: 0, locator: at(1) });
    const before = await state(u);
    expect(before.body.position).not.toBeNull();
    const miss = vi.spyOn(app.text, "remapLocator").mockReturnValue(undefined);
    try {
      await importBook({ app, headers: cookieFor(app, adminId) }, epub("Revised again"), "reading-3.epub", {
        targetBookId: bookId,
      });
      loadBlocks();
      const held = await state(u);
      expect(held.body.contentVersion).toBe(before.body.contentVersion);
      expect(held.body.position).toEqual(before.body.position);
      expect(held.revision).toBe(before.revision);
    } finally {
      miss.mockRestore();
    }
    // Once it carries over, the state moves on, position and all.
    const after = await state(u);
    expect(after.body.contentVersion).toBe(version);
    expect(after.body.position).not.toBeNull();
  });
});

describe(
  "reading passes keep late reports apart (SYNC-25a, SYNC-29)",
  { tags: ["integration", "deterministic"] },
  () => {
    const post = (u: string, path: string, b: Json): Promise<{ status: number; json: Json }> =>
      api(as(u), "POST", `/api/v1/books/${bookId}/reading/${path}`, {
        expectedOwner: u,
        contentVersion: version,
        ...b,
      });
    const basisOf = (s: { body: ReadingStateBody }): Json => ({
      passId: s.body.passId,
      generation: s.body.generation ?? 0,
    });

    it('applies nothing from a batch held across "Start again", including a report id it never saw', async () => {
      const u = await seedUser(app.instance.db, t, "passes1");
      // Device B reads in pass A and holds a later batch offline.
      await post(u, "reports", { basis: fresh, reports: [span(at(0), end(1))] });
      const inA = await state(u);
      const held = {
        basis: basisOf(inA),
        reports: [span(at(2), end(4))],
        position: { baseRevision: inA.revision, locator: at(4) },
      };
      // Device A starts again, then the held batch arrives.
      const again = await api(as(u), "POST", `/api/v1/books/${bookId}/reading/start-again`, {
        expectedOwner: u,
        baseRevision: inA.revision,
        confirmed: true,
      });
      expect(again.status).toBe(200);
      const late = await post(u, "reports", held);
      expect(late.status).toBe(200);
      expect(late.json.position).toBe("stale");
      expect(late.json.results).toEqual([
        { reportId: held.reports[0].reportId, status: "rejected", reason: "stale-basis" },
      ]);
      const after = await state(u);
      expect(after.body.passId).toBe(again.json.body.passId);
      expect(after.body.frontier).toBeNull();
      expect(after.body.position).toBeNull();
      expect(after.body.reachedUnits).toEqual([]);
      // Retried, it is still stale, never a duplicate that was quietly applied.
      expect((await post(u, "reports", held)).json.results[0].reason).toBe("stale-basis");
      // No session was recorded in the new pass.
      const sessions = app.instance.db
        .prepare(`SELECT COUNT(*) AS n FROM reading_sessions WHERE user_id = ? AND pass_id = ?`)
        .get(u, again.json.body.passId) as { n: number };
      expect(sessions.n).toBe(0);
      // A device that never saw the book read cannot join a pass begun by "Start again".
      expect((await post(u, "reports", { basis: fresh, reports: [span(at(0), end(0))] })).json.results[0].reason).toBe(
        "stale-basis",
      );
      // Reading in the new pass, under its basis, counts.
      const ok = await post(u, "reports", { basis: basisOf(after), reports: [span(at(0), end(0))] });
      expect(ok.json.results[0]).toMatchObject({ status: "applied", advanced: true });
    });

    it('applies nothing from a batch held across "Move my progress back", nor a stale mark-read', async () => {
      const u = await seedUser(app.instance.db, t, "passes2");
      await post(u, "reports", { basis: fresh, reports: [span(at(0), end(5))] });
      const before = await state(u);
      expect(before.body.generation ?? 0).toBe(0);
      const held = { basis: basisOf(before), reports: [span(end(5), end(8))] };
      const back = await post(u, "move-back", { locator: at(2), baseRevision: before.revision, confirmed: true });
      expect(back.status, JSON.stringify(back.json)).toBe(200);
      expect(back.json.body.generation).toBe(1);
      expect(back.json.body.passId).toBe(before.body.passId);
      const late = await post(u, "reports", held);
      expect(late.json.results[0].reason).toBe("stale-basis");
      expect((await state(u)).body.frontier).toEqual(at(2));
      const mark = await post(u, "mark-read", { basis: basisOf(before), locator: end(9) });
      expect(mark).toMatchObject({
        status: 409,
        json: { code: "reading.stale-basis", record: { body: { frontier: at(2) } } },
      });
      expect((await state(u)).body.frontier).toEqual(at(2));
    });

    it("still merges concurrent reading from two devices in one pass, and lets two first reads converge", async () => {
      const u = await seedUser(app.instance.db, t, "passes3");
      // Two devices open the never-read book: both send the first-pass basis.
      const a = await post(u, "reports", { basis: fresh, reports: [span(at(0), end(1))] });
      const b = await post(u, "reports", { basis: fresh, reports: [span(end(1), end(2))] });
      expect(a.json.results[0].status).toBe("applied");
      expect(b.json.results[0]).toMatchObject({ status: "applied", advanced: true });
      const s = await state(u);
      expect(s.body.frontier).toEqual(end(2));
      // A position from a device on an older revision of the same pass is a plain conflict, not stale.
      const old = await post(u, "reports", {
        basis: basisOf(s),
        reports: [span(end(2), end(3))],
        position: { baseRevision: 1, locator: at(3) },
      });
      expect(old.json.results[0]).toMatchObject({ status: "applied", advanced: true });
      expect(old.json.position).toBe("conflict");
    });

    it("refuses a request without a basis", async () => {
      const r = await post(aliceId, "reports", { reports: [] });
      expect(r).toMatchObject({ status: 400, json: { code: "validation.invalid" } });
    });
  },
);

describe("access and what counts as reading", { tags: ["integration"] }, () => {
  it("answers 404 on every reading route for a book the caller cannot see (P2)", async () => {
    const priv = await importBook(as(bobId), epub(), "secret.epub", { visibility: "private", allowDuplicate: "true" });
    const pid = priv.result!.bookId;
    const v = app.text.getManifest(pid).contentVersion;
    const routes: [string, string, Json?][] = [
      ["GET", `/api/v1/books/${pid}/reading?expectedOwner=${aliceId}`],
      [
        "POST",
        `/api/v1/books/${pid}/reading/reports`,
        { expectedOwner: aliceId, contentVersion: v, basis: fresh, reports: [] },
      ],
      [
        "POST",
        `/api/v1/books/${pid}/reading/mark-read`,
        { expectedOwner: aliceId, contentVersion: v, basis: fresh, locator: at(0) },
      ],
      [
        "POST",
        `/api/v1/books/${pid}/reading/start-again`,
        { expectedOwner: aliceId, baseRevision: 0, confirmed: true },
      ],
    ];
    for (const [m, p, b] of routes) {
      const r = await api(as(aliceId), m, p, b);
      expect(r, `${m} ${p}`).toMatchObject({ status: 404, json: { code: "book.not-found" } });
    }
    expect(bookUsersWithData(app.instance.db, pid).has(aliceId)).toBe(false);
  });

  it("creates no reading state for jumps alone (B6)", async () => {
    const u = await seedUser(app.instance.db, t, "jumper");
    const r = await report(u, [jump(at(0), at(8))]);
    expect(r.json.state.revision).toBe(0);
    expect(bookUsersWithData(app.instance.db, bookId).has(u)).toBe(false);
  });

  it("counts listening as reading by block, never in apparatus, and keeps one listening state per book (AUD-29, AUD-44)", async () => {
    const u = await seedUser(app.instance.db, t, "listener");
    // Read-aloud reports a span at the end of each block it spoke (no word callbacks); the frontier follows.
    let r = await report(u, [span(at(0), end(0), "listening"), span(end(0), end(1), "listening")]);
    expect(r.json.state.body.frontier).toEqual(end(1));
    // Listening in the front matter never moves it (B6).
    r = await report(u, [
      span({ blockId: front!.id, offset: 0 }, { blockId: front!.id, offset: front!.len }, "listening"),
    ]);
    expect(r.json.state.body.frontier).toEqual(end(1));
    const push = (mutations: Json[]) => api(as(u), "POST", "/api/v1/sync/push", { expectedOwner: u, mutations });
    const listening = {
      bookId,
      contentVersion: version,
      narrationId: null,
      sectionId: body[1]!.sectionId,
      ms: null,
      locator: at(1, 4),
    };
    const created = await push([
      { mutationId: "listen-0001", type: "listeningState", id: "listen-state-1", op: "create", set: listening },
      {
        mutationId: "listen-0002",
        type: "listeningState",
        id: "listen-state-2",
        op: "create",
        set: { ...listening, locator: at(2) },
      },
      {
        mutationId: "listen-0003",
        type: "listeningState",
        id: "listen-state-3",
        op: "create",
        set: { ...listening, bookId: "no-such-book" },
      },
      {
        mutationId: "listen-0004",
        type: "listeningState",
        id: "listen-state-4",
        op: "create",
        set: { ...listening, locator: { blockId: 5 } },
      },
    ]);
    expect(created.json.results.map((x: Json) => x.reason ?? x.status)).toEqual([
      "applied",
      "scope-exists",
      "no-access",
      "invalid-locator",
    ]);
    // The device that listened last wins (§7.2).
    const moved = await push([
      {
        mutationId: "listen-0005",
        type: "listeningState",
        id: "listen-state-1",
        op: "update",
        baseRevision: 1,
        set: { locator: at(3) },
      },
    ]);
    expect(moved.json.results[0].record.body.locator).toEqual(at(3));
  });

  it("refuses a preferences document whose scope and book disagree", async () => {
    const r = await api(as(aliceId), "POST", "/api/v1/sync/push", {
      expectedOwner: aliceId,
      mutations: [
        { mutationId: "scope-0001", type: "preferences", id: "scope-prefs-1", op: "create", set: { scope: "book" } },
        {
          mutationId: "scope-0002",
          type: "preferences",
          id: "scope-prefs-2",
          op: "create",
          set: { scope: "book", bookId },
        },
      ],
    });
    expect(r.json.results.map((x: Json) => x.reason ?? x.status)).toEqual(["invalid-scope", "applied"]);
  });
});

describe("activity log (SRV-39a)", { tags: ["integration"] }, () => {
  it("shows admins metadata only, and private books as owner and size", async () => {
    const admin = as(adminId);
    const r = await api(admin, "GET", "/api/v1/admin/activity");
    expect(r.status).toBe(200);
    expect(r.json.enabled).toBe(true);
    const kinds = new Set((r.json.entries as Json[]).map((e) => e.kind));
    expect(kinds).toEqual(new Set(["book-added", "reading-session"]));
    const session = (r.json.entries as Json[]).find((e) => e.kind === "reading-session" && e.userId === aliceId);
    expect(session).toMatchObject({ book: { id: bookId, private: false }, medium: "reading" });
    expect(session.range.toPercent).toBeGreaterThanOrEqual(session.range.fromPercent);
    // Nothing in the log is text from the book.
    expect(JSON.stringify(r.json)).not.toContain("lamplighter");
    expect((await api(as(aliceId), "GET", "/api/v1/admin/activity")).status).toBe(403);

    // A private book: only that it is private, its owner and its size; reading in it is not listed.
    const priv = await importBook(as(bobId), epub(), "private.epub", { visibility: "private", allowDuplicate: "true" });
    const pid = priv.result!.bookId;
    const m = app.text.getManifest(pid);
    const b0 = app.text.getSection(pid, m.sections.find((s) => s.counts)!.id).blocks[0]!;
    const rep = await api(as(bobId), "POST", `/api/v1/books/${pid}/reading/reports`, {
      expectedOwner: bobId,
      basis: await readingBasis(as(bobId), bobId, pid),
      contentVersion: m.contentVersion,
      reports: [span({ blockId: b0.id, offset: 0 }, { blockId: b0.id, offset: b0.text.length })],
    });
    expect(rep.status).toBe(200);
    const log = (await api(admin, "GET", "/api/v1/admin/activity")).json.entries as Json[];
    const privEntries = log.filter((e) => e.userId === bobId && e.book.private);
    expect(privEntries.length).toBeGreaterThan(0);
    for (const e of privEntries) {
      expect(Object.keys(e).sort()).toEqual(["at", "book", "kind", "shelf", "userId", "userName"]);
      expect(Object.keys(e.book).sort()).toEqual(["private", "sizeBytes"]);
    }
    expect(app.instance.db.prepare(`SELECT 1 FROM reading_sessions WHERE book_id = ?`).get(pid)).toBeDefined();
    expect(log.some((e) => e.kind === "reading-session" && e.book.private)).toBe(false);
    expect(JSON.stringify(log)).not.toContain(pid);
  });

  it("pages without skipping entries that share a time", async () => {
    const admin = as(adminId);
    const insert = app.instance.db.prepare(
      `INSERT INTO reading_sessions (id, user_id, book_id, pass_id, medium, content_version, started_at, ended_at,
         from_seq, from_offset, to_seq, to_offset, from_percent, to_percent)
       VALUES (?, ?, ?, 'p', 'reading', ?, ?, ?, 0, 0, 0, 0, 0, 1)`,
    );
    // Five sessions that end at the same time, inside retention for the test clock.
    const at0 = new Date(t.clock.now().getTime() - 86_400_000).toISOString();
    for (let i = 0; i < 5; i++) insert.run(`tie-${i}`, aliceId, bookId, version, `1999-12-31T23:5${i}:00.000Z`, at0);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const page = (await api(admin, "GET", `/api/v1/admin/activity?limit=2${cursor ? `&cursor=${cursor}` : ""}`)).json;
      seen.push(...(page.entries as Json[]).filter((e) => e.at === at0).map((e) => e.startedAt as string));
      cursor = page.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4].map((i) => `1999-12-31T23:5${i}:00.000Z`));
    expect((await api(admin, "GET", "/api/v1/admin/activity?cursor=nope")).status).toBe(400);
    app.instance.db.prepare(`DELETE FROM reading_sessions WHERE id LIKE 'tie-%'`).run();
  });

  it("can be switched off; sessions read while off never appear", async () => {
    const admin = as(adminId);
    const sessionsOf = async (): Promise<Json[]> =>
      ((await api(admin, "GET", "/api/v1/admin/activity?limit=200")).json.entries as Json[]).filter(
        (e) => e.kind === "reading-session" && e.userId === aliceId,
      );
    // One device reads with the log on, then goes on reading after it is switched off.
    const device = as(aliceId);
    await report(aliceId, [span(at(0), end(0))], undefined, device);
    const shown = JSON.stringify(await sessionsOf());
    const off = await api(admin, "PUT", "/api/v1/admin/activity/settings", { enabled: false });
    expect(off.json.enabled).toBe(false);
    expect((await api(admin, "GET", "/api/v1/admin/activity")).json.entries).toEqual([]);
    // No pause: reading continues on the same device, but a session never crosses the switch.
    t.clock.advance(60_000);
    await report(aliceId, [span(at(0), end(3))], undefined, device);
    await api(admin, "PUT", "/api/v1/admin/activity/settings", { enabled: true });
    expect(JSON.stringify(await sessionsOf())).toBe(shown);
  });

  it("tells every user at first sign-in that admins can see the log", async () => {
    const notices = await api(as(aliceId), "GET", "/api/v1/me/notices");
    expect((notices.json.items as Json[]).some((n) => n.kind === "activity-log")).toBe(true);
  });
});

describe("library by reading status (LIB-61, M08)", { tags: ["integration"] }, () => {
  it("filters by the caller's own reading status and sorts by last read", async () => {
    const u = await seedUser(app.instance.db, t, "statusreader");
    const list = async (q: string): Promise<string[]> =>
      ((await api(as(u), "GET", `/api/v1/books?${q}`)).json.items as Json[]).map((b) => b.id);
    expect(await list("reading=not-started")).toContain(bookId);
    expect(await list("reading=reading")).not.toContain(bookId);
    await report(u, [span(at(0), end(1))]);
    expect(await list("reading=reading")).toContain(bookId);
    expect(await list("reading=not-started")).not.toContain(bookId);
    await api(as(u), "POST", `/api/v1/books/${bookId}/reading/mark-read`, {
      expectedOwner: u,
      basis: await readingBasis(as(u), u, bookId),
      contentVersion: version,
      locator: end(body.length - 1),
    });
    expect(await list("reading=finished")).toContain(bookId);
    expect((await list("sort=read"))[0]).toBe(bookId);
    // Another reader's progress is not this reader's.
    const other = await seedUser(app.instance.db, t, "statusother");
    const theirs = (await api(as(other), "GET", `/api/v1/books?reading=finished`)).json.items as Json[];
    expect(theirs.map((b) => b.id)).not.toContain(bookId);
  });
});

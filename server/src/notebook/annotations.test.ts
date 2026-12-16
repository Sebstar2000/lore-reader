// SPDX-License-Identifier: AGPL-3.0-only
// M09 annotations (annotations-and-notebook §10): anchors resolved on write, re-anchoring after a
// re-import with correct statuses, orphans that show and never vanish (NOTE-I2), repair, multi-block
// ranges, tags, export in three formats, privacy and access loss.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Envelope, TextRange } from "@lore/api";
import { bookUsersWithData } from "../access/books.ts";
import type { App } from "../app.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";

const WORDS = (
  "amber basalt cinder drift ember flint garnet harrow ivory jasper kestrel lantern meadow nettle orchard " +
  "pewter quarry rampart saddle thistle umber valley willow yarrow zephyr anchor bramble copper dapple"
).split(" ");

/** A distinctive generated paragraph (no book text). */
function para(ch: number, i: number): string {
  let x = (ch * 7919 + i * 104729) >>> 0;
  const w = (): string => {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return WORDS[x % WORDS.length]!;
  };
  const s = (): string => Array.from({ length: 9 }, w).join(" ") + ".";
  return `Part ${ch} line ${i} opens. ${s()} ${s()} It closes at stone ${ch * 100 + i}.`;
}

type Chapters = string[][];
const base = (): Chapters => [1, 2, 3, 4].map((ch) => [1, 2, 3, 4].map((i) => para(ch, i)));

function epub(c: Chapters): Buffer {
  return buildEpub({
    identifier: "urn:lore-test:notes",
    chapters: c.map((ps, i) => ({
      id: `c${i + 1}`,
      title: `Part ${i + 1}`,
      body: `<h1>Part ${i + 1}</h1>${ps.map((p) => `<p>${p}</p>`).join("")}`,
    })),
  });
}

let t: TestEnv;
let app: App;
let alice: Client;
let aliceId: string;
let bobId: string;
let bob: Client;
let n = 0;

beforeAll(async () => {
  t = testEnv({ LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" });
  app = await startTestApp(t);
  aliceId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  alice = { app, headers: cookieFor(app, aliceId) };
  bobId = await seedUser(app.instance.db, t, "bob");
  bob = { app, headers: cookieFor(app, bobId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const uid = (p: string): string => `${p}${String(++n).padStart(8, "0")}`;

async function push(c: Client, owner: string, mutations: Json[]): Promise<Json[]> {
  const r = await api(c, "POST", "/api/v1/sync/push", { expectedOwner: owner, mutations });
  expect(r.status).toBe(200);
  return r.json.results;
}

async function create(c: Client, owner: string, set: Json): Promise<Json> {
  const [r] = await push(c, owner, [{ mutationId: uid("m"), type: "annotation", id: uid("a"), op: "create", set }]);
  return r;
}

async function newBook(c: Client, chapters = base()): Promise<{ bookId: string; v: string }> {
  const r = await importBook(c, epub(chapters), "notes.epub", { allowDuplicate: "true" });
  return { bookId: r.result!.bookId, v: r.result!.contentVersion };
}

async function reimport(c: Client, bookId: string, chapters: Chapters): Promise<string> {
  const up = await upload(c, epub(chapters), "notes-2.epub", { targetBookId: bookId });
  expect(up.json.status).toBe("awaiting-confirmation");
  const done = await api(c, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
  expect(done.status).toBe(200);
  // Re-anchoring runs right after the switch; wait for it.
  await new Promise((r) => setImmediate(r));
  return done.json.result.contentVersion as string;
}

function blocks(bookId: string, v: string): { id: string; sectionId: string; text: string }[] {
  return app.text.versionText(bookId, v).blocks;
}

function sub(b: { id: string; text: string }, s: string): TextRange {
  const i = b.text.indexOf(s);
  expect(i).toBeGreaterThanOrEqual(0);
  return { start: { blockId: b.id, offset: i }, end: { blockId: b.id, offset: i + s.length } };
}

const anchor = (v: string, range: TextRange): Json => ({ contentVersion: v, range, quote: { exact: "" } });

async function list(c: Client, bookId: string, q = ""): Promise<Json> {
  const r = await api(c, "GET", `/api/v1/annotations?bookId=${bookId}${q}`);
  expect(r.status).toBe(200);
  return r.json;
}

describe("annotations on write (NOTE-1, NOTE-7, NOTE-12)", { tags: ["integration", "deterministic"] }, () => {
  it("stores a highlight with the server's quote and status exact", async () => {
    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v).find((b) => b.text.startsWith("Part 1 line 2"))!;
    const r = await create(alice, aliceId, {
      bookId,
      kind: "highlight",
      colour: "green",
      anchor: anchor(v, sub(p, "line 2 opens")),
      // Server-only fields from a client are ignored (SYNC-8).
      status: "orphaned",
    });
    expect(r.status).toBe("applied");
    const body = r.record.body;
    expect(body.status).toBe("exact");
    expect(body.audience).toBe("private");
    expect(body.checkedVersion).toBe(v);
    expect(body.anchor.quote.exact).toBe("line 2 opens");
    expect(body.anchor.quote.prefix).toContain("Part 1 ");
  });

  it("refuses malformed anchors and enforces the kind rules", async () => {
    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v).find((b) => b.text.startsWith("Part 2 line 1"))!;
    const good = sub(p, "opens");
    const cases: [Json, string][] = [
      [{ bookId, kind: "highlight", anchor: anchor(v, good) }, "colour-required"],
      [{ bookId, kind: "note", colour: "blue", anchor: anchor(v, good) }, "colour-not-allowed"],
      [{ bookId, kind: "highlight", colour: "red", anchor: anchor(v, good) }, "invalid:colour"],
      [
        { bookId, kind: "highlight", colour: "blue", anchor: anchor(v, { start: good.end, end: good.start }) },
        "invalid-anchor",
      ],
      [
        {
          bookId,
          kind: "highlight",
          colour: "blue",
          anchor: anchor(v, { ...good, end: { blockId: p.id, offset: 99999 } }),
        },
        "invalid-anchor",
      ],
      [{ bookId, kind: "bookmark", anchor: anchor(v, good) }, "invalid-anchor"],
      [{ bookId, kind: "highlight", colour: "blue", anchor: { contentVersion: v } }, "invalid-anchor"],
    ];
    for (const [set, reason] of cases) {
      const r = await create(alice, aliceId, set);
      expect([r.status, r.reason], JSON.stringify(set)).toEqual(["rejected", reason]);
    }
    const bm = await create(alice, aliceId, {
      bookId,
      kind: "bookmark",
      title: "Here",
      anchor: anchor(v, { start: good.start, end: good.start }),
    });
    expect(bm.record.body.status).toBe("exact");
    // A bookmark's quote is a short run of text from its point (NOTE-7).
    expect(bm.record.body.anchor.quote.exact).toBe(p.text.slice(good.start.offset, good.start.offset + 32));
  });

  it("stores an anchor against an unknown version as orphaned, never refuses it (NOTE-12, ND6)", async () => {
    const { bookId } = await newBook(alice);
    const r = await create(alice, aliceId, {
      bookId,
      kind: "note",
      noteText: "written offline",
      anchor: {
        contentVersion: "cv-from-elsewhere",
        range: { start: { blockId: "b1", offset: 0 }, end: { blockId: "b1", offset: 4 } },
        quote: { exact: "some", prefix: "", suffix: " words" },
      },
    });
    expect(r.status).toBe("applied");
    expect(r.record.body.status).toBe("orphaned");
    expect(r.record.body.anchor.quote.exact).toBe("some");
    const l = await list(alice, bookId);
    expect(l.counts.needsRepair).toBe(1);
  });

  it("refuses a book the reader cannot open, and another owner's ids say nothing (P1, NOTE-37)", async () => {
    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v)[1]!;
    app.instance.db.prepare(`UPDATE books SET status = 'deleted' WHERE id = ?`).run(bookId);
    const r = await create(bob, bobId, {
      bookId,
      kind: "highlight",
      colour: "blue",
      anchor: anchor(v, sub(p, "opens")),
    });
    expect(r.reason).toBe("no-access");
    app.instance.db.prepare(`UPDATE books SET status = 'ready' WHERE id = ?`).run(bookId);
    const mine = await create(alice, aliceId, {
      bookId,
      kind: "highlight",
      colour: "blue",
      anchor: anchor(v, sub(p, "opens")),
    });
    const [u] = await push(bob, bobId, [
      {
        mutationId: uid("m"),
        type: "annotation",
        id: mine.record.id,
        op: "update",
        baseRevision: 1,
        set: { colour: "pink" },
      },
    ]);
    expect(u.reason).toBe("not-found");
    expect((await list(bob, bookId)).items).toEqual([]);
  });
});

describe(
  "re-anchoring after a re-import (NOTE-8 to NOTE-11, NOTE-I1, NOTE-I2)",
  { tags: ["integration", "deterministic"] },
  () => {
    it("gives each annotation its status, keeps every item, and lets the reader repair", async () => {
      const { bookId, v } = await newBook(alice);
      const old = blocks(bookId, v);
      const find = (s: string): (typeof old)[number] => old.find((b) => b.text.startsWith(s))!;
      const p11 = find("Part 1 line 1");
      const p22 = find("Part 2 line 2");
      const p23 = find("Part 2 line 3");
      const p34 = find("Part 3 line 4");
      const p41 = find("Part 4 line 1");
      const h3 = old.find((b) => b.text === "Part 4")!;
      // Three blocks over two sections (acceptance 3); its last block changes after the range ends.
      const multi: TextRange = { start: { blockId: p34.id, offset: 5 }, end: { blockId: p41.id, offset: 12 } };
      expect(old.findIndex((b) => b.id === p41.id) - old.findIndex((b) => b.id === p34.id)).toBe(2);
      expect(h3.sectionId).not.toBe(p34.sectionId);
      const made = {
        unchanged: await create(alice, aliceId, {
          bookId,
          kind: "highlight",
          colour: "yellow",
          anchor: anchor(v, sub(p11, "line 1 opens")),
        }),
        typo: await create(alice, aliceId, {
          bookId,
          kind: "highlight",
          colour: "pink",
          noteText: "my thought",
          anchor: anchor(v, {
            start: { blockId: p22.id, offset: 0 },
            end: { blockId: p22.id, offset: p22.text.length },
          }),
        }),
        deleted: await create(alice, aliceId, {
          bookId,
          kind: "note",
          noteText: "about a passage that goes away",
          anchor: anchor(v, {
            start: { blockId: p23.id, offset: 0 },
            end: { blockId: p23.id, offset: p23.text.length },
          }),
        }),
        multi: await create(alice, aliceId, { bookId, kind: "highlight", colour: "blue", anchor: anchor(v, multi) }),
        middleGone: await create(alice, aliceId, {
          bookId,
          kind: "highlight",
          colour: "green",
          anchor: anchor(v, {
            start: { blockId: p22.id, offset: 40 },
            end: { blockId: find("Part 2 line 4").id, offset: 10 },
          }),
        }),
        bookmark: await create(alice, aliceId, {
          bookId,
          kind: "bookmark",
          anchor: anchor(v, { start: { blockId: p41.id, offset: 7 }, end: { blockId: p41.id, offset: 7 } }),
        }),
      };
      for (const m of Object.values(made)) expect(m.status).toBe("applied");
      const before = (await list(alice, bookId)).counts.total;

      // The edit: a typo in Part 2 line 2, Part 2 line 3 deleted, a paragraph inserted before Part 4 line 1.
      const c = base();
      c[1]![1] = c[1]![1]!.replace("opens.", "opnes.");
      c[1]!.splice(2, 1);
      c[2]!.unshift("A new opening paragraph, added in this edition only.");
      // Part 4 line 1 is reworded after the bookmark's run: its block changes, the run is found again.
      c[3]![0] = c[3]![0]!.replace("It closes", "It finally closes");
      // The re-import preview predicts the outcomes from every user's anchors (LIB-42).
      const up = await upload(alice, epub(c), "notes-2.epub", { targetBookId: bookId });
      expect(up.json.report.reimport.anchors.orphaned).toBeGreaterThanOrEqual(1);
      await api(alice, "POST", `/api/v1/imports/${up.json.id}/cancel`, {});
      const v2 = await reimport(alice, bookId, c);
      expect(v2).not.toBe(v);

      const after = await list(alice, bookId);
      expect(after.counts.total).toBe(before);
      const byId = new Map<string, Json>(after.items.map((i: Json) => [i.id, i]));
      const st = (k: keyof typeof made): string => byId.get(made[k].record.id).body.status;
      expect({
        unchanged: st("unchanged"),
        typo: st("typo"),
        deleted: st("deleted"),
        multi: st("multi"),
        bookmark: st("bookmark"),
      }).toEqual({ unchanged: "exact", typo: "fuzzy", deleted: "orphaned", multi: "moved", bookmark: "moved" });
      // A range whose middle block was deleted is never painted as a partial exact range (NOTE-11).
      expect(["fuzzy", "orphaned"]).toContain(st("middleGone"));
      // Resolved anchors now point into the new version; the orphan keeps its old one and its quote.
      expect(byId.get(made.multi.record.id).body.anchor.contentVersion).toBe(v2);
      const orphan = byId.get(made.deleted.record.id);
      expect(orphan.body.anchor.contentVersion).toBe(v);
      expect(orphan.body.anchor.quote.exact).toBe(p23.text);
      expect(orphan.body.noteText).toBe("about a passage that goes away");
      expect(orphan.needsRepair).toBe(true);
      // The fuzzy one keeps what the reader made (NOTE-10) and its confidence.
      const fuzzy = byId.get(made.typo.record.id);
      expect(fuzzy.body.original.quote.exact).toBe(p22.text);
      expect(fuzzy.body.confidence).toBeGreaterThanOrEqual(0.85);
      expect(after.counts.needsRepair).toBe(3);
      expect((await list(alice, bookId, "&status=needs-repair")).items).toHaveLength(3);
      // The book order puts resolved items first, orphans last.
      expect(after.items.at(-1).body.status).toBe("orphaned");

      // A further re-import with no change near the fuzzy item keeps it fuzzy until the reader confirms.
      const c3 = structuredClone(c);
      c3[0]![3] = c3[0]![3]!.replace("closes", "ends");
      await reimport(alice, bookId, c3);
      const later = await list(alice, bookId);
      expect(later.items.find((i: Json) => i.id === made.typo.record.id).body.status).toBe("fuzzy");
      expect(later.counts.total).toBe(before);

      // Repair (NOTE-10): confirm the fuzzy match by writing its anchor back; reattach the orphan to new text.
      const f = later.items.find((i: Json) => i.id === made.typo.record.id);
      const v3 = later.book.contentVersion as string;
      const [conf] = await push(alice, aliceId, [
        {
          mutationId: uid("m"),
          type: "annotation",
          id: f.id,
          op: "update",
          baseRevision: f.revision,
          set: { anchor: f.body.anchor },
        },
      ]);
      expect(conf.record.body.status).toBe("exact");
      expect(conf.record.body.repaired).toBe(true);
      expect(conf.record.body.original.quote.exact).toBe(p22.text);
      const o = later.items.find((i: Json) => i.id === made.deleted.record.id);
      const target = blocks(bookId, v3).find((b) => b.text.startsWith("Part 2 line 4"))!;
      const [re] = await push(alice, aliceId, [
        {
          mutationId: uid("m"),
          type: "annotation",
          id: o.id,
          op: "update",
          baseRevision: o.revision,
          set: { anchor: anchor(v3, sub(target, "line 4 opens")) },
        },
      ]);
      expect(re.record.body.status).toBe("exact");
      expect(re.record.body.original.quote.exact).toBe(p23.text);
      expect((await list(alice, bookId)).counts.needsRepair).toBe(1);
    });

    it("re-anchors an anchor pushed against an older version on write (NOTE-12) and keeps detached items unpainted", async () => {
      const { bookId, v } = await newBook(alice);
      const p = blocks(bookId, v).find((b) => b.text.startsWith("Part 3 line 2"))!;
      const c = base();
      c[2]![1] = c[2]![1]!.replace("It closes", "At last it closes");
      const v2 = await reimport(alice, bookId, c);
      // A device that read the old version comes back online.
      const r = await create(alice, aliceId, {
        bookId,
        kind: "highlight",
        colour: "purple",
        anchor: anchor(v, sub(p, "line 2 opens")),
      });
      expect(r.record.body.status).toBe("moved");
      expect(r.record.body.anchor.contentVersion).toBe(v2);
      expect(r.record.body.original.contentVersion).toBe(v);
      // Keep an orphan as an unanchored note (NOTE-10).
      const gone = await create(alice, aliceId, {
        bookId,
        kind: "note",
        noteText: "kept",
        anchor: {
          contentVersion: "nope",
          range: { start: { blockId: "x1", offset: 0 }, end: { blockId: "x1", offset: 1 } },
          quote: { exact: "q" },
        },
      });
      const [d] = await push(alice, aliceId, [
        {
          mutationId: uid("m"),
          type: "annotation",
          id: gone.record.id,
          op: "update",
          baseRevision: 1,
          set: { detached: true },
        },
      ]);
      expect(d.record.body.status).toBe("orphaned");
      const l = await list(alice, bookId);
      expect(l.items.find((i: Json) => i.id === gone.record.id).needsRepair).toBe(false);
    });

    it("resumes an interrupted re-anchoring run at start-up (RL4)", async () => {
      const { bookId, v } = await newBook(alice);
      const p = blocks(bookId, v).find((b) => b.text.startsWith("Part 1 line 3"))!;
      const r = await create(alice, aliceId, {
        bookId,
        kind: "highlight",
        colour: "yellow",
        anchor: anchor(v, sub(p, "opens")),
      });
      // Simulate a run cut short: the record was never checked against the current version.
      app.instance.db
        .prepare(
          `UPDATE sync_records SET body = json_set(body, '$.checkedVersion', 'old') WHERE type = 'annotation' AND id = ?`,
        )
        .run(r.record.id);
      app.annotations.reanchorAll();
      const l = await list(alice, bookId);
      expect(l.items[0].body.checkedVersion).toBe(v);
      expect(l.items[0].revision).toBe(2);
    });
  },
);

describe("tags (NOTE-28)", { tags: ["integration", "deterministic"] }, () => {
  it("matches names case-insensitively, renames in one change and merges", async () => {
    const tag = async (name: string): Promise<Json> =>
      (
        await push(alice, aliceId, [{ mutationId: uid("m"), type: "tag", id: uid("t"), op: "create", set: { name } }])
      )[0];
    const a = await tag("  Stoic  Ideas ");
    expect(a.record.body.name).toBe("Stoic Ideas");
    const dup = await tag("stoic ideas");
    expect(dup.status).toBe("conflict");
    expect(dup.record.id).toBe(a.record.id);
    const b = await tag("Later");
    const [clash] = await push(alice, aliceId, [
      {
        mutationId: uid("m"),
        type: "tag",
        id: b.record.id,
        op: "update",
        baseRevision: 1,
        set: { name: "STOIC ideas" },
      },
    ]);
    expect(clash.reason).toBe("scope-taken");

    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v).find((x) => x.text.startsWith("Part 1 line 1"))!;
    const h = await create(alice, aliceId, {
      bookId,
      kind: "highlight",
      colour: "yellow",
      tagIds: [b.record.id],
      anchor: anchor(v, sub(p, "opens")),
    });
    expect(h.status).toBe("applied");
    // Merge "Later" into "Stoic Ideas": one change, and its name is free again.
    const [m] = await push(alice, aliceId, [
      {
        mutationId: uid("m"),
        type: "tag",
        id: b.record.id,
        op: "update",
        baseRevision: 1,
        set: { mergedInto: a.record.id },
      },
    ]);
    expect(m.status).toBe("applied");
    expect((await tag("later")).status).toBe("applied");
    expect((await list(alice, bookId, `&tag=${a.record.id}`)).items.map((i: Json) => i.id)).toEqual([h.record.id]);
  });
});

describe("export (NOTE-30 to NOTE-32)", { tags: ["integration", "deterministic"] }, () => {
  it("exports everything as JSON, Markdown and Web Annotation, orphans included", async () => {
    const { bookId, v } = await newBook(bob);
    const bl = blocks(bookId, v);
    const p = bl.find((b) => b.text.startsWith("Part 2 line 1"))!;
    const q = bl.find((b) => b.text.startsWith("Part 2 line 2"))!;
    await create(bob, bobId, {
      bookId,
      kind: "highlight",
      colour: "green",
      noteText: "agree *strongly*",
      anchor: anchor(v, sub(p, "line 1 opens")),
    });
    await create(bob, bobId, {
      bookId,
      kind: "highlight",
      colour: "blue",
      anchor: anchor(v, { start: { blockId: p.id, offset: 3 }, end: { blockId: q.id, offset: 10 } }),
    });
    await create(bob, bobId, {
      bookId,
      kind: "bookmark",
      title: "Resume",
      anchor: anchor(v, { start: { blockId: q.id, offset: 0 }, end: { blockId: q.id, offset: 0 } }),
    });
    await create(bob, bobId, {
      bookId,
      kind: "note",
      noteText: "lost",
      anchor: {
        contentVersion: "gone",
        range: { start: { blockId: "z1", offset: 0 }, end: { blockId: "z1", offset: 3 } },
        quote: { exact: "old" },
      },
    });

    const json = await api(bob, "GET", `/api/v1/annotations/export?format=json`);
    expect(json.status).toBe(200);
    const schema = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../../../api/export/lore.notebook-1.schema.json"), "utf8"),
    ) as object;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    ajv.addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)));
    const validate = ajv.compile(schema);
    expect(validate(json.json), JSON.stringify(validate.errors)).toBe(true);
    expect(json.json.format).toBe("lore.notebook");
    expect(json.json.annotations).toHaveLength(4);
    expect(json.json.annotations.map((a: Json) => a.status).sort()).toEqual(["exact", "exact", "exact", "orphaned"]);
    expect(json.json.generated).toEqual([]);

    const res = await fetch(
      `http://127.0.0.1:${app.port()}/api/v1/annotations/export?format=markdown&bookId=${bookId}`,
      {
        headers: bob.headers,
      },
    );
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const mdText = await res.text();
    expect(mdText).toContain("> line 1 opens");
    expect(mdText).toContain("agree \\*strongly\\*");
    expect(mdText).toContain("### Needs repair (1)");
    expect(mdText).toContain("**Resume**");
    expect(mdText).toContain("## Generated items");

    const wa = await api(bob, "GET", `/api/v1/annotations/export?format=web-annotation&bookId=${bookId}`);
    expect(wa.json.type).toBe("AnnotationCollection");
    const items = wa.json.first.items as Json[];
    expect(items.map((i) => i.motivation).sort()).toEqual(["bookmarking", "commenting", "commenting", "highlighting"]);
    for (const i of items) {
      expect(i.type).toBe("Annotation");
      expect(i.target.selector[0].type).toBe("TextQuoteSelector");
      expect(i.target.selector[1].startSelector.conformsTo).toBe("urn:lore:locator:1");
    }
  });
});

describe("privacy, access loss and deletion (NOTE-37 to NOTE-41)", { tags: ["integration", "deterministic"] }, () => {
  it("keeps notes on a book the reader loses, counts them for deletes, logs no note text, and goes with the account", async () => {
    const carol = await seedUser(app.instance.db, t, "carol");
    const cc: Client = { app, headers: cookieFor(app, carol) };
    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v)[2]!;
    const secret = "a private thought nobody should see in logs";
    const r = await create(cc, carol, { bookId, kind: "note", noteText: secret, anchor: anchor(v, sub(p, "opens")) });
    expect(r.status).toBe("applied");
    // Delete warnings count the reader (LIB-38, LIB-39).
    expect(bookUsersWithData(app.instance.db, bookId).has(carol)).toBe(true);
    // The book is deleted: Carol keeps her note, with its quote, as "book unavailable".
    app.instance.db.prepare(`UPDATE books SET status = 'deleted' WHERE id = ?`).run(bookId);
    const l = await list(cc, bookId);
    expect(l.book.available).toBe(false);
    expect(l.book.title).toBeNull();
    expect(l.items[0].body.anchor.quote.exact).toBe("opens");
    expect(l.items[0].location).toBeNull();
    // She can still edit and export it.
    const [u] = await push(cc, carol, [
      {
        mutationId: uid("m"),
        type: "annotation",
        id: r.record.id,
        op: "update",
        baseRevision: 1,
        set: { noteText: "edited" },
      },
    ]);
    expect(u.status).toBe("applied");
    // Her anchor is not resolved against text she cannot open, and the job leaves it as it was.
    const [a] = await push(cc, carol, [
      {
        mutationId: uid("m"),
        type: "annotation",
        id: r.record.id,
        op: "update",
        baseRevision: 2,
        set: { anchor: anchor(v, sub(p, "opens")) },
      },
    ]);
    expect(a.reason).toBe("no-access");
    app.instance.db
      .prepare(`UPDATE sync_records SET body = json_set(body, '$.checkedVersion', 'old') WHERE id = ?`)
      .run(r.record.id);
    expect(app.annotations.reanchorBook(bookId)).toEqual({ exact: 0, moved: 0, fuzzy: 0, orphaned: 0 });
    app.annotations.reanchorAll();
    expect((await api(cc, "GET", `/api/v1/annotations/export?format=json`)).json.annotations).toHaveLength(1);
    expect((await list(cc, bookId)).items[0].body.checkedVersion).toBe("old");
    // Access returns: listing catches the skipped item up at once (NOTE-8).
    app.instance.db.prepare(`UPDATE books SET status = 'ready' WHERE id = ?`).run(bookId);
    const back = await list(cc, bookId);
    expect(back.book.available).toBe(true);
    expect(back.items[0].body.checkedVersion).toBe(v);
    app.instance.db.prepare(`UPDATE books SET status = 'deleted' WHERE id = ?`).run(bookId);
    expect(t.logs.lines.join("\n")).not.toContain(secret);
    // Account deletion removes every record (P4).
    app.instance.db.prepare(`DELETE FROM users WHERE id = ?`).run(carol);
    expect(app.instance.db.prepare(`SELECT COUNT(*) AS n FROM sync_records WHERE owner_id = ?`).get(carol)).toEqual({
      n: 0,
    });
  });

  it("keeps the losing note text in history on a conflict (NOTE-43)", async () => {
    const { bookId, v } = await newBook(alice);
    const p = blocks(bookId, v)[2]!;
    const r = await create(alice, aliceId, {
      bookId,
      kind: "note",
      noteText: "first",
      anchor: anchor(v, sub(p, "opens")),
    });
    const id = r.record.id as string;
    await push(alice, aliceId, [
      { mutationId: uid("m"), type: "annotation", id, op: "update", baseRevision: 1, set: { noteText: "phone" } },
    ]);
    const [c] = await push(alice, aliceId, [
      { mutationId: uid("m"), type: "annotation", id, op: "update", baseRevision: 1, set: { noteText: "laptop" } },
    ]);
    expect(c.status).toBe("conflict");
    const [w] = await push(alice, aliceId, [
      {
        mutationId: uid("m"),
        type: "annotation",
        id,
        op: "update",
        baseRevision: 2,
        rebasedFrom: 1,
        set: { noteText: "laptop" },
      },
    ]);
    const rec = w.record as Envelope;
    expect(rec.body?.["noteText"]).toBe("laptop");
    expect(rec.history?.map((h) => h.text)).toEqual(["phone"]);
  });
});

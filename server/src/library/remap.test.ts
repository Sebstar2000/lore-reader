// SPDX-License-Identifier: AGPL-3.0-only
// The remap suite (LIB acceptance 4; M04 done-when "the remap suite passes: reader points down, stamps
// up"). A synthetic book is re-imported with typical edits: a typo fix, a paragraph split, a merge, a
// moved section, a deleted passage, a duplicated paragraph and an ambiguous sentence. Seeded anchors must
// get their expected status, none may attach to an ambiguous match, no reader point may move later and
// no stamp earlier. A structure-only change (a role) keeps every block id, so everything is exact.
import type { Locator, TextRange } from "@lore/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, upload } from "../testing/library.ts";
import { buildEpub, type TestChapter } from "../testing/zip.ts";
import { type Anchor, type AnchorStatus, buildRemapTable, remapAnchors } from "./remap.ts";

const WORDS = (
  "amber basalt cinder drift ember flint garnet harrow ivory jasper kestrel lantern meadow nettle orchard " +
  "pewter quarry rampart saddle thistle umber valley willow yarrow zephyr anchor bramble copper dapple " +
  "eider fennel gorse hazel inlet juniper kelp linden marrow nimbus osier plover quince russet sorrel tansy"
).split(" ");

/** A distinctive paragraph from a fixed seed: no two in the book are near each other. */
function para(ch: number, i: number): string {
  let x = (ch * 7919 + i * 104729) >>> 0;
  const w = (): string => {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return WORDS[x % WORDS.length]!;
  };
  const sentence = (): string => {
    const words = Array.from({ length: 8 }, w);
    return words[0]![0]!.toUpperCase() + words[0]!.slice(1) + " " + words.slice(1).join(" ") + ".";
  };
  return `Chapter ${ch} paragraph ${i} begins here. ${sentence()} ${sentence()} It ends at mile ${ch * 100 + i}.`;
}

type Chapters = Record<string, string[]>;

function base(): Chapters {
  const c: Chapters = {};
  for (let ch = 1; ch <= 8; ch++) c[`c${ch}`] = [1, 2, 3, 4].map((i) => para(ch, i));
  c["c7"]![1] = "Yes.";
  c["c8"]![2] = "In the square the bell rang twice, and everyone looked up from the market stalls.";
  return c;
}

function edited(): Chapters {
  const c = base();
  c["c2"]![1] = c["c2"]![1]!.replace(" mile ", " mlie "); // typo
  const [a, b] = c["c3"]![0]!.split(" here. ");
  c["c3"]!.splice(0, 1, `${a} here.`, b!); // split
  c["c4"]!.splice(0, 2, `${c["c4"]![0]} ${c["c4"]![1]}`); // merge
  c["c6"]!.splice(2, 1); // delete
  c["c7"]!.splice(0, 0, "Yes."); // an identical paragraph inserted before the original
  c["c8"]![2] = "Later, by the river, the bell rang; at dusk the bell rang.";
  // A short phrase from the deleted paragraph reappears once, in a different context.
  c["c8"]!.push("Far away it ends at mile 603, or so the carters said.");
  return c;
}

function epub(c: Chapters, order: string[], identifier: string): Buffer {
  const chapters: TestChapter[] = order.map((id) => ({
    id,
    title: `Chapter ${id.slice(1)}`,
    body: `<h1>Chapter ${id.slice(1)}</h1>${c[id]!.map((p) => `<p>${p}</p>`).join("")}`,
  }));
  return buildEpub({ identifier, chapters });
}

let t: TestEnv;
let app: App;
let me: Client;

beforeAll(async () => {
  t = testEnv({ LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000", LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000" });
  app = await startTestApp(t);
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  me = { app, headers: cookieFor(app, adminId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

function blocksOf(bookId: string, version: string): { id: string; seq: number; sectionId: string; text: string }[] {
  return app.text.versionText(bookId, version).blocks;
}

describe("remap (LIB-44, LIB-45, LIB-I5)", { tags: ["integration", "deterministic"] }, () => {
  it("classifies every seeded anchor and never moves points the wrong way", async () => {
    const order1 = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"];
    const order2 = ["c1", "c2", "c3", "c4", "c6", "c5", "c7", "c8"]; // c5 moved after c6
    const v1 = await importBook(me, epub(base(), order1, "urn:lore-test:remap"), "remap.epub");
    const bookId = v1.result!.bookId;
    const from = v1.result!.contentVersion;
    const old = blocksOf(bookId, from);
    const find = (text: string): (typeof old)[number] => old.find((b) => b.text.includes(text))!;
    const range = (b: (typeof old)[number], start: number, end: number): TextRange => ({
      start: { blockId: b.id, offset: start },
      end: { blockId: b.id, offset: end },
    });
    const whole = (b: (typeof old)[number]): TextRange => range(b, 0, b.text.length);
    const sub = (b: (typeof old)[number], s: string): TextRange =>
      range(b, b.text.indexOf(s), b.text.indexOf(s) + s.length);

    const c1p2 = find("Chapter 1 paragraph 2");
    const c2p2 = find("Chapter 2 paragraph 2");
    const c3p1 = find("Chapter 3 paragraph 1");
    const c4p2 = find("Chapter 4 paragraph 2");
    const c5p3 = find("Chapter 5 paragraph 3");
    const c6p3 = find("Chapter 6 paragraph 3");
    const yes = old.find((b) => b.text === "Yes.")!;
    const bell = find("the bell rang twice");
    const c3p2 = find("Chapter 3 paragraph 2");
    const c2p1 = find("Chapter 2 paragraph 1");
    const headingOf = (ch: number): (typeof old)[number] => old.find((b) => b.text === `Chapter ${ch}`)!;
    const cases: { name: string; range: TextRange; expect: AnchorStatus }[] = [
      { name: "unchanged paragraph", range: whole(c1p2), expect: "exact" },
      { name: "paragraph with a typo fixed", range: whole(c2p2), expect: "fuzzy" },
      {
        name: "sentence untouched by the typo",
        range: sub(c2p2, "Chapter 2 paragraph 2 begins here."),
        expect: "moved",
      },
      {
        name: "sentence of a split paragraph",
        range: sub(c3p1, "Chapter 3 paragraph 1 begins here."),
        expect: "moved",
      },
      {
        name: "range across the split",
        range: sub(c3p1, "here. " + c3p1.text.split(" here. ")[1]!.slice(0, 12)),
        expect: "fuzzy",
      },
      { name: "paragraph merged into the one before", range: whole(c4p2), expect: "moved" },
      { name: "paragraph in a moved chapter", range: whole(c5p3), expect: "exact" },
      { name: "deleted paragraph", range: whole(c6p3), expect: "orphaned" },
      { name: "paragraph after an inserted identical one", range: whole(yes), expect: "moved" },
      { name: "sentence that is now ambiguous", range: sub(bell, "the bell rang"), expect: "orphaned" },
      {
        name: "range across two unchanged blocks",
        range: {
          start: { blockId: c3p2.id, offset: 0 },
          end: { blockId: find("Chapter 3 paragraph 3").id, offset: 10 },
        },
        expect: "exact",
      },
      { name: "paragraph next to an edit", range: whole(c2p1), expect: "exact" },
      {
        name: "short phrase found once elsewhere, context differs",
        range: sub(c6p3, "ends at mile 603"),
        expect: "orphaned",
      },
      {
        name: "range across a section boundary, unchanged",
        range: {
          start: { blockId: find("Chapter 1 paragraph 4").id, offset: 20 },
          end: { blockId: headingOf(2).id, offset: 9 },
        },
        expect: "exact",
      },
      {
        name: "range across a section boundary into a merged paragraph",
        range: {
          start: { blockId: find("Chapter 3 paragraph 4").id, offset: 20 },
          end: { blockId: find("Chapter 4 paragraph 1").id, offset: 21 },
        },
        expect: "moved",
      },
    ];
    const anchors: Anchor[] = cases.map((c) => ({
      range: c.range,
      selector: app.text.makeSelector(bookId, c.range, from),
    }));

    // Re-import with the edits: the preview predicts outcomes, confirmation switches the version.
    const up = await upload(me, epub(edited(), order2, "urn:lore-test:remap"), "remap-2.epub", {
      targetBookId: bookId,
    });
    expect(up.json.status).toBe("awaiting-confirmation");
    expect(up.json.report.reimport.fromVersion).toBe(from);
    expect(up.json.report.reimport.blocks.removed).toBeGreaterThan(0);
    const done = await api(me, "POST", `/api/v1/imports/${up.json.id}/confirm`, { revision: up.json.report.revision });
    expect(done.status).toBe(200);
    const to = done.json.result.contentVersion as string;
    expect(to).not.toBe(from);
    expect((await api(me, "GET", `/api/v1/books/${bookId}`)).json.contentVersion).toBe(to);
    // The old version stays readable (LIB-46).
    expect((await api(me, "GET", `/api/v1/books/${bookId}/text?version=${from}`)).status).toBe(200);

    const results = app.text.remap(bookId, from, to, anchors);
    const got = cases.map((c, i) => `${c.name}: ${results[i]!.status}`);
    expect(got).toEqual(cases.map((c) => `${c.name}: ${c.expect}`));
    // Never attached to an ambiguous match; every attached range holds text like the anchor's.
    results.forEach((r, i) => {
      if (r.status === "orphaned") expect(r.range).toBeUndefined();
      else {
        const text = app.text.textOf(bookId, r.range!, to);
        if (r.status === "fuzzy") expect(r.score).toBeGreaterThanOrEqual(0.85);
        else expect(text).toBe(anchors[i]!.selector.exact);
      }
    });
    const moved = results[cases.findIndex((c) => c.name.startsWith("paragraph after an inserted"))]!;
    const neu = blocksOf(bookId, to);
    const yeses = neu.filter((b) => b.text === "Yes.");
    expect(yeses).toHaveLength(2);
    expect(moved.range!.start.blockId).toBe(yeses[1]!.id);

    // Reader points round down, stamps round up, over every block and three offsets each.
    const oldIndex = new Map(old.map((b, i) => [b.id, i]));
    const oldPoint = (l: Locator): number => oldIndex.get(l.blockId)! * 100_000 + l.offset;
    const survives = new Set(neu.map((b) => b.id));
    let rounded = 0;
    for (const b of old) {
      for (const offset of [0, Math.floor(b.text.length / 2), b.text.length]) {
        const p = { seq: b.seq, offset };
        const origin = oldPoint({ blockId: b.id, offset });
        const down = app.text.remapPoint(bookId, from, to, p, "down")!;
        expect(down).toBeDefined();
        // Every surviving block before the new point was before the old point.
        for (const x of neu) {
          if (x.seq > down.seq) break;
          if (!survives.has(x.id) || !oldIndex.has(x.id)) continue;
          const end = x.seq === down.seq ? down.offset : x.text.length;
          expect(oldPoint({ blockId: x.id, offset: Math.min(end, x.text.length) }) <= origin || end === 0).toBe(true);
        }
        const up = app.text.remapLocator(bookId, from, to, { blockId: b.id, offset }, "up");
        if (!survives.has(b.id)) rounded++;
        if (up && oldIndex.has(up.blockId) && up.blockId !== b.id) {
          expect(oldPoint(up)).toBeGreaterThanOrEqual(origin);
        }
        if (survives.has(b.id)) expect(up).toEqual({ blockId: b.id, offset });
      }
    }
    expect(rounded).toBeGreaterThan(0);
  });

  it("carries everything forward unchanged through a structure-only change (LIB-41, LD3)", async () => {
    const c = base();
    const v1 = await importBook(me, epub(c, ["c1", "c2", "c3"], "urn:lore-test:structure"), "structure.epub");
    const bookId = v1.result!.bookId;
    const from = v1.result!.contentVersion;
    const manifest = (await api(me, "GET", `/api/v1/books/${bookId}/text`)).json;
    const re = await api(me, "POST", `/api/v1/books/${bookId}/reconvert`, {});
    expect(re.status).toBe(202);
    await app.imports.idle();
    const rec = (await api(me, "GET", `/api/v1/imports/${re.json.id}`)).json;
    expect(rec.report.contentVersion).toBe(from); // same source, same choices: same version
    const key = rec.report.sections[0].key;
    const edit = await api(me, "POST", `/api/v1/imports/${re.json.id}/preflight`, {
      revision: 1,
      edits: { sections: { [key]: { role: "front" } } },
    });
    const done = await api(me, "POST", `/api/v1/imports/${re.json.id}/confirm`, {
      revision: edit.json.report.revision,
    });
    const to = done.json.result.contentVersion;
    expect(to).not.toBe(from);
    const old = blocksOf(bookId, from);
    const neu = blocksOf(bookId, to);
    expect(neu.map((b) => b.id)).toEqual(old.map((b) => b.id));
    const after = (await api(me, "GET", `/api/v1/books/${bookId}/text`)).json;
    expect(after.sections.map((s: { id: string }) => s.id)).toEqual(manifest.sections.map((s: { id: string }) => s.id));
    expect(after.sections[0].role).toBe("front");
    for (const b of old) {
      expect(app.text.remapLocator(bookId, from, to, { blockId: b.id, offset: 1 }, "up")).toEqual({
        blockId: b.id,
        offset: 1,
      });
    }
    // Apparatus never moves the boundary (B6): a point in the now-front section rounds down.
    const firstCounting = after.sections.find((s: { counts: boolean }) => s.counts);
    expect(app.text.toPoint(bookId, { blockId: old[1]!.id, offset: 3 }, to)).toEqual({
      seq: firstCounting.firstSeq,
      offset: 0,
    });
  });
});

describe("the cost of remapping", { tags: ["unit"] }, () => {
  it("gives up on fuzzy matching once its work is spent, rather than holding the server", () => {
    const letters = (n: number): string => ((n * 48_271) % 2_147_483_647).toString(36);
    const words = (seed: number): string =>
      Array.from({ length: 100 }, (_, i) => letters(seed * 1000 + i + 1)).join(" ");
    const version = (id: string, texts: string[]) => ({
      version: id,
      blocks: texts.map((text, seq) => ({ id: `${id}-${seq}`, seq, sectionId: "s", text })),
    });
    const texts = Array.from({ length: 20 }, (_, i) => words(i));
    const from = version("a", texts);
    const to = version(
      "b",
      texts.map((t) => t.slice(0, 30) + "~" + t.slice(31)),
    );
    const anchors: Anchor[] = from.blocks.map((b) => ({
      range: { start: { blockId: b.id, offset: 0 }, end: { blockId: b.id, offset: 60 } },
      selector: { exact: b.text.slice(0, 60) },
    }));
    const table = buildRemapTable(from, to);
    expect(remapAnchors([table], to, anchors).some((r) => r.status === "fuzzy")).toBe(true);
    const work = { left: 0 };
    expect(remapAnchors([table], to, anchors, { work }).every((r) => r.status !== "fuzzy")).toBe(true);
    expect(work.left).toBe(0);
  });
});

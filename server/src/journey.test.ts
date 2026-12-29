// SPDX-License-Identifier: AGPL-3.0-only
// Cross-milestone journey: the seams between the library (M05), the searchable tier (M10), the Gutenberg
// importer (M20), reading state (M08), annotations (M09), the boundary (M12), context assembly (M13),
// conversations (M14) and ingestion (M15), exercised through the API on one instance.
// Each milestone tests its own area; this file checks that they act on each other as one system.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bookUsersWithData } from "./access/books.ts";
import type { App } from "./app.ts";
import { chatModel, FakeAdapter } from "./testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "./testing/harness.ts";
import { fakeSource, importerEnv } from "./testing/importers.ts";
import { demoChapters, demoEpub, demoNarrative, demoResponder } from "./testing/ingestion.ts";
import { api, type Client, importBook, type Json, upload, readingBasis } from "./testing/library.ts";
import { buildEpub } from "./testing/zip.ts";
import type { Assembly } from "./context/assemble.ts";
import { recipes } from "./context/recipes.ts";

const WORDS = "amber basalt cinder drift ember flint garnet harrow ivory jasper kestrel lantern meadow nettle".split(
  " ",
);
function para(ch: number, i: number): string {
  const w = (k: number): string => WORDS[(ch * 31 + i * 7 + k * 3) % WORDS.length]!;
  // One invented name, first met in part 3: a future term for a reader in part 2 (M12).
  const name = ch === 3 && i === 2 ? " They met Halvorine there, and Halvorine waved." : "";
  return `Part ${ch} line ${i} opens. ${Array.from({ length: 24 }, (_, k) => w(k)).join(" ")}. It closes at stone ${ch * 100 + i}.${name}`;
}
type Chapters = string[][];
const base = (): Chapters => [1, 2, 3].map((ch) => [1, 2, 3, 4, 5].map((i) => para(ch, i)));
const epub = (c: Chapters): Buffer =>
  buildEpub({
    identifier: "urn:lore-test:journey",
    title: "Journey Book",
    chapters: c.map((ps, i) => ({
      id: `c${i + 1}`,
      title: `Part ${i + 1}`,
      body: `<h1>Part ${i + 1}</h1>${ps.map((p) => `<p>${p}</p>`).join("")}`,
    })),
  });

let t: TestEnv;
let app: App;
let admin: Client;
let member: Client;
let adminId: string;
let memberId: string;
let n = 0;
const fake = new FakeAdapter();
const model = demoResponder();
const uid = (p: string): string => `${p}${String(++n).padStart(8, "0")}`;

beforeAll(async () => {
  t = testEnv({
    ...importerEnv,
    LORE_INGESTION__AUTO_TIER: "searchable",
    // As for a book too long to send whole, so its passages are searched for.
    LORE_CONVERSATION__WHOLE_TEXT: "0",
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000",
  });
  const source = fakeSource();
  fake.respond = model.respond;
  app = await startTestApp(t, {
    importerTransport: source.transport,
    importerSleep: () => Promise.resolve(),
    facets: [demoNarrative],
    ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} },
  });
  const db = app.instance.db;
  adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  memberId = await seedUser(db, t, "member");
  admin = { app, headers: cookieFor(app, adminId) };
  member = { app, headers: cookieFor(app, memberId) };
  // A free embedding binding, so books become searchable with no approval.
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.catalogue.put(
    chatModel("fake:embed-r1", {
      roles: ["embed"],
      prices: { input: 0, output: 0 },
      embedding: { dimensions: 8, normalisation: "l2", revision: "r1", maxInputTokens: 512 },
    }),
  );
  app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed-r1" }, null);
  // A paid extraction model (M15): knowledge runs wait for an admin's approval.
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a"));
  for (const role of ["extract", "judge"] as const)
    app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await app.importers.idle();
    await app.imports.idle();
    await new Promise((r) => setImmediate(r));
    await app.passages.idle();
    await app.ingestion.runner.idle();
  }
}

const blocks = (bookId: string, v: string): { id: string; text: string }[] => app.text.versionText(bookId, v).blocks;
const tier = async (c: Client, bookId: string): Promise<string> =>
  (await api(c, "GET", `/api/v1/books/${bookId}`)).json.capability.tier;
/** Assemble a book-voice context for the member at their stored reading state (M13). */
const assembleFor = async (bookId: string, question: string): Promise<Assembly> =>
  app.engine.assemble({
    voice: { id: `book:${bookId}`, identity: "book", stance: "default", persona: { snapshots: [], facts: [] } },
    rules: { text: "Answer from the numbered passages.", templates: [] },
    boundary: app.boundary.resolve(memberId, { bookIds: [bookId] }, "follow"),
    question,
    recipe: recipes.chat,
  });
const listed = async (c: Client, q: string): Promise<string[]> =>
  ((await api(c, "GET", `/api/v1/books?${q}`)).json.items as Json[]).map((b) => b.id);

describe("cross-milestone journey", { tags: ["integration"] }, () => {
  let pgBook: string;
  let book: string;
  let v1: string;
  let noteId: string;
  let convId: string;

  it("M20 -> M05 -> M10: a Gutenberg import lands on the shelf with provenance and becomes searchable", async () => {
    expect((await api(admin, "PUT", "/api/v1/admin/importers/gutenberg", { enabled: true })).status).toBe(200);
    expect((await api(admin, "POST", "/api/v1/admin/importers/gutenberg/refresh")).status).toBe(202);
    await settle();
    const job = await api(member, "POST", "/api/v1/importers/gutenberg/jobs", {
      sourceBookId: "43",
      visibility: "library",
    });
    expect(job.status, JSON.stringify(job.json)).toBe(202);
    await settle();
    const j = (await api(member, "GET", `/api/v1/importer-jobs/${job.json.id}`)).json;
    const rec = (await api(member, "GET", `/api/v1/imports/${j.importId}`)).json;
    if (rec.status === "awaiting-confirmation") {
      const c = await api(member, "POST", `/api/v1/imports/${rec.id}/confirm`, { revision: rec.report.revision });
      expect(c.status, JSON.stringify(c.json)).toBe(200);
    }
    await settle();
    pgBook = (await api(member, "GET", `/api/v1/imports/${j.importId}`)).json.result.bookId;
    const view = (await api(member, "GET", `/api/v1/books/${pgBook}`)).json;
    expect(view.rights).toMatchObject({ label: "public-domain" });
    expect(JSON.stringify(view)).toContain("43");
    expect(await listed(member, "")).toContain(pgBook);
    // The searchable tier (M10) is reached...
    expect(app.passages.capability(pgBook).tier).toBe("searchable");
    expect((await api(member, "GET", `/api/v1/books/${pgBook}/capability`)).json.tier).toBe("searchable");
  });

  it("M05 x M10: the library view and its tier filter report the searchable tier", async () => {
    expect(await tier(member, pgBook)).toBe("searchable");
    expect(await listed(member, "tier=searchable")).toContain(pgBook);
    expect(await listed(member, "tier=readable")).not.toContain(pgBook);
  });

  it("M08 on an imported book: reading moves the library's reading filter and the book's progress", async () => {
    const r = await importBook(member, epub(base()), "journey.epub");
    book = r.result!.bookId;
    v1 = r.result!.contentVersion;
    await settle();
    const b = blocks(book, v1).filter((x) => x.text.startsWith("Part "));
    expect(await listed(member, "reading=not-started")).toContain(book);
    const m = await api(member, "POST", `/api/v1/books/${book}/reading/mark-read`, {
      expectedOwner: memberId,
      basis: await readingBasis(member, memberId, book),
      contentVersion: v1,
      locator: { blockId: b[6]!.id, offset: 0 },
    });
    expect(m.status, JSON.stringify(m.json)).toBe(200);
    expect(await listed(member, "reading=reading")).toContain(book);
    // The book view carries the caller's own progress for cards and the "continue reading" row (WEB-13, WEB-14).
    const mine = (await api(member, "GET", `/api/v1/books/${book}`)).json;
    expect(mine.progress.percent).toBeGreaterThan(0);
    expect((await api(admin, "GET", `/api/v1/books/${book}`)).json.progress).toBeNull();
    expect((await listed(member, "sort=read"))[0]).toBe(book);
    expect(await listed(admin, "reading=reading")).not.toContain(book);
  });

  it("M12 x M08 x M10: the boundary follows reading state and bounds passage search and terms", async () => {
    const r = await api(member, "GET", `/api/v1/books/${book}/boundary`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.books[0]).toMatchObject({ kind: "point", policy: "progressive", contentVersion: v1 });
    const b = app.boundary.resolve(memberId, { bookIds: [book] }, "follow");
    const point = b.books[0]!.point!;
    // The term index was built from the book's text when it became ready (M05 event -> M12).
    expect(app.bounded.futureTerms(b).terms.map((x) => x.term)).toContain("Halvorine");
    expect(app.bounded.futureTerms(app.boundary.resolve(memberId, { bookIds: [book] }, "whole")).terms).toEqual([]);
    // Passage search (M10) through the bounded layer returns only passages wholly before the point.
    const hits = await app.bounded.searchPassages(b, "stone kestrel lantern", 20);
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.endSeq).toBeLessThan(point.seq + (point.offset > 0 ? 1 : 0));
    const all = await app.bounded.searchPassages(
      app.boundary.resolve(memberId, { bookIds: [book] }, "whole"),
      "stone kestrel lantern",
      20,
    );
    expect(all.length).toBeGreaterThan(hits.length);
    // Someone who has not read it is not started, and the admin cannot see a reader's boundary.
    expect((await api(admin, "GET", `/api/v1/books/${book}/boundary`)).json.books[0].label).toBe("Not started yet");
  });

  it("M13 x M12 x M10: the context engine grounds on vector and lexical hits inside the boundary, and keeps traces", async () => {
    const a = await assembleFor(book, "What happened at the kestrel stone?");
    const point = app.boundary.resolve(memberId, { bookIds: [book] }, "follow").books[0]!.point!;
    const input = a.parts.map((p) => p.text).join("\n");
    expect(input).not.toContain("Halvorine");
    expect(a.excerpts.length).toBeGreaterThan(0);
    for (const c of a.citationMap) {
      expect(c.contentVersion).toBe(v1);
      expect(c.end.seq).toBeLessThanOrEqual(point.seq);
    }
    const sources = a.trace.layers[3]!.items.flatMap((i) => i.sources ?? []);
    expect(sources).toContain("vector");
    expect(sources).toContain("lexical");
    expect(a.trace.degraded).toEqual([]);
    // A kept trace: metadata for the owner and the admin; full text only once the owner turns tracing on.
    const id = app.traces.save(memberId, a);
    const own = await api(member, "GET", `/api/v1/context-traces/${id}`);
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ input: null, fullTextKept: false, trace: { inputHash: a.trace.inputHash } });
    expect(JSON.stringify(own.json.trace)).not.toContain("kestrel");
    const pref = await api(member, "POST", "/api/v1/sync/push", {
      expectedOwner: memberId,
      mutations: [
        {
          mutationId: uid("m"),
          type: "preferences",
          id: uid("p"),
          op: "create",
          set: { scope: "user", bookId: null, contextTracing: true },
        },
      ],
    });
    expect(pref.json.results[0].status, JSON.stringify(pref.json)).toBe("applied");
    const kept = app.traces.save(memberId, a);
    expect((await api(member, "GET", `/api/v1/context-traces/${kept}`)).json.input).toHaveLength(a.parts.length);
    const asAdmin = await api(admin, "GET", `/api/v1/context-traces/${kept}`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.json).toMatchObject({ input: null, fullTextKept: true });
    // The admin dry run runs the same engine at a chosen place, without a chat model.
    const first = blocks(pgBook, app.passages.capability(pgBook).contentVersion!)[3]!;
    const dry = await api(admin, "POST", "/api/v1/admin/context/dry-run", {
      bookId: pgBook,
      question: "What happens first?",
      position: { seq: 3, offset: Math.min(10, first.text.length) },
    });
    expect(dry.status, JSON.stringify(dry.json)).toBe(200);
    expect(dry.json.breakdown).toContain("layer 4 grounding");
    expect((await api(member, "POST", "/api/v1/admin/context/dry-run", { bookId: pgBook, question: "x" })).status).toBe(
      403,
    );
  });

  it("M14 x M13 x M12: the book voice answers with citations inside the boundary", async () => {
    // A chat model for conversations; the scripted model quotes the first passage it is given.
    const p = app.ai.providers.list()[0]!;
    app.ai.providers.bind({ role: "chat", providerId: p.id, modelId: "fake:chat-a" }, null);
    const prev = fake.respond!;
    fake.respond = (req) => {
      if (!req.parts.some((x) => x.kind === "system" && x.text.includes("AI simulation"))) return prev(req);
      const ctx = req.parts
        .filter((x) => x.kind === "context")
        .map((x) => x.text)
        .join("\n");
      // A passage with some words in it: a bare heading is too short to find again after a re-import.
      const m = /^\[(\d+)\](?: \([^)]*\))? (.{20,})$/m.exec(ctx);
      return { text: m ? `It says "${m[2]!.split(" ").slice(0, 5).join(" ")}" [${m[1]}].` : "Not yet." };
    };
    convId = uid("conv");
    const c = await api(member, "POST", "/api/v1/conversations", {
      id: convId,
      bookIds: [book],
      participants: [{ voiceId: `book:${book}` }],
    });
    expect(c.status, JSON.stringify(c.json)).toBe(201);
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${convId}/turns`, {
      method: "POST",
      headers: { ...member.headers, "content-type": "application/json" },
      body: JSON.stringify({
        clientTurnId: uid("turn"),
        text: "What happened at the kestrel stone?",
      }),
    });
    const stream = await res.text();
    expect(res.status).toBe(200);
    expect(stream).toContain("event: citation");
    expect(stream).not.toContain("Halvorine");
    const tr = (await api(member, "GET", `/api/v1/conversations/${convId}`)).json;
    const reply = tr.turns[1];
    expect(reply).toMatchObject({ status: "complete", collapsed: false });
    expect(reply.labels[0].kind).toBe("quotation-verified");
    const point = app.boundary.resolve(memberId, { bookIds: [book] }, "follow").books[0]!.point!;
    for (const ct of app.conversationStore.turn(reply.id)!.citations) {
      expect(ct.contentVersion).toBe(v1);
      expect(ct.end.seq).toBeLessThanOrEqual(point.seq);
    }
    fake.respond = prev;
  });

  it("M09 on the same book: a note is anchored, listed and exported", async () => {
    const p = blocks(book, v1).find((x) => x.text.startsWith("Part 2 line 2"))!;
    const i = p.text.indexOf("line 2 opens");
    const r = await api(member, "POST", "/api/v1/sync/push", {
      expectedOwner: memberId,
      mutations: [
        {
          mutationId: uid("m"),
          type: "annotation",
          id: (noteId = uid("a")),
          op: "create",
          set: {
            bookId: book,
            kind: "highlight",
            colour: "yellow",
            noteText: "journey note",
            anchor: {
              contentVersion: v1,
              range: { start: { blockId: p.id, offset: i }, end: { blockId: p.id, offset: i + 12 } },
              quote: { exact: "" },
            },
          },
        },
      ],
    });
    expect(r.json.results[0].status, JSON.stringify(r.json)).toBe("applied");
    const ex = await api(member, "GET", `/api/v1/annotations/export?format=json&bookId=${book}`);
    expect(ex.status).toBe(200);
    expect(JSON.stringify(ex.json)).toContain("journey note");
    // Another reader's data blocks a member's delete of the book (LIB-38 counts M08 and M09 records).
    const lib = (await api(member, "GET", `/api/v1/books/${book}`)).json;
    expect(lib.permissions.delete).toBe(true);
  });

  it("re-import (M04/M05) re-anchors notes (M09), remaps reading state (M08) and re-indexes passages (M10)", async () => {
    const c = base();
    c[0]!.unshift("A new opening paragraph, added in this edition only.");
    const up = await upload(member, epub(c), "journey-2.epub", { targetBookId: book });
    expect(up.json.status).toBe("awaiting-confirmation");
    const done = await api(member, "POST", `/api/v1/imports/${up.json.id}/confirm`, {
      revision: up.json.report.revision,
    });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    const v2 = done.json.result.contentVersion as string;
    expect(v2).not.toBe(v1);
    await settle();
    const notes = (await api(member, "GET", `/api/v1/annotations?bookId=${book}`)).json;
    const note = (notes.items as Json[]).find((x) => x.id === noteId);
    expect(note.body.status).toBe("exact");
    expect(note.body.anchor.contentVersion).toBe(v2);
    const rs = (await api(member, "GET", `/api/v1/books/${book}/reading?expectedOwner=${memberId}`)).json;
    expect(rs.body.contentVersion).toBe(v2);
    expect(rs.body.frontier).not.toBeNull();
    expect(app.passages.status(book)).toMatchObject({ state: "ready", active: { contentVersion: v2 } });
    expect((await app.passages.searchUnbounded(book, "kestrel lantern")).status).toBe("ok");
    // M12: the boundary moves to the new version with the remapped state, and the new text is indexed.
    expect((await api(member, "GET", `/api/v1/books/${book}/boundary`)).json.books[0].contentVersion).toBe(v2);
    const built = app.instance.db
      .prepare(`SELECT COUNT(*) AS n FROM term_index_builds WHERE book_id = ? AND content_version = ?`)
      .get(book, v2) as { n: number };
    expect(built.n).toBe(1);
    expect(
      app.bounded.futureTerms(app.boundary.resolve(memberId, { bookIds: [book] }, "follow")).terms.map((x) => x.term),
    ).toContain("Halvorine");
    // M13: the engine grounds on the new version only, and still inside the remapped boundary.
    const a = await assembleFor(book, "What happened at the kestrel stone?");
    expect(a.trace.boundary.books[0]!.contentVersion).toBe(v2);
    for (const c of a.citationMap) expect(c.contentVersion).toBe(v2);
    expect(a.parts.map((p) => p.text).join("\n")).not.toContain("Halvorine");
    expect(a.trace.layers[3]!.items.flatMap((i) => i.sources ?? [])).toContain("vector");
    // M14: stored turns follow the new version (stamps round up), so they stay in history and in view.
    await new Promise((r) => setImmediate(r));
    for (const turn of app.conversationStore.turns(convId)) {
      expect(turn.boundaryAt[0]!.contentVersion).toBe(v2);
      for (const ct of turn.citations) expect(ct.contentVersion, JSON.stringify(turn.citations)).toBe(v2);
    }
    const tr = (await api(member, "GET", `/api/v1/conversations/${convId}`)).json;
    expect(tr.turns.map((x: Json) => x.collapsed)).toEqual([false, false]);
    expect(tr.turns[1].citations[0].range).not.toBeNull();
    // And the next turn's context still carries the earlier exchange as history (BND-33).
    const next = await app.engine.assemble({
      voice: { id: `book:${book}`, identity: "book", stance: "default", persona: { snapshots: [], facts: [] } },
      rules: { text: "Answer from the numbered passages.", templates: [] },
      boundary: app.boundary.resolve(memberId, { bookIds: [book] }, "follow"),
      question: "And after that?",
      conversationId: convId,
      recipe: recipes.chat,
    });
    expect(next.parts.map((p) => p.text).join("\n")).toContain("What happened at the kestrel stone?");
  });

  it("deleting the book keeps notes listed and leaves no searchable text behind (M05 x M09 x M10)", async () => {
    const del = await api(member, "DELETE", `/api/v1/books/${book}`);
    expect(del.status, JSON.stringify(del.json)).toBeLessThan(300);
    const notes = (await api(member, "GET", `/api/v1/annotations?bookId=${book}`)).json;
    expect((notes.items as Json[]).map((x) => x.id)).toContain(noteId);
    expect((await api(member, "GET", `/api/v1/books/${book}/reading?expectedOwner=${memberId}`)).status).toBe(404);
    expect((await app.passages.searchUnbounded(book, "kestrel lantern")).status).not.toBe("ok");
    const vectors = app.instance.db
      .prepare(`SELECT COUNT(*) AS n FROM passage_vectors WHERE book_id = ?`)
      .get(book) as { n: number };
    expect(vectors.n).toBe(0);
    // M12: no boundary for a deleted book, and its term index is gone.
    expect((await api(member, "GET", `/api/v1/books/${book}/boundary`)).status).toBe(404);
    const terms = app.instance.db.prepare(`SELECT COUNT(*) AS n FROM term_index WHERE book_id = ?`).get(book) as {
      n: number;
    };
    expect(terms.n).toBe(0);
    // M14: its conversations stay as the reader's data (LIB-39, P3, P4): no answer can be grounded on it
    // any more, their passages are orphaned, the export keeps them without the book's text, and the
    // reader still counts as having data on the book.
    expect((await api(member, "GET", `/api/v1/conversations/${convId}`)).status).toBe(404);
    const kept = app.conversationStore.turns(convId);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.flatMap((x) => x.citations).every((c) => c.orphaned)).toBe(true);
    const exported = await api(member, "GET", `/api/v1/conversations/${convId}/export?format=json`);
    expect(exported.status).toBe(200);
    expect(exported.json.turns.length).toBe(kept.length);
    expect(exported.json.turns.flatMap((x: Json) => x.citations).every((c: Json) => c.text === "")).toBe(true);
    expect(bookUsersWithData(app.instance.db, book).has(memberId)).toBe(true);
    // M13: no context for a deleted book, and its traces (which may hold its text) are gone.
    await expect(assembleFor(book, "anything")).rejects.toThrow();
    const traces = app.instance.db
      .prepare(`SELECT COUNT(*) AS n FROM context_trace_books WHERE book_id = ?`)
      .get(book) as { n: number };
    expect(traces.n).toBe(0);
    expect(app.instance.db.prepare(`SELECT COUNT(*) AS n FROM context_traces`).get()).toMatchObject({ n: 0 });
  });
});

describe("knowledge across the journey (M15 x M04 x M08 x M12)", { tags: ["integration"] }, () => {
  let story: string;
  let v1: string;
  const names = (): string[] =>
    app.bounded
      .entities(app.boundary.resolve(memberId, { bookIds: [story] }, "follow"))
      .map((e) => e.item.name)
      .sort();
  const body = (bookId: string): { id: string; text: string }[] => {
    const v = app.text.view(bookId);
    return v.blocks.filter((b) => v.counts(b.seq) && b.type === "paragraph");
  };

  it("an admin approves a run; the reader sees only what they have read, through the bounded layer", async () => {
    const rec = await importBook(member, demoEpub(), "voyage.epub", { visibility: "library" });
    story = rec.result!.bookId;
    v1 = rec.result!.contentVersion;
    await settle();
    // The automatic tier is searchable: the paid knowledge run waits for an admin.
    expect((await api(member, "GET", `/api/v1/books/${story}/capability`)).json).toMatchObject({
      tier: "searchable",
      facets: { narrative: { state: "pending", reason: "auto-tier" } },
    });
    const plan = await api(admin, "POST", `/api/v1/admin/books/${story}/ingestion/narrative/plan`, {});
    expect(plan.json.state).toBe("estimated");
    const ok = await api(admin, "POST", `/api/v1/admin/ingestion/jobs/${plan.json.id}/approve`, {});
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    await settle();
    expect((await api(member, "GET", `/api/v1/books/${story}/capability`)).json.tier).toBe("full");
    // The run was charged to the approving admin (ING-12).
    const recs = app.ai.records.list({ purpose: "extraction" });
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.every((r) => r.payerUserId === adminId)).toBe(true);
    // Reading the first chapter (M08) moves the boundary (M12), and with it the knowledge served.
    const b = body(story);
    expect(names()).toEqual([]);
    const s = (await api(member, "GET", `/api/v1/books/${story}/reading?expectedOwner=${memberId}`)).json;
    const to = { blockId: b[4]!.id, offset: b[4]!.text.length };
    const r = await api(member, "POST", `/api/v1/books/${story}/reading/reports`, {
      expectedOwner: memberId,
      basis: await readingBasis(member, memberId, story),
      contentVersion: v1,
      reports: [{ reportId: uid("rep-"), kind: "span", from: { blockId: b[0]!.id, offset: 0 }, to, via: "reading" }],
      position: { baseRevision: s.revision, locator: to },
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(names()).toEqual(["Mira Sallow", "Orrin Vell"]);
  });

  it("a re-import that edits the last chapter keeps unchanged knowledge serving and marks the facet stale", async () => {
    const calls = fake.chatCalls.length;
    const edited = [
      ...demoChapters.slice(0, 2),
      { ...demoChapters[2]!, paras: [...demoChapters[2]!.paras, "The end."] },
    ];
    const up = await upload(member, demoEpub(edited), "voyage-2.epub", { targetBookId: story });
    const done = await api(member, "POST", `/api/v1/imports/${up.json.id}/confirm`, {
      revision: up.json.report.revision,
    });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    await settle();
    // No paid call without approval (ING-43); the reader's knowledge carried forward by locator (ING-44).
    // The import's own check of sections (LIB-22) is not a preparation run.
    const paid = fake.chatCalls.slice(calls).filter((c) => !c.parts[0]?.text.startsWith("What kind of section"));
    expect(paid).toEqual([]);
    const cap = (await api(member, "GET", `/api/v1/books/${story}/capability`)).json;
    expect(cap.facets.narrative).toMatchObject({ state: "stale", staleReasons: ["content-version-changed"] });
    expect(names()).toEqual(["Mira Sallow", "Orrin Vell"]);
  });

  it("deleting the book removes its jobs and knowledge", async () => {
    expect((await api(member, "DELETE", `/api/v1/books/${story}`)).status).toBeLessThan(300);
    await settle();
    const count = (sql: string): number => (app.instance.db.prepare(sql).get(story) as { n: number }).n;
    for (const table of ["jobs", "extraction_runs", "step_results"])
      expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE book_id = ?`), table).toBe(0);
    // Knowledge rows belong to runs; this was the only book with any.
    for (const table of ["entities", "facts", "snapshots"])
      expect(count(`SELECT COUNT(*) AS n FROM ${table} WHERE ? IS NOT NULL`), table).toBe(0);
  });
});

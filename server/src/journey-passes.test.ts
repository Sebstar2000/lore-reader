// SPDX-License-Identifier: AGPL-3.0-only
// The second journey (D26, M14): read, ask, go back, start again, ask again, and lose access to the book
// while an answer streams. Everything goes through the HTTP API on one instance with a scripted provider;
// no model call leaves the process.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "./app.ts";
import type { ChatRequest } from "./ai/adapters/adapter.ts";
import { chatModel, FakeAdapter, type Scripted } from "./testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "./testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "./testing/library.ts";
import { buildEpub } from "./testing/zip.ts";

const WORDS = "amber basalt cinder drift ember flint garnet harrow ivory jasper kestrel lantern meadow nettle".split(
  " ",
);
const para = (ch: number, i: number): string =>
  `Part ${ch} line ${i} opens. ${Array.from({ length: 16 }, (_, k) => WORDS[(ch * 31 + i * 7 + k * 3) % WORDS.length]).join(" ")}. It closes at stone ${ch * 100 + i}.`;
const epub = buildEpub({
  identifier: "urn:lore-test:journey-passes",
  title: "Passes Book",
  chapters: [1, 2, 3].map((ch) => ({
    id: `c${ch}`,
    title: `Part ${ch}`,
    body: `<h1>Part ${ch}</h1>${[1, 2, 3, 4].map((i) => `<p>${para(ch, i)}</p>`).join("")}`,
  })),
});

let t: TestEnv;
let app: App;
let owner: Client;
let member: Client;
let memberId: string;
let book: string;
let version: string;
let n = 0;
const fake = new FakeAdapter();
const uid = (p: string): string => `${p}${String(++n).padStart(10, "0")}`;

/** Quotes the first numbered passage it was given, with its handle. */
function grounded(req: ChatRequest): Scripted {
  const ctx = req.parts
    .filter((p) => p.kind === "context")
    .map((p) => p.text)
    .join("\n");
  const m = /^\[(\d+)\](?: \([^)]*\))? (.*)$/m.exec(ctx);
  return { text: m ? `It says "${m[2]!.split(" ").slice(0, 5).join(" ")}" [${m[1]}].` : "Not yet." };
}

const blockId = (prefix: string): string =>
  app.text.versionText(book, version).blocks.find((b) => b.text.startsWith(prefix))!.id;

async function reading(): Promise<Json> {
  return (await api(member, "GET", `/api/v1/books/${book}/reading?expectedOwner=${memberId}`)).json;
}

async function markRead(prefix: string): Promise<void> {
  const r = await api(member, "POST", `/api/v1/books/${book}/reading/mark-read`, {
    expectedOwner: memberId,
    basis: await readingBasis(member, memberId, book),
    contentVersion: version,
    locator: { blockId: blockId(prefix), offset: 0 },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

async function ask(id: string, text: string): Promise<{ status: number; stream: string }> {
  const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns`, {
    method: "POST",
    headers: { ...member.headers, "content-type": "application/json" },
    body: JSON.stringify({ clientTurnId: uid("t"), text }),
  });
  return { status: res.status, stream: await res.text() };
}

const lastRequest = (): string =>
  fake.chatCalls
    .at(-1)!
    .parts.map((p) => p.text)
    .join("\n");

beforeAll(async () => {
  t = testEnv({
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000",
    LORE_CONVERSATION__TURNS_PER_MINUTE: "500",
  });
  app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const db = app.instance.db;
  const ownerId = await seedUser(db, t, "owner");
  memberId = await seedUser(db, t, "member");
  owner = { app, headers: cookieFor(app, ownerId) };
  member = { app, headers: cookieFor(app, memberId) };
  const r = await importBook(owner, epub, "passes.epub");
  book = r.result!.bookId;
  version = r.result!.contentVersion;
  // The book is the owner's private book (off the library shelf), shared with the member on a shared shelf.
  db.prepare(`UPDATE books SET owner_user_id = ? WHERE id = ?`).run(ownerId, book);
  db.prepare(
    `DELETE FROM book_shelves WHERE book_id = ? AND shelf_id IN (SELECT id FROM shelves WHERE kind = 'library')`,
  ).run(book);
  // The owner shares the book with the member on a shared shelf. The shelf API arrives later (M28), so
  // the rows are written as that API will write them; access is decided by the same rule either way.
  const at = new Date(0).toISOString();
  db.prepare(
    `INSERT INTO shelves (id, kind, name, owner_user_id, created_by, created_at) VALUES (?, 'shared', ?, NULL, ?, ?)`,
  ).run("shelf-shared", "Shared", ownerId, at);
  db.prepare(`INSERT INTO book_shelves (book_id, shelf_id, added_by, added_at) VALUES (?, ?, ?, ?)`).run(
    book,
    "shelf-shared",
    ownerId,
    at,
  );
  db.prepare(`INSERT INTO shelf_memberships (shelf_id, user_id, granted_by, granted_at) VALUES (?, ?, ?, ?)`).run(
    "shelf-shared",
    memberId,
    ownerId,
    at,
  );
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a"));
  app.ai.providers.bind({ role: "chat", providerId: p.id, modelId: "fake:chat-a" }, null);
  fake.respond = grounded;
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

describe("second journey: reading passes and access (D26, M14)", { tags: ["integration"] }, () => {
  let conv: string;

  it("read, ask, go back, start again, ask again: the earlier pass's turns never return to context (SYNC-25a, B5)", async () => {
    await markRead("Part 2 line 3");
    conv = uid("c");
    const c = await api(member, "POST", "/api/v1/conversations", {
      id: conv,
      bookIds: [book],
      participants: [{ voiceId: `book:${book}` }],
    });
    expect(c.status, JSON.stringify(c.json)).toBe(201);
    const first = await ask(conv, "What is said at stone 203?");
    expect(first.status).toBe(200);
    expect(first.stream).toContain("event: citation");
    const firstPass = (await reading()).body.passId as string;
    expect(app.conversationStore.turns(conv)[0]!.boundaryAt[0]!.passId).toBe(firstPass);

    // Go back to Part 1: the exchange is from later, so it collapses.
    const back = await api(member, "POST", `/api/v1/books/${book}/reading/move-back`, {
      expectedOwner: memberId,
      contentVersion: version,
      locator: { blockId: blockId("Part 1 line 2"), offset: 0 },
      baseRevision: (await reading()).revision,
      confirmed: true,
    });
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    let tr = (await api(member, "GET", `/api/v1/conversations/${conv}`)).json;
    expect(tr.turns.map((x: Json) => x.collapsed)).toEqual([true, true]);

    // Start again, and read past where the first pass reached: the earlier pass's turns stay out, even
    // though the new pass is further on than they are.
    const again = await api(member, "POST", `/api/v1/books/${book}/reading/start-again`, {
      expectedOwner: memberId,
      baseRevision: (await reading()).revision,
      confirmed: true,
    });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    await markRead("Part 3 line 2");
    const secondPass = (await reading()).body.passId as string;
    expect(secondPass).not.toBe(firstPass);
    tr = (await api(member, "GET", `/api/v1/conversations/${conv}`)).json;
    expect(tr.turns.map((x: Json) => x.collapsed)).toEqual([true, true]);

    const second = await ask(conv, "And what about stone 302?");
    expect(second.status).toBe(200);
    expect(lastRequest()).not.toContain("What is said at stone 203?");
    expect(lastRequest()).toContain("And what about stone 302?");
    tr = (await api(member, "GET", `/api/v1/conversations/${conv}`)).json;
    expect(tr.turns.map((x: Json) => x.collapsed)).toEqual([true, true, false, false]);
    expect(app.conversationStore.turns(conv).at(-1)!.boundaryAt[0]!.passId).toBe(secondPass);
  }, 30_000); // Several answers end to end: a loaded CI runner has taken over five seconds.

  it("losing access while an answer streams ends it with nothing released (B3, BND-7)", async () => {
    fake.respond = (req) => ({ ...grounded(req), delayMs: 200 });
    const pending = ask(conv, "Tell me about stone 301.");
    let turnId: string | null = null;
    for (let i = 0; i < 100 && !turnId; i++) {
      await new Promise((r) => setTimeout(r, 5));
      turnId = (await api(member, "GET", `/api/v1/conversations/${conv}`)).json.active ?? null;
    }
    expect(turnId).toBeTruthy();
    app.instance.db
      .prepare(`DELETE FROM shelf_memberships WHERE shelf_id = ? AND user_id = ?`)
      .run("shelf-shared", memberId);
    const r = await pending;
    expect(r.status).toBe(200);
    expect(r.stream).not.toContain("event: text");
    expect(r.stream).not.toContain("It says");
    expect(r.stream).toContain("book-unavailable");
    const stored = app.conversationStore.turn(turnId!)!;
    expect(stored).toMatchObject({ status: "failed", text: "", citations: [] });
    expect(stored.checkEvents.map((x) => x.kind)).toContain("access-lost");
    // And the book is gone for the member: the conversation's routes answer as for any missing book.
    expect((await api(member, "GET", `/api/v1/books/${book}/voices`)).status).toBe(404);
    fake.respond = grounded;
  });
});

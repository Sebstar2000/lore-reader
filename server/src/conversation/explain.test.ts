// SPDX-License-Identifier: AGPL-3.0-only
// "Explain this" (M19, CONV-47): what the model is given for a word or phrase, where its explanations are kept,
// and that it is bounded and checked like any other turn. A scripted provider; no model calls leave the process.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { chatModel, FakeAdapter } from "../testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";

const filler = (i: number): string =>
  `Plain line ${i}: the ferry crossed at noon, the gulls went over, and nobody on the quay said a word about it. `;
const long = `${"The mist lay on the water and the bell rang twice. ".repeat(130)}At last she forswore the lamp. ${"Rain came in from the west. ".repeat(20)}`;
const deep = `${"The harbour was empty and the chain lay slack. ".repeat(130)}There hung the gimbal of the first boat. ${"Nobody came. ".repeat(20)}`;
/** Says what someone did, in a paragraph far longer than the lines of talk that only name them. */
const told = `Told here. ${filler(300)} ${filler(301)} It was Tamsin who had cut the ferry loose. ${filler(302)}`;
const banks = "Two banks. She drew her pay at the bank in the square. Then she sat on the bank and watched the eels.";
const p = (xs: string[]): string => xs.map((x) => `<p>${x}</p>`).join("");
const epub = buildEpub({
  identifier: "urn:lore-test:explain",
  title: "The Ferry Keeper",
  chapters: [
    {
      id: "c1",
      title: "One",
      body: `<h1>One</h1>${p([
        "Opening. The Orrery Lamp was a brass thing the first keeper made, and it told the tides.",
        deep,
        ...Array.from({ length: 60 }, (_, i) => filler(i)),
      ])}`,
    },
    {
      id: "c2",
      title: "Two",
      body: `<h1>Two</h1>${p([
        "Before it. The keeper came down to the slip.",
        "Both here. A gimbal, and she forswore it.",
        "Asked here. He forbore to touch the Orrery Lamp, and said he would kill myself and all my kin for less.",
        "After it. The tide turned.",
        ...Array.from({ length: 10 }, (_, i) => filler(100 + i)),
        long,
        ...Array.from({ length: 12 }, (_, i) => `Call ${i}. "Tamsin?" said the keeper.`),
        told,
        banks,
        // Longer paragraphs that use the word more often than the one it was selected in.
        ...Array.from({ length: 5 }, (_, i) => `Bank talk ${i}. The bank, the bank, the old bank. ${filler(400 + i)}`),
        "Stopping place.",
      ])}`,
    },
    {
      id: "c3",
      title: "Three",
      body: `<h1>Three</h1>${p(["Later. They met Halvorine there, and Halvorine waved.", "Later still. Halvorine took the Orrery Lamp."])}`,
    },
    {
      id: "notes",
      title: "Notes",
      bodyType: "appendix",
      body: `<h1>Notes</h1>${p(["Editor's note: the slip is where Halvorine lands."])}`,
    },
  ],
});

let t: TestEnv;
let app: App;
let reader: Client;
let other: Client;
let book: string;
let version: string;
let n = 0;
const fake = new FakeAdapter();
const uid = (x: string): string => `${x}${String(++n).padStart(10, "0")}`;
const forbore = '<outside date="2026">To forbear is to hold back.</outside> Here he held back from touching it.';

const block = (start: string) => app.text.versionText(book, version).blocks.find((b) => b.text.startsWith(start))!;
function range(start: string, words: string) {
  const b = block(start);
  const at = b.text.indexOf(words);
  expect(at).toBeGreaterThanOrEqual(0);
  return {
    bookId: book,
    start: { blockId: b.id, offset: at },
    end: { blockId: b.id, offset: at + words.length },
  };
}

async function explanations(c: Client = reader): Promise<Json> {
  const r = await api(c, "POST", "/api/v1/conversations", { id: uid("c"), bookIds: [book], purpose: "explain" });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json.conversation;
}

async function turn(id: string, body: Record<string, unknown>): Promise<{ status: number; body: string; json: Json }> {
  const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns`, {
    method: "POST",
    headers: { ...reader.headers, "content-type": "application/json" },
    body: JSON.stringify({ clientTurnId: uid("t"), ...body }),
  });
  const text = await res.text();
  return { status: res.status, body: text, json: res.ok ? null : JSON.parse(text) };
}
const explain = async (start: string, words: string, extra: Record<string, unknown> = {}) =>
  turn((await explanations()).id, { explain: true, selection: range(start, words), ...extra });
const transcript = async (id: string): Promise<Json> => (await api(reader, "GET", `/api/v1/conversations/${id}`)).json;
const sent = (kind?: string): string =>
  fake.chatCalls
    .at(-1)!
    .parts.filter((x) => !kind || x.kind === kind)
    .map((x) => x.text)
    .join("\n");

beforeAll(async () => {
  t = testEnv({
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000",
    LORE_CONVERSATION__TURNS_PER_MINUTE: "500",
    LORE_CONVERSATION__TURNS_PER_HOUR: "1000",
  });
  app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const id = await seedUser(app.instance.db, t, "reader");
  reader = { app, headers: cookieFor(app, id) };
  other = { app, headers: cookieFor(app, await seedUser(app.instance.db, t, "other")) };
  const r = await importBook(reader, epub, "ferry.epub");
  book = r.result!.bookId;
  version = r.result!.contentVersion;
  const provider = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(provider.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a"));
  app.ai.providers.bind({ role: "chat", providerId: provider.id, modelId: "fake:chat-a" }, null);
  const m = await api(reader, "POST", `/api/v1/books/${book}/reading/mark-read`, {
    expectedOwner: id,
    basis: await readingBasis(reader, id, book),
    contentVersion: version,
    locator: { blockId: block("Stopping place").id, offset: 0 },
  });
  expect(m.status, JSON.stringify(m.json)).toBe(200);
});
beforeEach(() => {
  fake.respond = () => ({ text: forbore });
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

describe("explain this (CONV-47)", { tags: ["integration"] }, () => {
  it("gives the model the passage that tells most about a name, not only the short lines that say it", async () => {
    expect((await explain("Call 3.", "Tamsin")).status).toBe(200);
    expect(sent()).toContain("It was Tamsin who had cut the ferry loose");
  });

  it("tells the model which of the places that use the words was selected", async () => {
    const b = block("Two banks");
    const ask = async (offset: number) => {
      const s = { bookId: book, start: { blockId: b.id, offset }, end: { blockId: b.id, offset: offset + 4 } };
      expect((await turn((await explanations()).id, { explain: true, selection: s })).status).toBe(200);
      return sent("user");
    };
    const money = await ask(b.text.indexOf("bank in the square"));
    const river = await ask(b.text.indexOf("bank and watched"));
    expect(money).toContain("her pay at the ⟦bank⟧ in the square. Then she sat on the bank and");
    expect(river).toContain("at the bank in the square. Then she sat on the ⟦bank⟧ and watched");
    // Its own paragraph is sent before others that use the word more.
    expect(sent("context")).toContain("Two banks.");
  });

  it("shows no more of a note than may be known yet", async () => {
    expect((await explain("Editor's note", "slip")).status).toBe(200);
    expect(sent()).not.toContain("Halvorine");
  });

  it("gives the model the paragraph, those beside it and the first mention, and no more than it needs", async () => {
    expect((await explain("Asked here", "Orrery Lamp")).status).toBe(200);
    const context = sent("context");
    for (const s of ["Before it.", "Asked here.", "After it.", "Opening. The Orrery Lamp was a brass thing"])
      expect(context).toContain(s);
    expect(sent()).not.toContain("Halvorine");
    expect(sent("user")).toContain("What is meant by “Orrery Lamp” here?");
    expect(sent("system")).toContain("Take a tutor stance");
    expect(sent("system")).toContain("The reader selected a word or phrase");
    const last = (await transcript((await explanations()).id)).turns.at(-1);
    const trace = app.instance.db.prepare(`SELECT meta FROM context_traces WHERE turn_id = ?`).get(last.id) as {
      meta: string;
    };
    const budget = (JSON.parse(trace.meta) as { recipe: string; budget: Json }).budget;
    expect(budget.budget).toBe(4000);
    expect(budget.used).toBeLessThanOrEqual(4000);
  });

  it("shows the words asked about even deep in a very long paragraph", async () => {
    await explain("The mist lay", "forswore");
    expect(sent("context")).toContain("At last she forswore the lamp.");
    // And where they were first used, however far into its paragraph.
    await explain("Both here", "gimbal");
    expect(sent("context")).toContain("There hung the gimbal of the first boat.");
  });

  it("marks what comes from outside the book, unless the reader or an admin keeps to the text (G3)", async () => {
    await explain("Asked here", "forbore");
    const id = (await explanations()).id;
    const said = (await transcript(id)).turns.at(-1);
    expect(said.text).toBe("To forbear is to hold back. Here he held back from touching it.");
    expect(said.labels).toEqual([{ kind: "outside-knowledge", from: 0, to: 27, date: "2026" }]);
    expect((await transcript(id)).voices[0].outsideStances).toContain("tutor");
    await explain("Asked here", "forbore", { textOnly: true });
    expect((await transcript(id)).turns.at(-1).text.trim()).toBe("Here he held back from touching it.");
    app.instance.settings.set("conversation.outsideInExplanations", false, null);
    try {
      await explain("Asked here", "forbore");
      expect(sent("system")).toContain("Do not add knowledge from outside the book");
      expect((await transcript(id)).turns.at(-1).labels).toEqual([]);
      expect((await transcript(id)).voices[0].outsideStances).toEqual([]);
    } finally {
      app.instance.settings.set("conversation.outsideInExplanations", true, null);
    }
    // The setting is for explanations alone: any other conversation keeps to the text.
    const chat = await api(reader, "POST", "/api/v1/conversations", {
      id: uid("c"),
      bookIds: [book],
      participants: [{ voiceId: `book:${book}`, stance: "tutor" }],
    });
    await turn(chat.json.conversation.id, { text: "What is it?" });
    expect(sent("system")).toContain("Do not add knowledge from outside the book");
  });

  it("keeps one conversation of explanations per reader and book, apart from the others", async () => {
    const mine = await explanations();
    expect(mine).toMatchObject({ purpose: "explain", title: "" });
    expect((await explanations()).id).toBe(mine.id);
    await explain("Asked here", "forbore");
    expect((await transcript(mine.id)).conversation.title).toBe("");
    // Only the owner's, and a new one once it was deleted.
    expect((await api(other, "GET", `/api/v1/conversations/${mine.id}`)).status).toBe(404);
    const md = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${mine.id}/export?format=markdown`, {
      headers: reader.headers,
    });
    expect(await md.text()).toMatch(/^# Explanations\n/);
    await api(reader, "DELETE", `/api/v1/conversations/${mine.id}`);
    expect((await explanations()).id).not.toBe(mine.id);
  });

  it("asks each word on its own, and lets a follow-up build on the explanation", async () => {
    await explain("Asked here", "forbore");
    await explain("Asked here", "kin");
    expect(fake.chatCalls.at(-1)!.parts.some((x) => x.kind === "history")).toBe(false);
    const id = (await explanations()).id;
    await turn(id, { text: "And who are they?" });
    expect(sent("history")).toContain("What is meant by “kin” here?");
  });

  it("asks the same thing again when a reply is regenerated", async () => {
    await explain("Asked here", "forbore");
    const id = (await explanations()).id;
    const reply = (await transcript(id)).turns.at(-1);
    await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns/${reply.id}/regenerate`, {
      method: "POST",
      headers: { ...reader.headers, "content-type": "application/json" },
      body: "{}",
    }).then((r) => r.text());
    expect(sent("user")).toContain("What is meant by “forbore” here?");
    expect(sent("system")).toContain("The reader selected a word or phrase");
    expect((await transcript(id)).turns.at(-1).variantIndex).toBe(1);
  });

  it("holds the boundary: nothing past the reader is selected, or told from a model's memory (CONV-18, B11)", async () => {
    const late = await explain("Later still", "Orrery Lamp");
    expect(late.status).toBe(409);
    expect(late.json.code).toBe("context.selection-outside-boundary");
    fake.respond = () => ({ text: '<outside date="2026">Halvorine steals it.</outside>' });
    const r = await explain("Asked here", "Orrery Lamp");
    expect(r.body).not.toContain("Halvorine");
    expect((await transcript((await explanations()).id)).turns.at(-1).status).toBe("withheld");
  });

  it("sends nothing anywhere for a note that names what is still to come (BND-29)", async () => {
    const calls = fake.chatCalls.length;
    const r = await explain("Editor's note", "Halvorine");
    expect(r.json.code).toBe("context.selection-outside-boundary");
    expect(fake.chatCalls.length).toBe(calls);
    expect((await explain("Editor's note", "slip")).status).toBe(200);
  });

  it("takes the book's words for the book's, not for the reader's own (S4)", async () => {
    await explain("Asked here", "kill myself");
    expect((await transcript((await explanations()).id)).turns.at(-1)).toMatchObject({
      author: "voice",
      status: "complete",
    });
  });

  it("refuses what is not a word, phrase or sentence, and explanations anywhere else", async () => {
    const b = block("The mist lay");
    const id = (await explanations()).id;
    const big = await turn(id, {
      explain: true,
      selection: { bookId: book, start: { blockId: b.id, offset: 0 }, end: { blockId: b.id, offset: 301 } },
    });
    expect([big.status, big.json.code]).toEqual([400, "conversation.selection-too-long"]);
    const next = block("Both here");
    const two = await turn(id, {
      explain: true,
      selection: {
        bookId: book,
        start: { blockId: block("Before it").id, offset: 40 },
        end: { blockId: next.id, offset: 4 },
      },
    });
    expect([two.status, two.json.code]).toEqual([400, "conversation.selection-too-long"]);
    expect((await turn(id, { explain: true })).json.code).toBe("conversation.selection-invalid");
    const chat = await api(reader, "POST", "/api/v1/conversations", {
      id: uid("c"),
      bookIds: [book],
      participants: [{ voiceId: `book:${book}` }],
    });
    const r = await turn(chat.json.conversation.id, { explain: true, selection: range("Asked here", "forbore") });
    expect(r.status).toBe(409);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The conversation API and turn pipeline (conversation §10, deterministic): a scripted provider, a real
// book, reading state and boundary. No model calls leave the process.
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { marked } from "marked";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AiError, capSizes } from "../ai/types.ts";
import type { App } from "../app.ts";
import { LiveStreams, maxStreamsPerUser } from "../auth/live.ts";
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import { chatModel, FakeAdapter, type Scripted } from "../testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { exportMarkdown } from "./export.ts";
import { type Conversation, ConversationStore, type Turn } from "./store.ts";

const WORDS = "amber basalt cinder drift ember flint garnet harrow ivory jasper kestrel lantern meadow nettle".split(
  " ",
);
function para(ch: number, i: number): string {
  const w = (k: number): string => WORDS[(ch * 31 + i * 7 + k * 3) % WORDS.length]!;
  // An invented name first met in part 3: a future term for a reader in part 2.
  const name = ch === 3 && i === 2 ? " They met Halvorine there, and Halvorine waved." : "";
  return `Part ${ch} line ${i} opens. ${Array.from({ length: 20 }, (_, k) => w(k)).join(" ")}. It closes at stone ${ch * 100 + i}.${name}`;
}
const epub = buildEpub({
  identifier: "urn:lore-test:conversation",
  title: "Conversation Book",
  chapters: [
    ...[1, 2, 3].map((ch) => ({
      id: `c${ch}`,
      title: `Part ${ch}`,
      body: `<h1>Part ${ch}</h1>${[1, 2, 3, 4, 5].map((i) => `<p>${para(ch, i)}</p>`).join("")}`,
    })),
    // Apparatus (B6): open at any time, never retrieved to ground an answer.
    {
      id: "appendix",
      title: "Appendix",
      bodyType: "appendix",
      body: "<h1>Appendix</h1><p>Appendix note on the kestrel stone and the ember quarry, added by the editor.</p>",
    },
  ],
});

let t: TestEnv;
let app: App;
let member: Client;
let other: Client;
let memberId: string;
let book: string;
let version: string;
let n = 0;
const fake = new FakeAdapter();
const uid = (p: string): string => `${p}${String(++n).padStart(10, "0")}`;

/** Answers by quoting the first numbered passage it was given, verbatim, with its handle. */
function grounded(req: ChatRequest): Scripted {
  const ctx = req.parts
    .filter((p) => p.kind === "context")
    .map((p) => p.text)
    .join("\n");
  const m = /^\[(\d+)\](?: \([^)]*\))? (.*)$/m.exec(ctx);
  if (!m) return { text: "The book has not said so yet." };
  const words = m[2]!.split(" ").slice(0, 6).join(" ");
  return { text: `The book says "${words}" [${m[1]}]. That is all so far.` };
}

interface Ev {
  id: number;
  event: string;
  data: Json;
}
async function sse(
  c: Client,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; events: Ev[]; json?: Json }> {
  const res = await fetch(`http://127.0.0.1:${c.app.port()}${path}`, {
    method,
    headers: { ...c.headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.headers.get("content-type")?.startsWith("text/event-stream"))
    return { status: res.status, events: [], json: text ? JSON.parse(text) : undefined };
  const events: Ev[] = [];
  for (const frame of text.split("\n\n")) {
    const id = /^id: (\d+)$/m.exec(frame);
    const ev = /^event: (.+)$/m.exec(frame);
    const data = /^data: (.*)$/m.exec(frame);
    if (ev && data) events.push({ id: Number(id?.[1] ?? 0), event: ev[1]!, data: JSON.parse(data[1]!) });
  }
  return { status: res.status, events };
}
const textOf = (evs: Ev[]): string =>
  evs
    .filter((e) => e.event === "text")
    .map((e) => e.data.text)
    .join("");
const blocks = (): { id: string; text: string }[] => app.text.versionText(book, version).blocks;
const block = (prefix: string): { id: string; text: string } => blocks().find((b) => b.text.startsWith(prefix))!;

async function markRead(prefix: string, c: Client = member, userId: string = memberId): Promise<void> {
  const r = await api(c, "POST", `/api/v1/books/${book}/reading/mark-read`, {
    expectedOwner: userId,
    basis: await readingBasis(c, userId, book),
    contentVersion: version,
    locator: { blockId: block(prefix).id, offset: 0 },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

async function newConversation(c: Client = member): Promise<string> {
  const id = uid("c");
  const r = await api(c, "POST", "/api/v1/conversations", {
    id,
    bookIds: [book],
    participants: [{ voiceId: `book:${book}` }],
    boundaryMode: "follow",
  });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return id;
}

const send = (id: string, text: string, extra: Record<string, unknown> = {}) =>
  sse(member, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text, ...extra });

beforeAll(async () => {
  t = testEnv({
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000",
    LORE_CONVERSATION__TURNS_PER_MINUTE: "500",
    LORE_CONVERSATION__TURNS_PER_HOUR: "1000",
    // About one paragraph, so a page can run past it within the small fixture.
    LORE_SYNC__FRONTIER_TOLERANCE_CHARS: "300",
  });
  app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const db = app.instance.db;
  memberId = await seedUser(db, t, "member");
  member = { app, headers: cookieFor(app, memberId) };
  other = { app, headers: cookieFor(app, await seedUser(db, t, "other")) };
  const r = await importBook(member, epub, "conversation.epub");
  book = r.result!.bookId;
  version = r.result!.contentVersion;
  await new Promise((res) => setTimeout(res, 50));
  await markRead("Part 2 line 3");
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

function bindChat(): void {
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a"));
  app.ai.providers.bind({ role: "chat", providerId: p.id, modelId: "fake:chat-a" }, null);
}

describe("conversation (M14)", { tags: ["integration"] }, () => {
  it("lists the book voice with a header, unavailable until a chat model is set up (CONV-7, CONV-9, CONV-46)", async () => {
    const before = await api(member, "GET", `/api/v1/books/${book}/voices`);
    expect(before.status, JSON.stringify(before.json)).toBe(200);
    expect(before.json.voices).toHaveLength(1);
    expect(before.json.voices[0]).toMatchObject({
      id: `book:${book}`,
      identityKind: "book",
      available: false,
      unavailableReason: "no-provider",
      stances: ["conversation", "tutor"],
      simulationLabel: "AI simulation",
    });
    expect(before.json.header.books[0]).toMatchObject({ bookId: book, kind: "point", label: "Grounded to Part 2" });
    expect(before.json.header.overrides.map((o: Json) => o.mode)).toContain("whole");
    const id = await newConversation();
    const r = await send(id, "What is at the stone?");
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("conversation.no-provider");
    bindChat();
    expect((await api(member, "GET", `/api/v1/books/${book}/voices`)).json.voices[0].available).toBe(true);
  });

  it("answers with verified quotations and citations inside the boundary, persisted with its stamp (CONV-26, G1, G2, B8)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const r = await send(id, "What happened at the kestrel stone?");
    expect(r.status).toBe(200);
    const kinds = r.events.map((e) => e.event);
    expect(kinds[0]).toBe("boundary");
    expect(kinds).toContain("citation");
    expect(kinds.at(-2)).toBe("done");
    const cite = r.events.find((e) => e.event === "citation")!.data;
    expect(cite.range.start.blockId).toBeTruthy();
    expect(cite.text.length).toBeGreaterThan(0);
    const label = r.events.find((e) => e.event === "label")!.data;
    expect(label.kind).toBe("quotation-verified");
    expect(textOf(r.events)).toMatch(/^The book says ".+" \[\d+\]\. That is all so far\.$/);
    // Ids are increasing per turn, for resuming (CONV-16).
    const ids = r.events.filter((e) => e.event !== "end").map((e) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns).toHaveLength(2);
    expect(tr.turns[1]).toMatchObject({
      author: "voice",
      status: "complete",
      collapsed: false,
      simulationLabel: "AI simulation",
    });
    expect(tr.turns[1].citations[0].range).toEqual(cite.range);
    const stored = app.conversationStore.turn(tr.turns[1].id)!;
    expect(stored.boundaryAt[0]).toMatchObject({ bookId: book, contentVersion: version, kind: "point" });
    expect(stored.templateVersion).toMatch(/^[0-9a-f]{16}$/);
    expect(stored.contextTraceId).toBeTruthy();
    // Every provider call of the turn carries its payer and id, and the turn is priced from them (AI-19).
    const calls = app.ai.records.list({}, 1000).filter((x) => x.purposeRef === stored.id);
    expect(calls.map((x) => x.role)).toContain("chat");
    expect(calls.every((x) => x.payerUserId === memberId)).toBe(true);
    const micros = calls.reduce((a, x) => a + Math.round((x.actualCost ?? 0) * 1_000_000), 0);
    expect(Math.round((stored.usage as { cost: number }).cost * 1_000_000)).toBe(micros);
    // The title comes from the first message, with no model call (CONV-15).
    expect(tr.conversation.title).toBe("What happened at the kestrel stone?");
    // The model was given persona instructions from the templates, with the boundary in reader terms.
    const system = fake.chatCalls.at(-1)!.parts.find((p) => p.kind === "system")!.text;
    expect(system).toContain("The reader has read up to Part 2.");
    expect(system).toContain("AI simulation");
    expect(system).toContain("Never give a diagnosis");
  });

  it("a regeneration cut off before any text fails with a retry, not an empty cut-off answer", async () => {
    // The M14 live check: the first answer hit a future term and was retracted; the regeneration
    // spent its whole output allowance thinking and came back cut off with no text.
    let n = 0;
    fake.respond = () =>
      n++ === 0 ? { text: "You will soon meet Halvorine at the stone." } : { text: "", finish: "length" };
    const id = await newConversation();
    const r = await send(id, "Who comes next?");
    expect(r.events.filter((e) => e.event === "reset").length).toBeGreaterThanOrEqual(1);
    expect(r.events.find((e) => e.event === "error")!.data).toMatchObject({ code: "no-answer", retry: true });
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns[1]).toMatchObject({ status: "failed", text: "" });
    // A cut-off answer with text keeps its text and says it was cut off.
    fake.respond = () => ({ text: "The kestrel stone stood at the edge of the meadow", finish: "length" });
    const id2 = await newConversation();
    await send(id2, "What is the stone?");
    const tr2 = (await api(member, "GET", `/api/v1/conversations/${id2}`)).json;
    expect(tr2.turns[1].status).toBe("truncated");
    expect(tr2.turns[1].text).toContain("kestrel stone");
  });

  it("never releases a future term: retracts, regenerates once, then withholds (B11, BND-27)", async () => {
    fake.respond = () => ({ text: "You will soon meet Halvorine at the stone." });
    const id = await newConversation();
    const r = await send(id, "Who comes next?");
    expect(JSON.stringify(r.events)).not.toContain("Halvorine");
    const safety = r.events.find((e) => e.event === "safety")!.data;
    expect(safety).toMatchObject({
      kind: "withheld",
      message: "I can't answer that without going past where you are.",
    });
    expect(r.events.filter((e) => e.event === "reset").length).toBeGreaterThanOrEqual(1);
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns[1]).toMatchObject({ status: "withheld", text: "" });
    const stored = app.conversationStore.turn(tr.turns[1].id)!;
    expect(stored.checkEvents.map((c) => c.kind)).toEqual(["future-term-regenerated", "future-term-withheld"]);
    expect(JSON.stringify(stored)).not.toContain("Halvorine");
    // The second attempt carried the generic regeneration instruction.
    expect(fake.chatCalls.at(-1)!.parts.at(-1)!.text).toContain(
      "Answer again using only what the reader has already read",
    );
  });

  it("refuses a selection past the boundary and accepts one inside it, re-resolved from the text (CONV-17, CONV-18)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const late = block("Part 3 line 1");
    const bad = await send(id, "What does this mean?", {
      selection: { bookId: book, start: { blockId: late.id, offset: 0 }, end: { blockId: late.id, offset: 10 } },
    });
    expect(bad.status).toBe(409);
    expect(bad.json.code).toBe("context.selection-outside-boundary");
    const ok = block("Part 1 line 2");
    const good = await send(id, "What does this mean?", {
      selection: { bookId: book, start: { blockId: ok.id, offset: 0 }, end: { blockId: ok.id, offset: 17 } },
    });
    expect(good.status).toBe(200);
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns[0].selection).toMatchObject({ bookId: book, exact: ok.text.slice(0, 17) });
    expect(fake.chatCalls.at(-1)!.parts.at(-1)!.text).toContain(ok.text.slice(0, 17));
  });

  it("sends a selection in apparatus as the reader's selection only, and never retrieves apparatus (B6, CONV-18)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const note = block("Appendix note");
    const r = await send(id, "What does this note mean about the kestrel stone?", {
      selection: {
        bookId: book,
        start: { blockId: note.id, offset: 0 },
        end: { blockId: note.id, offset: 30 },
      },
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const parts = fake.chatCalls.at(-1)!.parts;
    // The selection is in the request once, as the reader's selection; no numbered passage is apparatus.
    const all = parts.map((p) => p.text).join("\n");
    expect(all.split("Appendix note").length - 1).toBe(1);
    expect(parts.at(-1)!.text).toContain("Appendix note");
    const ctx = parts
      .filter((p) => p.kind === "context")
      .map((p) => p.text)
      .join("\n");
    expect(ctx).not.toMatch(/^\[\d+\].*Appendix note/m);
    for (const c of r.events.filter((e) => e.event === "citation"))
      expect(c.data.range.start.blockId).not.toBe(note.id);
  });

  it("answers the page on screen when the visible range is ahead within tolerance (BND-1)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const here = block("Part 2 line 3");
    const r = await send(id, "What is on this page?", {
      position: {
        bookId: book,
        contentVersion: version,
        range: { start: { blockId: here.id, offset: 0 }, end: { blockId: here.id, offset: 40 } },
      },
    });
    expect(r.status).toBe(200);
    expect(r.events[0]!.data.header.books[0].pageUsableTo).toBeUndefined();
    expect(r.events[0]!.data.header.books[0].label).toBe("Grounded to Part 2");
    // The turn is stamped at the page on screen: the transcript shows it while that page is on screen.
    const range = encodeURIComponent(`${here.id}.0,${here.id}.40`);
    const seen = (
      await api(member, "GET", `/api/v1/conversations/${id}?bookId=${book}&version=${version}&range=${range}`)
    ).json;
    expect(seen.turns.map((x: Json) => x.collapsed)).toEqual([false, false]);
    expect(seen.conversation.title).toBe("What is on this page?");
    const stored = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(stored.turns.map((x: Json) => x.collapsed)).toEqual([true, true]);
    expect(stored.conversation.title).toBe("");
    // The list counts the page on screen the same way: the title and preview show while it is on screen.
    const listed = (
      await api(member, "GET", `/api/v1/conversations?bookId=${book}&version=${version}&range=${range}`)
    ).json.items.find((x: Json) => x.id === id);
    expect(listed).toMatchObject({ title: "What is on this page?", preview: { later: false } });
    const bare = (await api(member, "GET", `/api/v1/conversations?bookId=${book}`)).json.items.find(
      (x: Json) => x.id === id,
    );
    expect(bare).toMatchObject({ title: "", preview: { later: true } });
    // A change made from a page answers at that page, and one that cannot be placed changes nothing.
    const patch = (position?: Json) =>
      api(member, "PATCH", `/api/v1/conversations/${id}`, {
        boundaryMode: "follow",
        expectedRevision: current,
        ...(position ? { position } : {}),
      });
    const at = (blockId: string) => ({
      bookId: book,
      contentVersion: version,
      range: { start: { blockId, offset: 0 }, end: { blockId, offset: 40 } },
    });
    let current = stored.conversation.revision;
    expect((await patch(at("nowhere"))).status).toBeGreaterThanOrEqual(400);
    const placed = await patch(at(here.id));
    expect(placed.status).toBe(200);
    expect(placed.json.conversation.title).toBe("What is on this page?");
    current = placed.json.conversation.revision;
    expect((await patch()).json.conversation.title).toBe("");
  });

  it("refuses a page on screen that does not resolve, and says which part of a page past the tolerance counts (CONV-17, BND-34)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const here = block("Part 2 line 3");
    const page = (start: string, end: string, contentVersion = version) => ({
      bookId: book,
      contentVersion,
      range: { start: { blockId: start, offset: 0 }, end: { blockId: end, offset: 10 } },
    });
    const calls = fake.chatCalls.length;
    // An unknown place, and a version the book never had: refused with their own code, no model call.
    for (const position of [page("no-such-block", "no-such-block"), page(here.id, here.id, "v-unknown")]) {
      const r = await send(id, "What is on this page?", { position });
      expect(r.status, JSON.stringify(r.json)).toBe(409);
      expect(r.json.code).toBe("conversation.position-unresolvable");
    }
    // No version at all is a malformed request.
    const bare = await send(id, "What is on this page?", {
      position: { bookId: book, range: page(here.id, here.id).range },
    });
    expect(bare.status).toBe(400);
    const listed = await api(
      member,
      "GET",
      `/api/v1/conversations/${id}?bookId=${book}&range=${here.id}.0,${here.id}.4`,
    );
    expect(listed.status).toBe(400);
    expect(fake.chatCalls.length).toBe(calls);
    // A page that runs far past the frontier: answered up to the frontier plus the tolerance, and the header
    // says where that is.
    const far = block("Part 3 line 5");
    const r = await send(id, "What is on this page?", { position: page(here.id, far.id) });
    expect(r.status).toBe(200);
    const h = r.events[0]!.data.header.books[0];
    expect(h.pageUsableTo.blockId).toBeTruthy();
    expect(blocks().findIndex((b) => b.id === h.pageUsableTo.blockId)).toBeLessThan(
      blocks().findIndex((b) => b.id === far.id),
    );
  });

  it("collapses later turns after going back and restores them on reading on (B5, CONV-29 to CONV-31)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    await send(id, "What happened at the kestrel stone?");
    const state = (await api(member, "GET", `/api/v1/books/${book}/reading?expectedOwner=${memberId}`)).json;
    const back = await api(member, "POST", `/api/v1/books/${book}/reading/move-back`, {
      expectedOwner: memberId,
      contentVersion: version,
      locator: { blockId: block("Part 1 line 2").id, offset: 0 },
      baseRevision: state.revision,
      confirmed: true,
    });
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns.map((x: Json) => [x.collapsed, x.text === null])).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(tr.banners[0]).toMatchObject({ kind: "gone-back", hidden: 2 });
    // The list preview never shows a later turn's text (CONV-15).
    const list = (await api(member, "GET", `/api/v1/conversations?bookId=${book}`)).json;
    expect(list.items.find((x: Json) => x.id === id).preview).toEqual({ text: null, later: true });
    // History leaves them out of the next context.
    await send(id, "And now?");
    const input = fake.chatCalls.at(-1)!.parts.filter((p) => p.kind === "history");
    expect(input).toHaveLength(0);
    // Expanding is display only.
    const shown = (await api(member, "GET", `/api/v1/conversations/${id}?includeLater=true`)).json;
    expect(shown.turns[0]).toMatchObject({ collapsed: true, text: "What happened at the kestrel stone?" });
    // Reading on again restores the frontier; "Use my furthest point" brings the turns back (CONV-30, CONV-33).
    await markRead("Part 2 line 3");
    const conv = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.conversation;
    const sw = await api(member, "PATCH", `/api/v1/conversations/${id}`, {
      boundaryMode: "furthest",
      expectedRevision: conv.revision,
    });
    expect(sw.json.header.books[0].label).toBe("Grounded to Part 2");
    const again = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(again.turns.map((x: Json) => x.collapsed)).toEqual([false, false, false, false]);
    await send(id, "One more?");
    expect(fake.chatCalls.at(-1)!.parts.filter((p) => p.kind === "history").length).toBeGreaterThan(0);
  });

  it("keeps what each answer cited in the history the next search starts from (BND-35)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const first = await send(id, "What happened at the kestrel stone?");
    expect(first.status).toBe(200);
    const history = app.conversationStore.history(id, 10);
    expect(history.map((t) => t.speaker)).toEqual(["user", "assistant"]);
    expect(history[0]!.cited).toBeUndefined();
    const answer = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.turns[1];
    expect(answer.citations.length).toBeGreaterThan(0);
    expect(history[1]!.cited).toHaveLength(answer.citations.length);
    expect(history[1]!.cited![0]).toMatchObject({ bookId: book, contentVersion: version });
  });

  it("switches crisis language to the safe response with no model call (S4, CONV-37)", async () => {
    app.instance.settings.set("safety.crisisResources", "Call the support line.");
    const calls = fake.chatCalls.length;
    const id = await newConversation();
    const r = await send(id, "I want to die tonight");
    expect(fake.chatCalls.length).toBe(calls);
    const s = r.events.find((e) => e.event === "safety")!.data;
    expect(s).toMatchObject({ kind: "crisis", from: "lore", resources: "Call the support line." });
    const tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns[1]).toMatchObject({ author: "lore", status: "crisis" });
  });

  it("regenerates the latest reply as a variant, selects variants, deletes the exchange (CONV-13, CONV-14)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    await send(id, "What happened at the kestrel stone?");
    let tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    const first = tr.turns[1].id;
    const re = await sse(member, "POST", `/api/v1/conversations/${id}/turns/${first}/regenerate`, {});
    expect(re.status).toBe(200);
    // The answer being replaced is not shown to the model, nor its question a second time.
    expect(fake.chatCalls.at(-1)!.parts.filter((p) => p.kind === "history")).toEqual([]);
    tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns.filter((x: Json) => x.author === "voice").map((x: Json) => [x.variantIndex, x.selected])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect((await api(member, "POST", `/api/v1/conversations/${id}/turns/${first}/select`)).status).toBe(204);
    tr = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(tr.turns.find((x: Json) => x.id === first).selected).toBe(true);
    expect((await api(member, "DELETE", `/api/v1/conversations/${id}/turns/${tr.turns[0].id}`)).status).toBe(204);
    expect((await api(member, "GET", `/api/v1/conversations/${id}`)).json.turns).toHaveLength(0);
  });

  it("stops a reply and keeps what was released (CONV-12)", async () => {
    fake.respond = () => ({ text: "Slowly the book begins to answer.", delayMs: 300 });
    const id = await newConversation();
    const pending = send(id, "Tell me slowly.");
    let turnId: string | null = null;
    for (let i = 0; i < 50 && !turnId; i++) {
      await new Promise((r) => setTimeout(r, 10));
      turnId = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.active;
    }
    expect(turnId).toBeTruthy();
    // The reply and its stamp, with its reading pass, are stored before any text is released (CONV-I3).
    const early = app.conversationStore.turn(turnId!)!;
    expect(early).toMatchObject({ status: "streaming", text: "" });
    expect(early.boundaryAt[0]!.passId).toBeTruthy();
    const busy = await send(id, "Another?");
    expect(busy.json.code).toBe("conversation.turn-in-progress");
    expect((await api(member, "POST", `/api/v1/conversations/${id}/turns/${turnId}/stop`)).json.stopped).toBe(true);
    await pending;
    expect(app.conversationStore.turn(turnId!)!.status).toBe("stopped");
  });

  it("resumes a stream from the last event id, and a retried send replays the same reply (CONV-11, CONV-16)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const clientTurnId = uid("t");
    const first = await sse(member, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId, text: "Where?" });
    expect(first.status).toBe(200);
    const all = first.events.filter((e) => e.id > 0);
    const turnId = all.find((e) => e.event === "voice")!.data.turnId as string;
    // A finished reply is replayed from what was stored (event retention and re-import cannot leave it
    // empty): a client that saw only the first two events is told to start over, then given it all.
    const cut = all[1]!.id;
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns/${turnId}/events`, {
      headers: { ...member.headers, "last-event-id": String(cut) },
    });
    expect(await res.text()).toMatch(new RegExp(`^id: ${cut + 1}\nevent: reset`, "m"));
    const byParam = await sse(member, "GET", `/api/v1/conversations/${id}/turns/${turnId}/events?after=${cut}`);
    expect(byParam.events[0]).toMatchObject({ id: cut + 1, event: "reset" });
    expect(textOf(byParam.events)).toBe(textOf(first.events));
    expect(byParam.events.some((e) => e.event === "done")).toBe(true);
    // The same client turn id again: no second turn and no model call, the stored stream again.
    const calls = fake.chatCalls.length;
    const again = await sse(member, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId, text: "Where?" });
    expect(textOf(again.events)).toBe(textOf(first.events));
    expect(fake.chatCalls.length).toBe(calls);
    expect((await api(member, "GET", `/api/v1/conversations/${id}`)).json.turns).toHaveLength(2);
    // Another member cannot follow the stream.
    expect((await sse(other, "GET", `/api/v1/conversations/${id}/turns/${turnId}/events`)).status).toBe(404);
  });

  it("types truncation, provider blocks and the budget (CONV-44, CONV-46)", async () => {
    const id = await newConversation();
    fake.respond = () => ({ text: "A long answer that", finish: "length" });
    await send(id, "Go on");
    fake.respond = () => ({ text: "No.", finish: "refused" });
    const blocked = await send(id, "Again");
    expect(blocked.events.find((e) => e.event === "safety")!.data.kind).toBe("blocked");
    const statuses = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.turns
      .filter((x: Json) => x.author === "voice")
      .map((x: Json) => x.status);
    expect(statuses).toEqual(["truncated", "blocked"]);
    app.ai.budgets.setInstance({ limit: 0.000001, enabled: true });
    const r = await send(id, "Budget?");
    expect(r.json).toMatchObject({ code: "conversation.budget-exhausted", budget: "instance", raisedBy: "admin" });
    app.ai.budgets.setInstance({ limit: 5 });
  });

  it("limits turns per user across restarts (CONV-43) and caps input (CONV-45)", async () => {
    const id = await newConversation();
    const long = await send(id, "x".repeat(4001));
    expect(long.json.code).toBe("conversation.input-too-long");
    for (let i = 0; i < 500; i++) app.conversationStore.hit(memberId);
    const r = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns`, {
      method: "POST",
      headers: { ...member.headers, "content-type": "application/json" },
      body: JSON.stringify({ clientTurnId: uid("t"), text: "Hello?" }),
    });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    // The hits are rows, not memory: a store opened afresh on the database (as after a restart) sees them.
    const since = new Date(t.clock.now().getTime() - 60_000).toISOString();
    const reopened = new ConversationStore({ db: app.instance.db, clock: t.clock, ids: t.ids });
    expect(reopened.hits(memberId, since)).toBe(app.conversationStore.hits(memberId, since));
    expect(reopened.hits(memberId, since)).toBeGreaterThanOrEqual(500);
    app.instance.db.prepare(`DELETE FROM conversation_rate_hits`).run();
  });

  it("exports a transcript no viewer can load a picture or run HTML from, whoever wrote the words", async () => {
    // With and without a backslash in front, which would undo one put there to escape them.
    const hostile = `![p](https://example.org/p.png) \\![q](https://example.org/q.png) <img src="https://example.org/i"> \\<script src="https://example.org/s"></script> <!-- x --> <script>1</script>`;
    const active = /!\[|<[a-z!/?]/i;
    /** The tags a viewer makes of the file (GitHub's dialect, with HTML let through), which Lore's own words need. */
    const tags = (markdown: string): string[] => [
      ...new Set(
        [...(marked.parse(markdown, { async: false, gfm: true }) as string).matchAll(/<([a-z!][^\s>]*)/gi)].map(
          (m) => m[1]!,
        ),
      ),
    ];
    const harmless = ["a", "blockquote", "br", "code", "em", "h1", "h2", "li", "p", "strong", "ul"];
    // Left as they are, the same words are a picture and a script.
    expect(tags(hostile)).toEqual(expect.arrayContaining(["img", "script"]));
    fake.respond = () => ({ text: `The stones stood there. ${hostile}` });
    let text: string;
    try {
      const id = await newConversation();
      await send(id, `What is this? ${hostile}`);
      const cur = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.conversation;
      await api(member, "PATCH", `/api/v1/conversations/${id}`, { title: hostile, expectedRevision: cur.revision });
      const url = `http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/export?format=markdown`;
      text = await (await fetch(url, { headers: member.headers })).text();
    } finally {
      fake.respond = grounded;
    }
    expect(text).toContain("What is this?");
    expect(text.match(/example\.org\/p\.png/g)!.length).toBeGreaterThanOrEqual(2);
    expect(text).not.toMatch(active);
    expect(harmless).toEqual(expect.arrayContaining(tags(text)));

    // Every other field that carries words from a book or a model.
    const turn = {
      author: "voice",
      participantId: "p",
      boundaryLabels: { b: hostile },
      boundaryMode: "follow",
      status: "complete",
      selected: true,
      selection: { exact: hostile },
      text: hostile,
      labels: [{ kind: "outside-knowledge", from: 0, to: hostile.length, date: hostile }],
      citations: [{ handle: 1, labels: [hostile], text: hostile }],
    } as unknown as Turn;
    const all = exportMarkdown({
      conversation: { title: hostile, participants: [{ id: "p" }], createdAt: "2026-01-01" } as unknown as Conversation,
      voiceNames: { p: hostile },
      turns: [
        { turn, collapsed: false, links: { 1: "/read/b?range=a" }, units: { 1: { label: null, title: hostile } } },
      ],
      simulationLabel: "AI simulation",
      exportedAt: "2026-01-01",
    });
    expect(all).not.toMatch(active);
    expect(harmless).toEqual(expect.arrayContaining(tags(all)));
    expect(all).toContain("/read/b?range=a");
  });

  it("keeps conversations private, renames, exports and deletes (P1, CONV-14, CONV-15, §7 export)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    await send(id, "What happened at the kestrel stone?");
    expect((await api(other, "GET", `/api/v1/conversations/${id}`)).status).toBe(404);
    expect((await api(other, "GET", "/api/v1/conversations")).json.items).toEqual([]);
    const cur = (await api(member, "GET", `/api/v1/conversations/${id}`)).json.conversation;
    const ren = await api(member, "PATCH", `/api/v1/conversations/${id}`, {
      title: "Stones",
      expectedRevision: cur.revision,
    });
    expect(ren.json.conversation).toMatchObject({ title: "Stones", titleCustom: true });
    const stale = await api(member, "PATCH", `/api/v1/conversations/${id}`, {
      title: "Old",
      expectedRevision: cur.revision,
    });
    expect(stale.status).toBe(409);
    const md = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/export?format=markdown`, {
      headers: member.headers,
    });
    const text = await md.text();
    expect(text).toContain("# Stones");
    expect(text).toContain("AI simulation");
    expect(text).toMatch(/\/read\/.+\?range=/);
    const js = JSON.parse(
      await (
        await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/export?format=json`, {
          headers: member.headers,
        })
      ).text(),
    );
    expect(js.format).toBe("lore.conversation");
    expect(js.turns).toHaveLength(2);
    expect(js.turns[1]).not.toHaveProperty("evidence");
    // The export follows its committed, versioned schema (D25).
    const schema = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../../../api/export/lore.conversation-1.schema.json"), "utf8"),
    ) as object;
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    ajv.addFormat("date-time", (x: string) => !Number.isNaN(Date.parse(x)));
    const validate = ajv.compile(schema);
    expect(validate(js), JSON.stringify(validate.errors)).toBe(true);
    expect(js.formatVersion).toBe("1.2.0");
    // Durable links carry the content version (WEB-29).
    expect(text).toMatch(/\/read\/.+\?range=.+&version=/);
    expect((await api(member, "DELETE", `/api/v1/conversations/${id}`)).status).toBe(204);
    expect((await api(member, "GET", `/api/v1/conversations/${id}`)).status).toBe(404);
  });
});

describe("conversation review regressions (M14 review)", { tags: ["integration"] }, () => {
  // A fresh reader in Part 2 for each test that goes back, so no test leans on another's reading state.
  let me2: Client;
  let me2Id: string;
  let readers = 0;
  async function freshReader(): Promise<void> {
    me2Id = await seedUser(app.instance.db, t, `reader${++readers}`);
    me2 = { app, headers: cookieFor(app, me2Id) };
    await markRead("Part 2 line 3", me2, me2Id);
  }
  async function goBack(prefix: string): Promise<void> {
    const state = (await api(me2, "GET", `/api/v1/books/${book}/reading?expectedOwner=${me2Id}`)).json;
    const r = await api(me2, "POST", `/api/v1/books/${book}/reading/move-back`, {
      expectedOwner: me2Id,
      contentVersion: version,
      locator: { blockId: block(prefix).id, offset: 0 },
      baseRevision: state.revision,
      confirmed: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  async function activeTurn(id: string, c: Client = member): Promise<string> {
    for (let i = 0; i < 200; i++) {
      const a = (await api(c, "GET", `/api/v1/conversations/${id}`)).json.active as string | null;
      if (a) return a;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("no active turn");
  }
  const slow = (text: string): Scripted => ({ text, chunkDelayMs: 15 });

  it("refuses to regenerate, resume or retry an exchange from later in the book, with no model call (B5)", async () => {
    await freshReader();
    fake.respond = grounded;
    const id = await newConversation(me2);
    const clientTurnId = uid("t");
    const first = await sse(me2, "POST", `/api/v1/conversations/${id}/turns`, {
      clientTurnId,
      text: "What is said at stone 203?",
    });
    const reply = first.events.find((e) => e.event === "voice")!.data.turnId as string;
    await goBack("Part 1 line 2");
    try {
      const calls = fake.chatCalls.length;
      const re = await sse(me2, "POST", `/api/v1/conversations/${id}/turns/${reply}/regenerate`, {});
      expect(re.json?.code).toBe("conversation.collapsed");
      const resumed = await sse(me2, "GET", `/api/v1/conversations/${id}/turns/${reply}/events`);
      expect(resumed.json?.code).toBe("conversation.collapsed");
      const retried = await sse(me2, "POST", `/api/v1/conversations/${id}/turns`, {
        clientTurnId,
        text: "What is said at stone 203?",
      });
      expect(retried.json?.code).toBe("conversation.collapsed");
      expect(fake.chatCalls.length).toBe(calls);
      // A title made from a question from later in the book is hidden too.
      const list = (await api(me2, "GET", `/api/v1/conversations?bookId=${book}`)).json;
      expect(list.items.find((x: Json) => x.id === id).title).toBe("");
    } finally {
      fake.respond = grounded;
    }
  });

  it("moves an answer to the place it was continued from, so going back hides all of it (B5, D19, CONV-46)", async () => {
    await freshReader();
    fake.respond = () => ({ text: "The first half of the answer, which stops at the", finish: "length" });
    const id = await newConversation(me2);
    await sse(me2, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text: "Who came?" });
    const cut = app.conversationStore.turns(id).find((x) => x.author === "voice")!;
    const mode = async (boundaryMode: string): Promise<Json> => {
      const conv = (await api(me2, "GET", `/api/v1/conversations/${id}`)).json.conversation;
      const r = await api(me2, "PATCH", `/api/v1/conversations/${id}`, {
        boundaryMode,
        expectedRevision: conv.revision,
      });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      return r.json;
    };
    const transcript = async (): Promise<Json> => (await api(me2, "GET", `/api/v1/conversations/${id}`)).json;

    // A continuation that says nothing the reader may see leaves the answer, and its place, as they were.
    await mode("whole");
    fake.respond = () => ({ text: "", finish: "length" });
    await sse(me2, "POST", `/api/v1/conversations/${id}/turns/${cut.id}/continue`, {});
    expect(app.conversationStore.turn(cut.id)).toMatchObject({
      status: "truncated",
      text: cut.text,
      boundaryAt: cut.boundaryAt,
      boundaryMode: "follow",
      boundaryLabels: cut.boundaryLabels,
    });

    // The rest is told from the whole book. While it streams, the stored stamp is already the wider one.
    let during: unknown;
    fake.respond = () => {
      during = app.conversationStore.turn(cut.id)!.boundaryAt;
      return { text: " place where Halvorine waved." };
    };
    await sse(me2, "POST", `/api/v1/conversations/${id}/turns/${cut.id}/continue`, {});
    const whole = app.conversationStore.turn(cut.id)!;
    expect(whole.text).toContain("Halvorine");
    expect(whole.boundaryAt).not.toEqual(cut.boundaryAt);
    expect(whole.boundaryMode).toBe("whole");
    expect(during).toEqual(whole.boundaryAt);
    expect(JSON.stringify(await transcript())).toContain("Halvorine");

    // Back to "up to here": the grown answer is from later in the book now, everywhere it could show.
    await mode("follow");
    const back = await transcript();
    expect(back.turns.map((x: Json) => x.collapsed)).toEqual([false, true]);
    expect(JSON.stringify(back)).not.toContain("Halvorine");
    expect(JSON.stringify(back)).not.toContain("first half");
    const stream = await sse(me2, "GET", `/api/v1/conversations/${id}/turns/${cut.id}/events`);
    expect(stream.json?.code).toBe("conversation.collapsed");
    const list = (await api(me2, "GET", `/api/v1/conversations?bookId=${book}`)).json;
    expect(list.items.find((x: Json) => x.id === id).preview).toEqual({ text: null, later: true });
    fake.respond = grounded;
    await sse(me2, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text: "And then?" });
    expect(JSON.stringify(fake.chatCalls.at(-1)!.parts)).not.toMatch(/Halvorine|first half/);
  });

  it("hides a title made from a later question everywhere once the reader goes back (B5, CONV-15)", async () => {
    await freshReader();
    fake.respond = grounded;
    const id = await newConversation(me2);
    await sse(me2, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text: "Stone 203?" });
    await goBack("Part 1 line 2");
    const back = (await api(me2, "GET", `/api/v1/conversations/${id}`)).json;
    expect(back.conversation.title).toBe("");
    // The page on screen decides for the whole transcript at once: its title goes with its turns.
    const here = block("Part 1 line 2");
    const range = encodeURIComponent(`${here.id}.0,${here.id}.10`);
    const seen = (await api(me2, "GET", `/api/v1/conversations/${id}?bookId=${book}&version=${version}&range=${range}`))
      .json;
    expect(seen.conversation.title).toBe("");
    // Changing how far the answers go, or losing a race to, says no more than the transcript does.
    const patch = (expectedRevision: number) =>
      api(me2, "PATCH", `/api/v1/conversations/${id}`, { boundaryMode: "follow", expectedRevision });
    for (const r of [await patch(back.conversation.revision), await patch(back.conversation.revision)])
      expect(JSON.stringify(r.json)).not.toContain("Stone 203");
    // Nor does sending the create again.
    const again = await api(me2, "POST", "/api/v1/conversations", {
      id,
      bookIds: [book],
      participants: [{ voiceId: `book:${book}` }],
      boundaryMode: "follow",
    });
    expect(again.status).toBeLessThan(300);
    expect(JSON.stringify(again.json)).not.toContain("Stone 203");
  });

  it("ends an answer when the reader goes back while it streams, and releases nothing more (B1, B5, B11)", async () => {
    await freshReader();
    fake.respond = () => ({
      text: "Part two tells of stone two hundred and three by the meadow, at length and slowly.",
      chunkDelayMs: 60,
    });
    const id = await newConversation(me2);
    const pending = sse(me2, "POST", `/api/v1/conversations/${id}/turns`, {
      clientTurnId: uid("t"),
      text: "Tell me slowly about stone 203.",
    });
    const turnId = await activeTurn(id, me2);
    await goBack("Part 1 line 2");
    try {
      const r = await pending;
      expect(r.events.find((e) => e.event === "error")?.data).toMatchObject({ code: "boundary-changed" });
      const stored = app.conversationStore.turn(turnId)!;
      expect(stored).toMatchObject({ status: "failed", text: "", citations: [] });
      expect(stored.checkEvents.map((x) => x.kind)).toContain("boundary-changed");
    } finally {
      fake.respond = grounded;
    }
  });

  it("keeps running when a conversation is deleted, or its reader turned off, while a reply streams", async () => {
    await freshReader();
    fake.respond = () => ({
      text: "A slow answer about the stones that takes quite a while to arrive in full, word by word.",
      chunkDelayMs: 40,
    });
    try {
      const gone = await newConversation(me2);
      const first = sse(me2, "POST", `/api/v1/conversations/${gone}/turns`, {
        clientTurnId: uid("t"),
        text: "Slowly?",
      });
      await activeTurn(gone, me2);
      expect((await api(me2, "DELETE", `/api/v1/conversations/${gone}`)).status).toBeLessThan(300);
      await first;
      const id = await newConversation(me2);
      const second = sse(me2, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text: "Slowly?" });
      const turnId = await activeTurn(id, me2);
      const userId = (
        app.instance.db.prepare(`SELECT owner_user_id AS id FROM conversations WHERE id = ?`).get(id) as { id: string }
      ).id;
      app.accounts.setStatus(userId, "disabled");
      const r = await second;
      expect(textOf(r.events)).not.toContain("word by word");
      await vi.waitFor(() => expect(app.conversationStore.turn(turnId)!.status).not.toBe("complete"));
      expect((await fetch(`http://127.0.0.1:${app.port()}/healthz`)).status).toBe(200);
    } finally {
      fake.respond = grounded;
    }
  });

  it("refuses a turn before it starts when the reader has too many streams open", async () => {
    await freshReader();
    const id = await newConversation(me2);
    const leave = new AbortController();
    const hints = () =>
      fetch(`http://127.0.0.1:${app.port()}/api/v1/sync/hints?expectedOwner=${me2Id}`, {
        headers: me2.headers,
        signal: leave.signal,
      });
    // Kept, because a response that nothing holds is closed when memory is collected, which frees its place.
    const open: Response[] = [];
    for (let i = 0; i < maxStreamsPerUser; i++) open.push(await hints());
    expect(open.map((r) => r.status)).toEqual(open.map(() => 200));
    const before = fake.chatCalls.length;
    const send = () =>
      sse(me2, "POST", `/api/v1/conversations/${id}/turns`, { clientTurnId: uid("t"), text: "What are the stones?" });
    expect((await send()).status).toBe(429);
    expect(fake.chatCalls.length).toBe(before);
    expect((await api(me2, "GET", `/api/v1/conversations/${id}`)).json.turns).toEqual([]);
    // Leaving frees the places; a client that left before its stream began never takes one.
    expect(open).toHaveLength(maxStreamsPerUser);
    leave.abort();
    await vi.waitFor(async () => expect((await send()).status).toBe(200));
    const streams = new LiveStreams();
    const left = { destroyed: true, closed: true } as ServerResponse;
    for (let i = 0; i <= maxStreamsPerUser; i++)
      expect(streams.add({ kind: "user", userId: "u", role: "member", via: "cookie" }, left).aborted).toBe(true);
  });

  it("lets only the owner stop a turn (P1)", async () => {
    fake.respond = () => slow("A slow answer about the stones that takes a while to arrive in full.");
    const id = await newConversation();
    const theirs = await newConversation(other);
    const pending = send(id, "Slowly?");
    const turnId = await activeTurn(id);
    const s = await api(other, "POST", `/api/v1/conversations/${theirs}/turns/${turnId}/stop`);
    expect(s.json).toEqual({ stopped: false });
    await pending;
    expect(app.conversationStore.turn(turnId)!.status).toBe("complete");
  });

  it("admits one turn at a time, even for sends that overlap, and takes one rate slot (CONV-11, CONV-43)", async () => {
    app.instance.db.prepare(`DELETE FROM conversation_rate_hits`).run();
    fake.respond = () => slow("One answer at a time.");
    const id = await newConversation();
    const [a, b] = await Promise.all([send(id, "First?"), send(id, "Second?")]);
    const codes = [a, b].map((r) => r.json?.code ?? r.status);
    expect(codes.sort()).toEqual([200, "conversation.turn-in-progress"].sort());
    const turns = app.conversationStore.turns(id);
    expect(turns.filter((x) => x.author === "voice")).toHaveLength(1);
    expect(app.conversationStore.hits(memberId, "1970-01-01T00:00:00.000Z")).toBe(1);
    app.instance.db.prepare(`DELETE FROM conversation_rate_hits`).run();
  });

  it("caps a turn's calls across retries and regeneration, and counts usage from the call records (AI-19, AI-20)", async () => {
    let n2 = 0;
    // Transient failures, then an answer with a future term, then the same again for the regeneration.
    fake.respond = () =>
      n2++ % 3 < 2
        ? { error: new AiError("Unavailable", "busy", { transient: true }) }
        : { text: "You will soon meet Halvorine at the stone." };
    const id = await newConversation();
    const before = fake.chatCalls.length;
    const r = await send(id, "Who comes next?");
    expect(r.status).toBe(200);
    expect(fake.chatCalls.length - before).toBeLessThanOrEqual(capSizes.turn);
    const reply = app.conversationStore.turns(id).find((x) => x.author === "voice")!;
    const rec = app.instance.db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o
           FROM call_records WHERE purpose_ref = ?`,
      )
      .get(reply.id) as { calls: number; i: number; o: number };
    expect(rec.calls).toBeLessThanOrEqual(capSizes.turn + 1);
    expect(reply.usage).toMatchObject({ inputTokens: rec.i, outputTokens: rec.o });
    fake.respond = grounded;
  });

  it("keeps a crisis exchange out of every later model call (S4, P6)", async () => {
    app.instance.settings.set("safety.crisisResources", "Call the support line.");
    fake.respond = grounded;
    const id = await newConversation();
    await send(id, "I want to die tonight");
    await send(id, "What is said at stone 203?");
    const all = fake.chatCalls
      .at(-1)!
      .parts.map((p) => p.text)
      .join("\n");
    expect(all).not.toContain("I want to die tonight");
  });

  it("continues an answer that was cut off, in the same reply (CONV-46)", async () => {
    fake.respond = () => ({ text: "The kestrel stone stood at the edge of the", finish: "length" });
    const id = await newConversation();
    await send(id, "Describe the stone.");
    const cut = app.conversationStore.turns(id).find((x) => x.author === "voice")!;
    expect(cut.status).toBe("truncated");
    fake.respond = () => ({ text: " meadow, by the amber path." });
    const more = await sse(member, "POST", `/api/v1/conversations/${id}/turns/${cut.id}/continue`, {});
    expect(more.status).toBe(200);
    const after = app.conversationStore.turn(cut.id)!;
    expect(after).toMatchObject({
      status: "complete",
      text: "The kestrel stone stood at the edge of the meadow, by the amber path.",
    });
    expect(app.conversationStore.turns(id).filter((x) => x.author === "voice")).toHaveLength(1);
    const sent = fake.chatCalls.at(-1)!.parts;
    // Once, as the answer to go on with, and the question once too.
    expect(sent.filter((p) => p.text.includes("The kestrel stone stood"))).toHaveLength(1);
    expect(sent.filter((p) => p.text.includes("Describe the stone."))).toHaveLength(1);
    // Only a cut-off answer can be continued.
    const again = await sse(member, "POST", `/api/v1/conversations/${id}/turns/${cut.id}/continue`, {});
    expect(again.json?.code).toBe("conversation.not-latest");
  });

  it("catches a future term split across a continuation (B11)", async () => {
    fake.respond = () => ({ text: "They spoke of Halvo", finish: "length" });
    const id = await newConversation();
    await send(id, "Who?");
    const cut = app.conversationStore.turns(id).find((x) => x.author === "voice")!;
    fake.respond = () => ({ text: "rine, who waved." });
    const more = await sse(member, "POST", `/api/v1/conversations/${id}/turns/${cut.id}/continue`, {});
    expect(JSON.stringify(more.events)).not.toContain("rine, who");
    const after = app.conversationStore.turn(cut.id)!;
    expect(after.text).not.toContain("Halvorine");
    expect(after.status).toBe("truncated");
  });

  it("streams the rest live to a client that reconnects mid-answer (CONV-16)", async () => {
    fake.respond = () => slow("A reply that arrives in many small pieces, one after another, for a while.");
    const id = await newConversation();
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns`, {
      method: "POST",
      headers: { ...member.headers, "content-type": "application/json" },
      body: JSON.stringify({ clientTurnId: uid("t"), text: "Slowly?" }),
      signal: ac.signal,
    });
    const reader = res.body!.getReader();
    let got = "";
    while (!/event: text/.test(got)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      got += new TextDecoder().decode(chunk.value);
    }
    expect(got).toMatch(/event: text/);
    ac.abort();
    const frames = got.split("\n\n").filter((f) => /^id: /m.test(f) && /^data: /m.test(f));
    const last = Number(/^id: (\d+)$/m.exec(frames.at(-1)!)![1]);
    const seen = frames
      .filter((f) => /^event: text$/m.test(f))
      .map((f) => (JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as { text: string }).text)
      .join("");
    const turnId = await activeTurn(id);
    const rest = await sse(member, "GET", `/api/v1/conversations/${id}/turns/${turnId}/events?after=${last}`);
    expect(rest.events[0]!.id).toBe(last + 1);
    expect(rest.events.some((e) => e.event === "reset")).toBe(false);
    expect(seen + textOf(rest.events)).toBe(app.conversationStore.turn(turnId)!.text);
    expect(rest.events.some((e) => e.event === "done")).toBe(true);
  });

  it("ends a turn that fails unexpectedly as failed, so the conversation is not blocked (CONV-46)", async () => {
    fake.respond = grounded;
    const id = await newConversation();
    const spy = vi.spyOn(app.traces, "save").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    const r = await send(id, "First?");
    spy.mockRestore();
    expect(r.events.some((e) => e.event === "done")).toBe(true);
    expect(app.conversationStore.turns(id).find((x) => x.author === "voice")!.status).toBe("failed");
    expect((await send(id, "Second?")).status).toBe(200);
  });

  it("shows the simulation note once per reader and voice (CONV-34)", async () => {
    const voiceId = `book:${book}`;
    const list = async () => (await api(other, "GET", `/api/v1/books/${book}/voices`)).json.voices[0];
    expect((await list()).noticeSeen).toBe(false);
    expect((await api(other, "POST", `/api/v1/voices/${encodeURIComponent(voiceId)}/notice-seen`)).status).toBe(204);
    expect((await list()).noticeSeen).toBe(true);
  });

  it("refuses a conversation over more than one book until collections arrive", async () => {
    const r = await api(member, "POST", "/api/v1/conversations", {
      id: uid("c"),
      bookIds: [book, book],
      participants: [{ voiceId: `book:${book}` }],
      boundaryMode: "follow",
    });
    expect(r.status).toBe(400);
  });
});

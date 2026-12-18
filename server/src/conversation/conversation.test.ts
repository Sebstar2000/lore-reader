// SPDX-License-Identifier: AGPL-3.0-only
// The conversation API and turn pipeline (conversation §10, deterministic): a scripted provider, a real
// book, reading state and boundary. No model calls leave the process.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import { chatModel, FakeAdapter, type Scripted } from "../testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, readingBasis } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";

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

async function markRead(prefix: string): Promise<void> {
  const r = await api(member, "POST", `/api/v1/books/${book}/reading/mark-read`, {
    expectedOwner: memberId,
    basis: await readingBasis(member, memberId, book),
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
    const stored = (await api(member, "GET", `/api/v1/conversations/${id}`)).json;
    expect(stored.turns.map((x: Json) => x.collapsed)).toEqual([true, true]);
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
    // A client that saw only the first two events picks up from there, by header or parameter.
    const cut = all[1]!.id;
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns/${turnId}/events`, {
      headers: { ...member.headers, "last-event-id": String(cut) },
    });
    const rest = (await res.text()).split("\n\n").filter((f) => /^id: /m.test(f));
    expect(rest.length).toBe(all.filter((e) => e.id > cut).length);
    const byParam = await sse(member, "GET", `/api/v1/conversations/${id}/turns/${turnId}/events?after=${cut}`);
    expect(byParam.events.map((e) => e.id)).toEqual(all.filter((e) => e.id > cut).map((e) => e.id));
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
    app.instance.db.prepare(`DELETE FROM conversation_rate_hits`).run();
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
    expect((await api(member, "DELETE", `/api/v1/conversations/${id}`)).status).toBe(204);
    expect((await api(member, "GET", `/api/v1/conversations/${id}`)).status).toBe(404);
  });
});

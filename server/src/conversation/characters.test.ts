// SPDX-License-Identifier: AGPL-3.0-only
// Character voices end to end (M18; CONV-1 to CONV-4, FIC-2, FIC-4, BND-22, BND-23) on a real instance:
// the synthetic story through the scripted extraction, real conversations through the routes, and a chat
// model that records what it was given. What a character is not given it cannot tell, so these check the
// context, not the wording of an answer.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assembler } from "../context/assemble.ts";
import { api } from "../testing/library.ts";
import { syntheticCast } from "../testing/narrative.ts";
import {
  asker,
  endOf,
  extracted,
  readTo,
  stopWorlds,
  synthetic,
  turn,
  world,
  type World,
} from "../testing/story-world.ts";
import type { VoiceListing } from "./engine.ts";

afterEach(stopWorlds);

const voicesOf = async (w: World, bookId: string): Promise<VoiceListing[]> => {
  const r = await api(w.admin, "GET", `/api/v1/books/${bookId}/voices`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.voices as VoiceListing[];
};
const named = (v: VoiceListing[], name: string): VoiceListing | undefined =>
  v.find((x) => x.identityKind === "character" && x.displayName.includes(name));

describe("character voices on the synthetic story", { tags: ["integration"], timeout: 60_000 }, () => {
  it("refuse a character not yet present, and one the reader has gone back before (FIC-2, BND-18)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    const view = w.app.text.view(bookId);
    const seq = (quote: string): number => endOf(view, quote).seq;
    const aunt = w.app.ingestion.knowledge
      .source()
      .entities(bookId, version)
      .find((e) => e.name.includes("Merriwen"))!;
    const voiceId = `entity:${bookId}:${aunt.id}`;

    // Named in chapter I, and only named, up to chapter VIII.
    await readTo(w, bookId, version, seq("Toverin Haske was Red Callow"));
    const before = await voicesOf(w, bookId);
    expect(named(before, "Ilsabet")).toBeDefined();
    expect(named(before, "Merriwen")).toBeUndefined();
    expect(await ask(voiceId, "Are you coming?")).toMatchObject({
      status: 409,
      code: "conversation.voice-unavailable",
    });

    await readTo(w, bookId, version, seq("The roads told me it was time"));
    expect(named(await voicesOf(w, bookId), "Merriwen")?.id).toBe(voiceId);
    const there = await ask(voiceId, "How was the road?");
    expect(there.status).toBe(200);
    expect(there.system).toContain("Merriwen");

    // Going back takes her away again, in the listing and in the conversation already begun.
    await readTo(w, bookId, version, seq("Toverin Haske was Red Callow"), true);
    expect(named(await voicesOf(w, bookId), "Merriwen")).toBeUndefined();
    expect(await turn(w, there.conversationId, "Still there?")).toMatchObject({
      status: 409,
      code: "conversation.voice-unavailable",
    });
    // The conversation is still the reader's: it lists no name for a voice they have not met here.
    const t = await api(w.admin, "GET", `/api/v1/conversations/${there.conversationId}`);
    expect(t.status).toBe(200);
    expect(JSON.stringify(t.json.voices)).not.toContain("Merriwen");
    const md = await fetch(
      `http://127.0.0.1:${w.app.port()}/api/v1/conversations/${there.conversationId}/export?format=markdown`,
      { headers: w.admin.headers },
    );
    expect(md.status).toBe(200);
    const text = await md.text();
    expect(text).toContain("A character");
    expect(text).not.toContain("Merriwen");
  });

  it("give a character only what they were there for or were told (FIC-4, BND-22, BND-23)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    const view = w.app.text.view(bookId);
    await readTo(w, bookId, version, endOf(view, "I would keep counting, if I were you").seq);
    const voices = await voicesOf(w, bookId);
    const question = "What was buried in the boathouse, and where is the true ledger?";
    const boathouse = /spade|three stones|oilskin|second ledger/;

    const book = await ask(`book:${bookId}`, question);
    const fenwick = await ask(named(voices, "Fenwick")!.id, question);
    const ilsabet = await ask(named(voices, "Ilsabet")!.id, question);
    for (const x of [book, fenwick, ilsabet]) expect(x.status).toBe(200);
    expect(book.context).toMatch(boathouse);
    expect(fenwick.context).toMatch(boathouse);
    expect(ilsabet.context).not.toBe("");
    expect(ilsabet.context).not.toMatch(boathouse);

    // Their own state and words, never the reader's dossier or recap (FIC-D4).
    for (const x of [fenwick, ilsabet]) {
      expect(x.context).toContain("narrative.character-state");
      expect(x.context).not.toContain("narrative.dossier");
      expect(x.context).not.toContain("narrative.recap");
    }
    // Fenwick was not in the harbour office for the first letter.
    const letter = await ask(named(voices, "Fenwick")!.id, "What did the note about the Saltmarsh oil say?");
    expect(letter.context).not.toContain("not forty casks but sixty");
  });

  it("follow what an admin says of a real person, in the list, an open conversation and the book's own voice", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    await readTo(w, bookId, version, endOf(w.app.text.view(bookId), "I would keep counting, if I were you").seq);
    const ilsabet = named(await voicesOf(w, bookId), "Ilsabet")!.id;
    const open = await ask(ilsabet, "Good evening.");
    expect(open.status).toBe(200);
    const classify = (policyRole: string) =>
      api(w.admin, "PUT", `/api/v1/admin/books/${bookId}/people/${ilsabet.split(":")[2]!}`, {
        realPerson: "historical",
        policyRole,
      });
    expect((await ask(`book:${bookId}`, "Who is here?")).system).not.toContain("careful historian");
    expect((await classify("victim")).status).toBe(200);
    expect(named(await voicesOf(w, bookId), "Ilsabet")).toBeUndefined();
    expect((await turn(w, open.conversationId, "Still there?")).status).toBe(409);
    await classify("perpetrator");
    expect(named(await voicesOf(w, bookId), "Ilsabet")).toBeUndefined();
    const { system } = await ask(`book:${bookId}`, "Who is here?");
    expect(system).toContain("careful historian");
    // The admin knows the whole book and the reader may not yet: the model is not told that there is one (B4).
    expect(system).not.toContain("is about someone who did serious harm");
    // Only an admin's word for this book gives a perpetrator a voice, and that voice may not soften it (S3).
    await api(w.admin, "PUT", `/api/v1/admin/books/${bookId}/policy`, { perpetratorEnabled: true });
    const enabled = named(await voicesOf(w, bookId), "Ilsabet")!.id;
    expect((await ask(enabled, "Why?")).system).toContain("Do not excuse it, play it down");
  });

  it("tell a character nothing of a chapter they are not in, its title included (BND-22)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    await readTo(w, bookId, version, endOf(w.app.text.view(bookId), "He did not dig").seq);
    const book = await ask(`book:${bookId}`, "Where is the true ledger?");
    const ilsabet = await ask(named(await voicesOf(w, bookId), "Ilsabet")!.id, "Where is the true ledger?");
    expect(ilsabet.status).toBe(200);
    expect(book.system).toMatch(/boathouse/i);
    expect(ilsabet.system + ilsabet.context).not.toMatch(/boathouse/i);
  });

  it("start with someone met on the page on screen, as the voice list offers them (BND-34, WEB-27)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const view = w.app.text.view(bookId);
    const last = endOf(view, "Toverin Haske was Red Callow").seq;
    const met = view.blocks.findIndex((x) => x.seq > last && view.counts(x.seq) && x.text.includes("Merriwen"));
    await readTo(w, bookId, version, met - 1);
    const block = view.blocks[met]!;
    const range = { start: { blockId: block.id, offset: 0 }, end: { blockId: block.id, offset: block.text.length } };
    const q = new URLSearchParams({
      version,
      range: `${block.id}.0,${block.id}.${block.text.length}`,
    });
    expect(named(await voicesOf(w, bookId), "Merriwen")).toBeUndefined();
    const listed = await api(w.admin, "GET", `/api/v1/books/${bookId}/voices?${q}`);
    const voiceId = named(listed.json.voices as VoiceListing[], "Merriwen")!.id;
    const create = (id: string, extra: object) =>
      api(w.admin, "POST", "/api/v1/conversations", { id, bookIds: [bookId], participants: [{ voiceId }], ...extra });
    expect((await create("conv_page_0001", {})).json.code).toBe("conversation.voice-unavailable");
    const position = { bookId, contentVersion: version, range };
    expect((await create("conv_page_0002", { position })).status).toBe(201);
  });

  it("refuse a passage the character was not there for (BND-22)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    const view = w.app.text.view(bookId);
    await readTo(w, bookId, version, endOf(view, "I would keep counting, if I were you").seq);
    const c = await ask(named(await voicesOf(w, bookId), "Ilsabet")!.id, "Good evening.");
    const dug = view.blocks[endOf(view, "He did not dig").seq]!;
    const res = await api(w.admin, "POST", `/api/v1/conversations/${c.conversationId}/turns`, {
      clientTurnId: "turn_passage_0001",
      text: "What does this mean?",
      selection: { bookId, start: { blockId: dug.id, offset: 0 }, end: { blockId: dug.id, offset: 20 } },
    });
    expect(res.json.code).toBe("context.selection-outside-horizon");
  });

  it("are not shown an earlier reply that rests on what they no longer know, nor asked to go on with it (B10)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    await readTo(w, bookId, version, endOf(w.app.text.view(bookId), "I was fond of you, Ilsabet").seq);
    const id = named(await voicesOf(w, bookId), "Ilsabet")!.id;
    const first = await asker(w)(id, "What did you find out about the casks?");
    const store = w.app.conversationStore;
    const reply = store.turns(first.conversationId).find((t) => t.author === "voice")!;
    expect(reply.evidence!.facts.length).toBeGreaterThan(0);
    expect(store.history(first.conversationId, 10)[1]!.evidence).toEqual(reply.evidence);
    const heard = async (): Promise<boolean> => {
      await turn(w, first.conversationId, "And then?");
      return w.fake.chatCalls.at(-1)!.parts.some((p) => p.kind === "history" && p.text === reply.text);
    };
    expect(await heard()).toBe(true);
    // As after a better extraction that finds one of those facts was never theirs to know.
    for (const t of store.turns(first.conversationId))
      if (t.author === "voice") store.updateTurn(t.id, { evidence: { ...reply.evidence!, facts: ["fct_gone"] } });
    expect(await heard()).toBe(false);
    const last = store.turns(first.conversationId).findLast((t) => t.author === "voice")!;
    store.updateTurn(last.id, { status: "truncated", evidence: { ...reply.evidence!, facts: ["fct_gone"] } });
    const calls = w.fake.chatCalls.length;
    const more = await api(
      w.admin,
      "POST",
      `/api/v1/conversations/${first.conversationId}/turns/${last.id}/continue`,
      {},
    );
    expect(more).toMatchObject({ status: 409, json: { code: "context.draft-outdated" } });
    expect(w.fake.chatCalls.length).toBe(calls);
  });

  it("are sent nothing when what they may know changed while the context was put together (B10, D26)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    await readTo(w, bookId, version, endOf(w.app.text.view(bookId), "I was fond of you, Ilsabet").seq);
    const id = named(await voicesOf(w, bookId), "Ilsabet")!.id;
    const c = await asker(w)(id, "Good evening.");
    const calls = w.fake.chatCalls.length;
    const assemble = Assembler.prototype.assemble;
    const spy = vi.spyOn(Assembler.prototype, "assemble").mockImplementation(async function (this: Assembler, x) {
      const a = await assemble.call(this, x);
      return { ...a, evidence: { ...a.evidence!, facts: ["fct_withdrawn"] } };
    });
    try {
      await turn(w, c.conversationId, "What did you find out about the casks?");
    } finally {
      spy.mockRestore();
    }
    expect(w.fake.chatCalls.length).toBe(calls);
    const last = w.app.conversationStore.turns(c.conversationId).findLast((t) => t.author === "voice")!;
    expect(last).toMatchObject({ status: "failed", text: "" });
  });

  it("still have what an ordinary question needs, and what the reveal says of them (FIC-4)", async () => {
    const w = await world(syntheticCast);
    const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
    const ask = asker(w);
    const view = w.app.text.view(bookId);
    await readTo(w, bookId, version, endOf(view, "I was fond of you, Ilsabet").seq);
    const voices = await voicesOf(w, bookId);
    const ilsabet = named(voices, "Ilsabet")!.id;
    // What she was told, did and said herself, in scenes shared with someone the reader knows more about.
    for (const [question, has] of [
      ["When is your aunt coming?", /Aunt Merriwen never says exactly when/],
      ["What did you find out about the casks?", /I wanted air|counted the casks/],
      ["Was your brother a fool to stop speaking to you?", /I was a fool to stop speaking to you/],
    ] as const)
      expect((await ask(ilsabet, question)).context, question).toMatch(has);
    // Fenwick speaks where he is shown to be the Grey Factor, so he is given it when asked; and no voice is
    // left to deny a link its passages do not settle.
    const fenwick = await ask(named(voices, "Fenwick")!.id, "Are you the Grey Factor?");
    expect(fenwick.context).toMatch(/revealed to be the same/);
    expect(fenwick.system).toContain("do not answer yes, do not guess and do not deny it");
  });
});

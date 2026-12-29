// SPDX-License-Identifier: AGPL-3.0-only
// The AI check at import (LIB-12, LIB-16, LIB-20 to LIB-22, LIB-26) on a real instance with a scripted
// model: what it corrects, what it may not, and that an import works the same without it. No live calls.
import { afterEach, describe, expect, it } from "vitest";
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import { AiError } from "../ai/types.ts";
import type { App } from "../app.ts";
import { chatModel, FakeAdapter, type Scripted } from "../testing/ai.ts";
import { cookieFor, startTestApp, testEnv } from "../testing/harness.ts";
import { api, type Client, importBook, type Json, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { confidentReport } from "./imports.ts";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
});

const say = (kind: string, confidence = 0.95): Scripted => ({ text: JSON.stringify({ kind, confidence }) });
const asked = (req: ChatRequest): string => req.parts.map((p) => p.text).join("\n");
const isBook = (req: ChatRequest): boolean => asked(req).includes("What kind of book is this?");
const titleOf = (req: ChatRequest): string => /^Section title: (.*)$/m.exec(asked(req))?.[1] ?? "";

type Answers = Record<string, Scripted> & { book?: Scripted };
/** Answers by section title; every other section is main text, and the book is fiction. */
const answering =
  (a: Answers) =>
  (req: ChatRequest): Scripted =>
    isBook(req) ? (a.book ?? say("fiction")) : (a[titleOf(req)] ?? say("main"));

async function start(answers: Answers | null): Promise<{ app: App; admin: Client; fake: FakeAdapter }> {
  const t = testEnv({ LORE_INGESTION__AUTO_TIER: "readable" });
  const fake = new FakeAdapter();
  const app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  stops.push(async () => {
    await app.stop("test");
    t.cleanup();
  });
  if (answers) {
    fake.respond = answering(answers);
    const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
    app.ai.providers.setSecret(p.id, "test-key");
    app.ai.catalogue.put(chatModel("fake:chat-a"));
    app.ai.providers.bind({ role: "extract", providerId: p.id, modelId: "fake:chat-a" }, null);
  }
  const { id } = app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string };
  return { app, admin: { app, headers: cookieFor(app, id) }, fake };
}

const para = (s: string, n: number): string =>
  Array.from(
    { length: n },
    (_, i) => `<p>${s} It was the ${i + 1}th such day on the river, and the boats lay still.</p>`,
  ).join("");
/** Four chapters and, after them, a sketch of the author that the rules take for main text. */
const book = (o: { subject?: string } = {}): Buffer =>
  buildEpub({
    title: "The Quiet Weir",
    identifier: "urn:lore-test:weir",
    ...(o.subject ? { metadataExtra: `<dc:subject>${o.subject}</dc:subject>` } : {}),
    chapters: [
      ...["One", "Two", "Three", "Four"].map((x, i) => ({
        id: `c${i}`,
        title: `The ${x} Bridge`,
        body: para("Tamsin Reed walked out along the weir.", 14),
      })),
      { id: "life", title: "The Writer at Home", body: para("The author of this tale was born by a mill.", 12) },
    ],
  });

const roles = (r: Json): string[] => r.sections.map((s: Json) => s.role);

describe("the AI check at import (LIB-20 to LIB-22)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("corrects a role the rules got wrong, proposes the profile, and says so in the report", async () => {
    const { admin, fake, app } = await start({ "The Writer at Home": say("back") });
    const up = await upload(admin, book(), "weir.epub");
    const r = up.json.report;
    expect(roles(r)).toEqual(["body", "body", "body", "body", "back"]);
    expect(r.sections[4]).toMatchObject({ aiCheck: "changed", confidence: 0.95 });
    expect(r.sections[4].reason).toContain("back matter");
    expect(r.sections[0]).toMatchObject({ aiCheck: "agreed" });
    expect(r.profile).toMatchObject({
      profileId: "fiction",
      policy: "progressive",
      modelCall: { kind: "fiction", confidence: 0.95 },
    });
    expect(r.aiCheck).toMatchObject({ calls: 6, sections: 5, changed: 1, bookKind: "fiction", stopped: null });
    // Samples only (C4): never a whole section.
    for (const c of fake.chatCalls) expect(asked(c).length).toBeLessThan(5000);
    // Every call is on record under its own purpose, paid by the reader who added the book.
    const calls = app.instance.db.prepare(`SELECT DISTINCT purpose FROM call_records`).all();
    expect(calls).toEqual([{ purpose: "import-check" }]);
  });

  it("keeps the rules' role, and asks for a look, when the answer is unsure", async () => {
    const { admin } = await start({ "The Writer at Home": say("back", 0.6), "The One Bridge": say("part") });
    const r = (await upload(admin, book({ subject: "Fiction" }), "weir.epub")).json.report;
    expect(roles(r)).toEqual(["body", "body", "body", "body", "body"]);
    expect(r.sections[4]).toMatchObject({ aiCheck: "unsure", confidence: 0.5 });
    // A chapter full of text is never a part divider, however sure the answer.
    expect(r.sections[0]).toMatchObject({ aiCheck: "unsure" });
    expect(confidentReport(r)).toBe(false);
  });

  it("does not believe answers that would take most of the book out", async () => {
    const { admin } = await start(
      Object.fromEntries(["One", "Two", "Three"].map((x) => [`The ${x} Bridge`, say("front")])),
    );
    const r = (await upload(admin, book(), "weir.epub")).json.report;
    expect(roles(r)).toEqual(["body", "body", "body", "body", "body"]);
    expect(r.aiCheck.changed).toBe(0);
    expect(r.aiCheck.stopped).toContain("most of the book");
  });

  it("converts the same source to the same text later without asking again (LIB-16)", async () => {
    const { admin, fake } = await start({ "The Writer at Home": say("back") });
    const rec = await importBook(admin, book(), "weir.epub");
    const calls = fake.chatCalls.length;
    // A model that would now say something else is not asked: the settled roles are the version's choices.
    fake.respond = answering({ "The Two Bridge": say("front") });
    const again = await api(admin, "POST", `/api/v1/books/${rec.result!.bookId}/reconvert`, {});
    expect(again.status).toBe(202);
    await admin.app.imports.idle();
    const now = (await api(admin, "GET", `/api/v1/imports/${again.json.id}`)).json;
    expect(now.report.contentVersion).toBe(rec.result!.contentVersion);
    expect(fake.chatCalls.length).toBe(calls);
  });

  it("asks nothing again after a check that stopped or was not used, and survives changed section keys", async () => {
    const stopped = new AiError("AuthFailed", "no");
    const most = Object.fromEntries(["One", "Two", "Three"].map((x) => [`The ${x} Bridge`, say("front")]));
    for (const answers of [() => ({ error: stopped }), answering(most)]) {
      const { admin, fake, app } = await start({});
      fake.respond = answers;
      const rec = await importBook(admin, book(), "weir.epub");
      const calls = fake.chatCalls.length;
      fake.respond = answering({ "The Writer at Home": say("back") });
      const again = async (): Promise<Json> => {
        const r = await api(admin, "POST", `/api/v1/books/${rec.result!.bookId}/reconvert`, {});
        await app.imports.idle();
        return (await api(admin, "GET", `/api/v1/imports/${r.json.id}`)).json;
      };
      const now = await again();
      expect(now.report.contentVersion).toBe(rec.result!.contentVersion);
      expect(fake.chatCalls.length).toBe(calls);
      await api(admin, "POST", `/api/v1/imports/${now.id}/cancel`);
      // A newer converter that names a section differently: the settled role goes, the book still converts.
      const row = app.instance.db.prepare(`SELECT choices FROM content_versions`).get() as { choices: string };
      const choices = JSON.parse(row.choices) as { sections: Record<string, unknown> };
      const [first, ...rest] = Object.entries(choices.sections);
      choices.sections = Object.fromEntries([["renamed", first![1]], ...rest]);
      app.instance.db.prepare(`UPDATE content_versions SET choices = ?`).run(JSON.stringify(choices));
      expect((await again()).status).toBe("awaiting-confirmation");
    }
  });

  it("keeps the report the same through edits, and the reader's role wins", async () => {
    const { admin, fake } = await start({ "The Writer at Home": say("back") });
    const up = (await upload(admin, book(), "weir.epub")).json;
    const calls = fake.chatCalls.length;
    const edited = await api(admin, "POST", `/api/v1/imports/${up.id}/preflight`, {
      revision: up.report.revision,
      edits: { sections: { [up.report.sections[4].key]: { role: "body" } } },
    });
    expect(roles(edited.json.report)).toEqual(["body", "body", "body", "body", "body"]);
    expect(edited.json.report.sections[4]).toMatchObject({ proposedRole: "back", aiCheck: "changed" });
    expect(edited.json.report.profile.profileId).toBe("fiction");
    expect(fake.chatCalls.length).toBe(calls);
  });

  it("drops the choices of a section whose split is taken back, so the book still converts", async () => {
    const { admin } = await start({});
    const bytes = buildEpub({
      title: "Two Halves",
      identifier: "urn:lore-test:halves",
      chapters: [
        {
          id: "c",
          title: "Whole",
          body: `${para("Tamsin Reed rowed on.", 12)}<h2>Second half</h2>${para("The tide turned.", 12)}`,
        },
      ],
    });
    const up = (await upload(admin, bytes, "halves.epub")).json;
    const split = up.report.sections[0].splitPoints[0].blockKey;
    const two = await api(admin, "POST", `/api/v1/imports/${up.id}/preflight`, {
      revision: up.report.revision,
      edits: { splits: [split] },
    });
    const done = await api(admin, "POST", `/api/v1/imports/${up.id}/confirm`, { revision: two.json.report.revision });
    const again = await api(admin, "POST", `/api/v1/books/${done.json.result.bookId}/reconvert`, {
      edits: { splits: [] },
    });
    await admin.app.imports.idle();
    const now = (await api(admin, "GET", `/api/v1/imports/${again.json.id}`)).json;
    expect(now.status).toBe("awaiting-confirmation");
    expect(now.report.sections).toHaveLength(1);
  });

  it("never fails an import: no model, a model that is down, a broken answer, or switched off", async () => {
    const plain = await start(null);
    const base = (await upload(plain.admin, book(), "weir.epub")).json.report;
    expect(base.aiCheck).toBeNull();

    const down = await start({});
    down.fake.respond = () => ({ error: new AiError("AuthFailed", "no") });
    const d = (await upload(down.admin, book(), "weir.epub")).json;
    expect(d.status).toBe("awaiting-confirmation");
    expect(roles(d.report)).toEqual(roles(base));
    expect(d.report.aiCheck).toMatchObject({ sections: 0, stopped: "the AI model could not be reached" });
    expect(down.fake.chatCalls.length).toBeLessThanOrEqual(6);

    const broken = await start({ "The Two Bridge": { text: "hello" }, "The Writer at Home": say("back") });
    const b = (await upload(broken.admin, book(), "weir.epub")).json.report;
    expect(b.sections[1].aiCheck).toBeNull();
    expect(roles(b)[4]).toBe("back");

    const off = await start({});
    expect((await api(off.admin, "PUT", "/api/v1/admin/library-settings", { aiCheck: false })).json.aiCheck).toBe(
      false,
    );
    expect((await upload(off.admin, book(), "weir.epub")).json.report.aiCheck).toBeNull();
    expect(off.fake.chatCalls).toHaveLength(0);
  });

  it("stops asking when the import is cancelled, and a late answer brings nothing back", async () => {
    const { app, admin, fake } = await start({});
    let id = "";
    let cancelled: Promise<unknown> | undefined;
    fake.respond = () => {
      cancelled ??= (() => {
        id = (app.instance.db.prepare(`SELECT id FROM imports`).get() as { id: string }).id;
        return api(admin, "POST", `/api/v1/imports/${id}/cancel`);
      })();
      return { ...say("main"), delayMs: 300 } as Scripted;
    };
    const up = await upload(admin, book(), "weir.epub");
    await cancelled;
    expect(up.json.status).toBe("cancelled");
    expect(up.json.report).toBeNull();
    expect(fake.chatCalls.length).toBeLessThanOrEqual(6);
  });

  it("never opens a book in full on the model's word against the metadata, or without a person (LIB-21, LIB-26)", async () => {
    const { admin } = await start({ book: say("philosophy") });
    const against = (await upload(admin, book({ subject: "Fiction" }), "weir.epub")).json.report;
    expect(against.profile).toMatchObject({ profileId: null, policy: "progressive" });
    expect(against.profile.note).toContain("disagree");
    const alone = (await upload(admin, book(), "weir2.epub", { allowDuplicate: "true" })).json.report;
    expect(alone.profile).toMatchObject({ profileId: "philosophy-essays", policy: "open" });
    expect(confidentReport({ ...alone, source: { ...alone.source, duplicates: [] } })).toBe(false);
    // Metadata that names two kinds: the model settles which, but a person still confirms.
    const two = book({ subject: "Fiction</dc:subject><dc:subject>Philosophy" });
    const tied = (await upload(admin, two, "weir3.epub", { allowDuplicate: "true" })).json.report;
    expect(tied.profile).toMatchObject({ profileId: "philosophy-essays", policy: "open" });
    expect(confidentReport({ ...tied, source: { ...tied.source, duplicates: [] } })).toBe(false);
    // Metadata and model agree on one kind: an importer job may confirm it.
    const both = (await upload(admin, book({ subject: "Philosophy" }), "weir4.epub", { allowDuplicate: "true" })).json;
    expect(confidentReport({ ...both.report, source: { ...both.report.source, duplicates: [] } })).toBe(true);
  });
});

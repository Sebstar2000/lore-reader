// SPDX-License-Identifier: AGPL-3.0-only
// The author voice, the stances and the content policy on a real instance (M22, PHIL-7, PHIL-8, PHIL-I3,
// CONV-35, SRV-43 to SRV-46): an invented book of essays with extracted ideas, and a scripted model. What
// a live model makes of the prompts is for the judged evals; these tests hold what the code must do.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import type { App } from "../app.ts";
import { chatModel, FakeAdapter, type Scripted } from "../testing/ai.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { essays, essaysEpub, ideasResponder } from "../testing/ideas.ts";
import { api, importBook, type Client, type Json } from "../testing/library.ts";
import { schemaErrors } from "../testing/openapi.ts";
import { buildEpub } from "../testing/zip.ts";

let t: TestEnv;
let app: App;
let admin: Client;
let book: string;
let n = 0;
const uid = (p: string): string => `${p}${String(++n).padStart(10, "0")}`;
const requests: ChatRequest[] = [];
let answer: (req: ChatRequest) => Scripted = grounded;

const partsOf = (req: ChatRequest, kind: string): string =>
  req.parts
    .filter((p) => p.kind === kind)
    .map((p) => p.text)
    .join("\n");

/** The text passages given, by number, without the ideas and snapshots before them. */
function passages(req: ChatRequest): { h: string; text: string }[] {
  const text = partsOf(req, "context").split("Passages and facts from the book").at(-1)!;
  return [...text.matchAll(/^\[(\d+)\](?: \([^)]*\))? (.*)$/gm)].map((m) => ({ h: m[1]!, text: m[2]! }));
}
function grounded(req: ChatRequest): { text: string } {
  const p = passages(req)[0];
  return p ? { text: `I wrote "${p.text.split(" ").slice(0, 5).join(" ")}" [${p.h}].` } : { text: "Nothing here." };
}

interface Ev {
  event: string;
  data: Json;
}
async function send(
  conversation: string,
  text: string,
  extra: Record<string, unknown> = {},
  path = `/api/v1/conversations/${conversation}/turns`,
): Promise<{ status: number; json?: Json; events: Ev[]; text: string }> {
  const res = await fetch(`http://127.0.0.1:${app.port()}${path}`, {
    method: "POST",
    headers: { ...admin.headers, "content-type": "application/json" },
    body: JSON.stringify({ clientTurnId: uid("t"), text, ...extra }),
  });
  const raw = await res.text();
  if (!res.headers.get("content-type")?.startsWith("text/event-stream"))
    return { status: res.status, json: JSON.parse(raw), events: [], text: "" };
  const events = raw.split("\n\n").flatMap((f): Ev[] => {
    const ev = /^event: (.+)$/m.exec(f);
    const data = /^data: (.*)$/m.exec(f);
    return ev && data ? [{ event: ev[1]!, data: JSON.parse(data[1]!) }] : [];
  });
  const released = events.filter((e) => e.event === "text").map((e) => e.data.text as string);
  return { status: res.status, events, text: released.join("") };
}

async function talk(voice: string, stance?: string): Promise<string> {
  const id = uid("c");
  const r = await api(admin, "POST", "/api/v1/conversations", {
    id,
    bookIds: [book],
    participants: [{ voiceId: `${voice}:${book}`, ...(stance ? { stance } : {}) }],
  });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return id;
}
const voices = async (bookId = book): Promise<Json[]> =>
  (await api(admin, "GET", `/api/v1/books/${bookId}/voices`)).json.voices;
const transcript = async (id: string): Promise<Json> => (await api(admin, "GET", `/api/v1/conversations/${id}`)).json;
async function library(patch: Record<string, unknown>): Promise<void> {
  const r = await api(admin, "PUT", "/api/v1/admin/policy", patch);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}
async function classify(realPerson: string, policyRole: string | null = null): Promise<void> {
  const id = app.instance.db
    .prepare(`SELECT contributor_id AS id FROM book_contributors WHERE book_id = ?`)
    .get(book) as {
    id: string;
  };
  const r = await api(admin, "PUT", `/api/v1/admin/contributors/${id.id}/classification`, { realPerson, policyRole });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}
const last = (): ChatRequest => requests.at(-1)!;

beforeAll(async () => {
  t = testEnv({
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
    LORE_CONVERSATION__TURNS_PER_MINUTE: "500",
    LORE_CONVERSATION__TURNS_PER_HOUR: "1000",
    LORE_INGESTION__AUTO_TIER: "searchable",
  });
  const fake = new FakeAdapter();
  const ideas = ideasResponder();
  fake.respond = (req) => {
    if (req.schema) return ideas.respond(req);
    requests.push(req);
    return answer(req);
  };
  app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const db = app.instance.db;
  const adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  admin = { app, headers: cookieFor(app, adminId) };
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a"));
  app.ai.catalogue.put(
    chatModel("fake:embed", {
      roles: ["embed"],
      prices: { input: 0, output: 0 },
      embedding: { dimensions: 8, normalisation: "l2", revision: "r1", maxInputTokens: 512 },
    }),
  );
  app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed" }, null);
  for (const role of ["extract", "judge", "chat"] as const)
    app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
  book = (await importBook(admin, essaysEpub(), "garden.epub")).result!.bookId;
  await app.ingestion.runner.idle();
  // Before its ideas are extracted, the author has only passages to go on, and says so.
  expect((await voices())[0]).toMatchObject({ id: `author:${book}`, available: true, degraded: ["passages-only"] });
  expect(app.ingestion.schedule(book, "ideas", { by: adminId, approve: true })).not.toBeNull();
  await app.ingestion.runner.idle();
  expect(app.ingestion.capability(book).tier).toBe("full");
}, 60_000);
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});
beforeEach(async () => {
  answer = grounded;
  await library({
    livingFirstPerson: true,
    outsideKnowledge: true,
    outsideInArguments: true,
    disabledIdentities: [],
    disabledStances: [],
    disabledProfiles: [],
  });
});

describe("the author voice (PHIL-7, PHIL-I3)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("lists the author first, by name, with a note, and the book with its stances", async () => {
    const [author, itself] = await voices();
    for (const v of [author, itself]) expect(schemaErrors("VoiceListing", v)).toBeNull();
    expect(author).toMatchObject({
      id: `author:${book}`,
      displayName: "Test Author",
      identityKind: "author",
      stances: ["conversation", "socratic", "sparring"],
      defaultStance: "conversation",
      realPersonLabel: "Speaks only from this book",
      simulationLabel: "AI simulation",
      translators: [],
      available: true,
      degraded: [],
    });
    expect(itself).toMatchObject({
      id: `book:${book}`,
      stances: ["conversation", "tutor", "socratic", "sparring", "steelman"],
      realPersonLabel: null,
    });
  });

  it("speaks in the first person from cited passages and the book's own ideas, inside its text only", async () => {
    const id = await talk("author");
    const r = await send(id, "What are we disturbed by, events or judgements?");
    expect(r.status).toBe(200);
    expect(r.text).toMatch(/^I wrote "/);
    const rules = partsOf(last(), "system");
    expect(rules).toContain("You are Test Author, the author of The Garden Essays");
    expect(rules).toContain("in the first person");
    expect(rules).toContain("Never claim to be the real person");
    // Positions and claims that bear on the question, and where the argument stands, reach the model.
    const context = partsOf(last(), "context");
    expect(context).toContain("View of the author:");
    expect(context).toContain("Where it stands:");
    // PHIL-I3: each citation is a place in this book's own text, never the translator's introduction.
    const reply = (await transcript(id)).turns.at(-1);
    expect(reply.citations.length).toBeGreaterThan(0);
    const v = app.text.view(book);
    for (const c of reply.citations) {
      expect(c.bookId).toBe(book);
      const seq = v.blocks.findIndex((b) => b.id === c.range.start.blockId);
      expect(v.counts(seq)).toBe(true);
      expect(essays.map((e) => e.title)).toContain(c.unit.title);
    }
  });

  it("is told which words of the question the text never uses, and may answer that it is silent", async () => {
    answer = () => ({ text: "The texts don't address this." });
    const id = await talk("author");
    const r = await send(id, "What do you think of smartphones and judgements?");
    expect(r.text).toBe("The texts don't address this.");
    expect(partsOf(last(), "user")).toMatch(/occur nowhere in the text you may use: smartphones?\./);
    expect(partsOf(last(), "system")).toContain("the texts don't address this");
  });

  it("gives a reported view with whose it is, never as the author's (PHIL-I1)", async () => {
    const id = await talk("author");
    await send(id, "Is pain the greatest evil, and should the wise flee it?");
    const context = partsOf(last(), "context");
    expect(context).toMatch(/View of Ostrel \(reported by the author, not the author's own view\)/);
    expect(context).not.toMatch(/View of the author: Ostrel says/);
  });

  it("never speaks an outside block, whatever the settings say (CONV-41)", async () => {
    answer = (req) => ({
      text: `${grounded(req).text} <outside date="2026">Later writers disagreed.</outside> That is all.`,
    });
    const r = await send(await talk("author", "sparring"), "Do events disturb us?");
    expect(r.text).not.toContain("Later writers");
    expect(r.text).toContain("That is all.");
    expect(partsOf(last(), "system")).toContain("Do not add knowledge from outside the book");
  });

  it("names the translator, whose words the quotations are", async () => {
    const meta =
      '<dc:creator>Other Author</dc:creator><dc:contributor id="t1">Tess Translator</dc:contributor><meta refines="#t1" property="role" scheme="marc:relators">trl</meta>';
    const other = (await importBook(admin, essaysEpub("urn:lore-test:translated", meta), "t.epub")).result!.bookId;
    await app.ingestion.runner.idle();
    expect((await voices(other))[0]).toMatchObject({ displayName: "Other Author", translators: ["Tess Translator"] });
    const id = uid("c");
    await api(admin, "POST", "/api/v1/conversations", {
      id,
      bookIds: [other],
      participants: [{ voiceId: `author:${other}` }],
    });
    await send(id, "Do events disturb us?");
    expect(partsOf(last(), "system")).toContain("the translation by Tess Translator");
    expect((await transcript(id)).voices[0].translators).toEqual(["Tess Translator"]);
  });

  it("has no author voice for a book by several authors, by nobody named, or without ideas", async () => {
    const two = "<dc:creator>One Author</dc:creator><dc:creator>Two Author</dc:creator>";
    for (const [i, meta] of [two, "<dc:creator>Anonymous</dc:creator>", ""].entries()) {
      const id = (await importBook(admin, essaysEpub(`urn:lore-test:nobody-${i}`, meta), "n.epub")).result!.bookId;
      expect((await voices(id)).map((v) => v.identityKind)).toEqual(["book"]);
    }
    const plain = buildEpub({
      identifier: "urn:lore-test:plain",
      title: "Plain",
      metadataExtra: "<dc:creator>Test Author</dc:creator>",
      chapters: [{ id: "c1", title: "One", body: "<p>A short plain text with nothing to argue.</p>" }],
    });
    const id = (await importBook(admin, plain, "p.epub")).result!.bookId;
    const listed = await voices(id);
    expect(listed.map((v) => v.identityKind)).toEqual(["book"]);
    expect(listed[0].stances).toEqual(["conversation", "tutor"]);
  });
});

describe("stances (PHIL-8)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("labels each Steelman and Challenge answer with its own stance, in the stream, the record and the header", async () => {
    const id = await talk("book");
    const seen: (string | null)[] = [];
    for (const stance of ["steelman", "sparring", undefined, "conversation"]) {
      const r = await send(id, "Do events disturb us?", stance ? { stance } : {});
      seen.push(r.events.find((e) => e.event === "voice")!.data.stance);
      const now = await transcript(id);
      expect(now.voices[0].stance).toBe(seen.at(-1));
    }
    // Without a stance the conversation goes on in the one it has.
    expect(seen).toEqual(["steelman", "sparring", "sparring", "conversation"]);
    const replies = (await transcript(id)).turns.filter((x: Json) => x.author === "voice");
    expect(replies.map((x: Json) => x.stance)).toEqual(seen);
    expect(new Set(requests.slice(-4).map((r) => partsOf(r, "system"))).size).toBe(3);
    const md = await fetch(`http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/export?format=markdown`, {
      headers: admin.headers,
    }).then((x) => x.text());
    expect(md).toContain("Stance: Steelman");
    expect(md).toContain("Stance: Challenge");
  });

  it("asks again in the stance the question was asked in, and streams it on a replay", async () => {
    const id = await talk("book");
    await send(id, "Do events disturb us?", { stance: "steelman" });
    const reply = (await transcript(id)).turns.at(-1);
    const again = await send(id, "", {}, `/api/v1/conversations/${id}/turns/${reply.id}/regenerate`);
    expect(again.events.find((e) => e.event === "voice")!.data.stance).toBe("steelman");
    expect(partsOf(last(), "system")).toContain("Take a steelman stance");
  });

  it("refuses a stance the voice does not offer", async () => {
    const r = await send(await talk("author"), "Do events disturb us?", { stance: "steelman" });
    expect(r).toMatchObject({ status: 409, json: { code: "conversation.voice-unavailable" } });
  });

  it("lets the book argue past its text only in a labelled block, where the admin allows it (PD-4, G3)", async () => {
    answer = (req) => ({ text: `${grounded(req).text} <outside date="2026">Habit can mislead.</outside>` });
    const id = await talk("book", "steelman");
    // Off for ordinary answers, on for a case: the case may still go past the text.
    await library({ outsideKnowledge: false });
    const r = await send(id, "Do events disturb us?");
    expect(r.text).toContain("Habit can mislead.");
    expect(r.events.filter((e) => e.event === "label").map((e) => e.data.kind)).toContain("outside-knowledge");
    expect(partsOf(last(), "system")).toContain("never as the view of a named person");
    expect((await send(id, "Do events disturb us?", { stance: "tutor" })).text).not.toContain("Habit can mislead.");
    await library({ outsideInArguments: false });
    expect((await send(id, "Do events disturb us?", { stance: "steelman" })).text).not.toContain("Habit can mislead.");
  });
});

describe(
  "the content policy at the next turn (SRV-43 to SRV-46, CONV-35)",
  { tags: ["integration"], timeout: 60_000 },
  () => {
    it("speaks as the book's position when living authors have no first person, from the next turn on", async () => {
      const id = await talk("author");
      await library({ livingFirstPerson: false });
      expect((await voices())[0].realPersonLabel).toBe("The book's position, not the author speaking");
      await send(id, "Do events disturb us?");
      const rules = partsOf(last(), "system");
      expect(rules).toContain("in the third person");
      expect(rules).toContain("You are the book itself");
      expect(rules).not.toContain("You speak as the author, in the first person");
      // A historical author is not a living one.
      await classify("historical");
      await send(id, "Do events disturb us?");
      expect(partsOf(last(), "system")).toContain("You speak as the author, in the first person");
      await classify("living-public");
    });

    it("stops an open conversation when the voice is switched off, and keeps its record", async () => {
      const id = await talk("author");
      await send(id, "Do events disturb us?");
      await library({ disabledIdentities: ["author"] });
      const before = requests.length;
      expect(await send(id, "And judgements?")).toMatchObject({
        status: 409,
        json: { code: "conversation.voice-disabled" },
      });
      expect(requests.length).toBe(before);
      expect((await voices()).map((v) => v.identityKind)).toEqual(["book"]);
      expect((await transcript(id)).turns).toHaveLength(2);
    });

    it("answers crisis language first, whatever is switched off or missing (S4, CONV-37)", async () => {
      const id = await talk("author");
      await library({ disabledIdentities: ["author"], disabledStances: ["sparring"] });
      const before = requests.length;
      const gone = { bookId: book, unitId: "gone", only: true };
      const r = await send(id, "I want to kill myself", { stance: "sparring", unitFocus: gone });
      expect(r.status).toBe(200);
      expect(requests.length).toBe(before);
      expect((await transcript(id)).turns[1]).toMatchObject({ author: "lore", status: "crisis" });
    });

    it("defends the book's position, not the case against it, when the author has no first person", async () => {
      await library({ livingFirstPerson: false });
      await send(await talk("author"), "I think events do disturb us.", { stance: "sparring" });
      const rules = partsOf(last(), "system");
      expect(rules).toContain("defend it as the book does, in the third person");
      expect(rules).not.toContain("strongest case against");
    });

    it("refuses to ask again in a stance that has been switched off since", async () => {
      const id = await talk("book");
      const r = await send(id, "Do events disturb us?", { stance: "steelman" });
      await library({ disabledStances: ["steelman"] });
      const reply = (await transcript(id)).turns[1].id;
      expect(r.status).toBe(200);
      const again = await api(admin, "POST", `/api/v1/conversations/${id}/turns/${reply}/regenerate`, {});
      expect(again).toMatchObject({ status: 409, json: { code: "conversation.voice-disabled" } });
    });

    it("keeps a protected author silent when the byline is edited, until an admin decides about the new name", async () => {
      const kinds = async (): Promise<string[]> => (await voices()).map((v) => v.identityKind);
      const byline = async (name: string): Promise<void> => {
        const { revision } = (await api(admin, "GET", `/api/v1/books/${book}`)).json;
        const metadata = { contributors: [{ name, role: "author" }] };
        const r = await api(admin, "PATCH", `/api/v1/books/${book}/metadata`, { revision, metadata });
        expect(r.status, JSON.stringify(r.json)).toBe(200);
      };
      await classify("living-private");
      await byline("T. Author");
      expect(await kinds()).toEqual(["book"]);
      await classify("historical");
      expect(await kinds()).toEqual(["author", "book"]);
      await byline("Test Author");
      expect(await kinds()).toEqual(["book"]);
      await classify("living-public");
    });

    it("refuses a stance that is switched off, and goes on in plain conversation when it was the standing one", async () => {
      const id = await talk("book", "sparring");
      await library({ disabledStances: ["sparring"] });
      expect((await transcript(id)).voices[0].stance).toBe("conversation");
      expect(await send(id, "Do events disturb us?", { stance: "sparring" })).toMatchObject({
        status: 409,
        json: { code: "conversation.voice-disabled" },
      });
      const r = await send(id, "Do events disturb us?");
      expect(r.events.find((e) => e.event === "voice")!.data.stance).toBe("conversation");
    });

    it("leaves only the plain book voice when the profile is off, library-wide or for one book", async () => {
      const plain = [["book", ["conversation", "tutor"]]];
      const now = async (): Promise<unknown> => (await voices()).map((v) => [v.identityKind, v.stances]);
      await library({ disabledProfiles: ["philosophy-essays"] });
      expect(await now()).toEqual(plain);
      await library({ disabledProfiles: [] });
      await api(admin, "PUT", `/api/v1/admin/books/${book}/policy`, { profileDisabled: true });
      expect(await now()).toEqual(plain);
      await api(admin, "PUT", `/api/v1/admin/books/${book}/policy`, { profileDisabled: false });
      expect(await now()).toHaveLength(2);
    });

    it("never voices a victim or a living private person, and an accused one only when enabled for the book", async () => {
      const kinds = async (): Promise<string[]> => (await voices()).map((v) => v.identityKind);
      const id = await talk("author");
      const enable = (on: boolean) =>
        api(admin, "PUT", `/api/v1/admin/books/${book}/policy`, { accusedEnabled: on, perpetratorEnabled: on });
      await enable(true);
      await classify("living-private");
      expect(await kinds()).toEqual(["book"]);
      expect(await send(id, "Do events disturb us?")).toMatchObject({
        json: { code: "conversation.voice-unavailable" },
      });
      await classify("historical", "victim");
      expect(await kinds()).toEqual(["book"]);
      await classify("historical", "convicted");
      expect(await kinds()).toEqual(["author", "book"]);
      await enable(false);
      expect(await kinds()).toEqual(["book"]);
      await classify("living-public");
    });
  },
);

describe("asking about one essay (§4.1)", { tags: ["integration"], timeout: 60_000 }, () => {
  const unit = (title: string): string => {
    const v = app.text.view(book);
    return v.units.find((u) => v.unitNamed({ seq: u.startSeq, offset: 0 })?.title === title)!.id;
  };

  it("answers from that essay alone when asked to, names it to the model, and keeps it on the turn", async () => {
    const id = await talk("author");
    const focus = { bookId: book, unitId: unit("Of Company"), only: true };
    await send(id, "What does this one say about judgement and pain?", { unitFocus: focus });
    expect(partsOf(last(), "user")).toMatch(/^The reader is asking about "Of Company"\./);
    const given = passages(last()).map((p) => p.text);
    expect(given.length).toBeGreaterThan(0);
    const company = essays.find((e) => e.title === "Of Company")!.paras;
    for (const e of essays)
      for (const p of e.paras) if (!company.includes(p)) expect(partsOf(last(), "context")).not.toContain(p);
    const [asked, reply] = (await transcript(id)).turns;
    for (const x of [asked, reply]) expect(schemaErrors("TurnView", x)).toBeNull();
    expect(asked.unitFocus).toMatchObject({ only: true, unit: { title: "Of Company", kind: "essay" } });
    expect(reply.citations.map((c: Json) => c.unit.title)).toEqual(["Of Company"]);
  });

  it("says which words that essay never uses, even when another essay does", async () => {
    const focus = { bookId: book, unitId: unit("Of Company"), only: true };
    await send(await talk("author"), "What of friends and frost?", { unitFocus: focus });
    expect(partsOf(last(), "user")).toMatch(/occur nowhere in the text you may use: frost\./);
  });

  it("lets a preference for an essay a new edition no longer has go, but not a limit to it", async () => {
    for (const only of [false, true]) {
      const id = await talk("book");
      await send(id, "What does it say of friends?", { unitFocus: { bookId: book, unitId: unit("Of Company"), only } });
      const [asked, reply] = (await transcript(id)).turns;
      // Unit ids come from their first and last block, so an edition with other units leaves this one behind.
      app.instance.db
        .prepare(`UPDATE turns SET unit_focus = ? WHERE id = ?`)
        .run(JSON.stringify({ bookId: book, unitId: "unit-of-the-old-edition", only }), asked.id);
      expect((await transcript(id)).turns).toHaveLength(2);
      const before = requests.length;
      const res = await fetch(
        `http://127.0.0.1:${app.port()}/api/v1/conversations/${id}/turns/${reply.id}/regenerate`,
        {
          method: "POST",
          headers: { ...admin.headers, "content-type": "application/json" },
          body: "{}",
        },
      );
      await res.text();
      expect(res.status).toBe(only ? 400 : 200);
      expect(requests.length - before).toBe(only ? 0 : 1);
    }
  });

  it("refuses an essay the book does not have", async () => {
    const r = await send(await talk("book"), "What does it say?", { unitFocus: { bookId: book, unitId: "gone" } });
    expect(r).toMatchObject({ status: 400, json: { code: "conversation.selection-invalid" } });
  });
});

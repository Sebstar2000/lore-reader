// SPDX-License-Identifier: AGPL-3.0-only
// Content and voice policy for admins (M22, SRV-43 to SRV-46, WEB-48): who may see and change it, that a
// book is only ever stricter than the library, the spoiler gate on a book's people, and that a person's
// classification reaches the bounded layer.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { entityId, normaliseName } from "../ingestion/entities.ts";
import { ContentPolicy } from "../policy/policy.ts";
import { chatModel, FakeAdapter } from "../testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { essaysEpub, ideasResponder } from "../testing/ideas.ts";
import { api, importBook, type Client, type Json } from "../testing/library.ts";
import { schemaErrors } from "../testing/openapi.ts";

let t: TestEnv;
let app: App;
let admin: Client;
let adminId: string;
let member: Client;
let book: string;
let policy: ContentPolicy;

const put = (path: string, body: unknown, c = admin) => api(c, "PUT", `/api/v1/admin/${path}`, body);
const get = (path: string, c = admin) => api(c, "GET", `/api/v1/admin/${path}`);

beforeAll(async () => {
  t = testEnv({
    LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "100000",
    LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "100000",
    LORE_INGESTION__AUTO_TIER: "searchable",
  });
  const fake = new FakeAdapter();
  fake.respond = ideasResponder().respond;
  app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const db = app.instance.db;
  adminId = (db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  admin = { app, headers: cookieFor(app, adminId) };
  member = { app, headers: cookieFor(app, await seedUser(db, t, "member")) };
  policy = new ContentPolicy({ db, clock: t.clock, settings: app.instance.settings });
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
  for (const role of ["extract", "judge"] as const)
    app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
  book = (await importBook(admin, essaysEpub(), "garden.epub")).result!.bookId;
  await app.ingestion.runner.idle();
  app.ingestion.schedule(book, "ideas", { by: adminId, approve: true });
  await app.ingestion.runner.idle();
}, 60_000);
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

describe("the content policy API (SRV-43 to SRV-46)", { tags: ["integration"] }, () => {
  it("starts from the defaults, with what can be switched", async () => {
    const r = await get("policy");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      disabledProfiles: [],
      disabledIdentities: [],
      disabledStances: [],
      livingFirstPerson: true,
      outsideKnowledge: false,
      outsideInArguments: true,
      options: {
        identities: ["author", "character", "narrator", "person"],
        stances: ["socratic", "sparring", "steelman", "tutor"],
      },
    });
  });

  it("is for admins only", async () => {
    const paths = ["policy", `books/${book}/policy`, `books/${book}/people?reveal=true`];
    for (const p of paths) expect((await get(p, member)).status, p).toBe(403);
    for (const p of ["policy", `books/${book}/policy`, `books/${book}/people/x`, "contributors/x/classification"])
      expect((await put(p, {}, member)).status, p).toBe(403);
  });

  it("answers another user's private book as missing", async () => {
    const theirs = (await importBook(member, essaysEpub("urn:lore-test:private"), "p.epub")).result!.bookId;
    app.instance.db.prepare(`DELETE FROM book_shelves WHERE book_id = ?`).run(theirs);
    for (const p of [`books/${theirs}/policy`, `books/${theirs}/people?reveal=true`, `books/${theirs}/people`])
      expect((await get(p)).status, p).toBe(404);
    expect((await put(`books/${theirs}/policy`, { profileDisabled: true })).status).toBe(404);
  });

  it("refuses what cannot be switched, unknown fields and wrong types", async () => {
    for (const body of [
      { disabledIdentities: ["book"] },
      { disabledStances: ["conversation"] },
      { disabledProfiles: ["no-such-profile"] },
      { livingFirstPerson: "yes" },
      { victimsEnabled: true },
      { crisisResources: "x".repeat(2001) },
    ])
      expect((await put("policy", body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    expect((await put(`books/${book}/policy`, { livingFirstPerson: true })).status).toBe(400);
  });

  it("lets a book only be stricter than the library", async () => {
    await put("policy", { disabledStances: ["sparring"], livingFirstPerson: false });
    const r = await put(`books/${book}/policy`, { disabledStances: ["tutor"], livingFirstPersonOff: false });
    expect(r.json.effective).toMatchObject({ disabledStances: ["sparring", "tutor"], livingFirstPerson: false });
    expect(schemaErrors("BookPolicy", r.json)).toBeNull();
    await put("policy", { disabledStances: [], livingFirstPerson: true });
    expect((await get(`books/${book}/policy`)).json.effective).toMatchObject({
      disabledStances: ["tutor"],
      livingFirstPerson: true,
    });
    await put(`books/${book}/policy`, { disabledStances: [], livingFirstPersonOff: true });
    expect(policy.effective(book).livingFirstPerson).toBe(false);
    await put(`books/${book}/policy`, { livingFirstPersonOff: false });
  });

  it("sets the crisis text and outside knowledge, and audits each change", async () => {
    await put("policy", { crisisResources: "  Call the harbour line.  ", outsideInArguments: false });
    expect((await get("policy")).json).toMatchObject({
      crisisResources: "Call the harbour line.",
      outsideInArguments: false,
    });
    const row = app.instance.db
      .prepare(`SELECT before, after FROM audit_events WHERE action = 'settings.policy' ORDER BY rowid DESC LIMIT 1`)
      .get() as { before: string; after: string };
    expect(JSON.parse(row.before)).toMatchObject({ outsideInArguments: true });
    expect(JSON.parse(row.after)).toMatchObject({ outsideInArguments: false });
    await put("policy", { crisisResources: "", outsideInArguments: true });
  });
});

describe("a book's people (SRV-44, review A12)", { tags: ["integration"] }, () => {
  const people = async (): Promise<Json> => (await get(`books/${book}/people?reveal=true`)).json;

  it("names and counts nobody until the admin asks past the warning", async () => {
    const r = await get(`books/${book}/people`);
    expect(r).toMatchObject({ status: 409, json: { code: "policy.spoilers" } });
    for (const x of [r, await get(`books/${book}/policy`)])
      expect(JSON.stringify(x.json)).not.toMatch(/Ostrel|Corvane/);
  });

  it("lists the author and the people in the book with how each is classified", async () => {
    const p = await people();
    for (const x of p.people) expect(schemaErrors("PolicyPerson", x)).toBeNull();
    expect(p.contributors).toMatchObject([
      { name: "Test Author", role: "author", realPerson: "living-public", policyRole: null, source: "default" },
    ]);
    expect(p.people.map((x: Json) => [x.name, x.realPerson, x.source])).toEqual([
      ["Corvane", "historical", "default"],
      ["Ostrel", "historical", "default"],
    ]);
  });

  it("takes a classification through to the bounded layer, and refuses an unknown one", async () => {
    const id = (await people()).people.find((x: Json) => x.name === "Ostrel").id;
    const r = await put(`books/${book}/people/${id}`, { realPerson: "historical", policyRole: "victim" });
    expect(r.json).toMatchObject({ name: "Ostrel", policyRole: "victim", source: "admin" });
    const served = app.ingestion.knowledge.source().entities(book, app.text.view(book).contentVersion);
    expect(served.find((e) => e.id === id)).toMatchObject({ realPerson: "historical", policyRole: "victim" });
    expect((await people()).people.find((x: Json) => x.id === id)).toMatchObject({ source: "admin" });
    expect((await put(`books/${book}/people/${id}`, { realPerson: "legend" })).status).toBe(400);
    expect((await put(`books/${book}/people/nobody`, { realPerson: "historical" })).status).toBe(404);
    expect((await put("contributors/nobody/classification", { realPerson: "historical" })).status).toBe(404);
  });

  it("keeps the stricter word on someone through every way of merging, until an admin decides again (S2)", async () => {
    const other = (await importBook(admin, essaysEpub("urn:lore-test:merged"), "m.epub")).result!.bookId;
    const kind = "ideas.thinker";
    const named = entityId(other, "ideas", kind, normaliseName("Elder Ostrel", "en"));
    const merge = (subject: Record<string, string>) => app.ingestion.decide(other, "ideas", "merge", subject, adminId);
    const victim = { realPerson: "historical", policyRole: "victim" } as const;
    policy.setEntity(other, "a", victim, adminId);
    policy.setEntity(other, named, victim, adminId);
    policy.setEntity(other, "c", { realPerson: "historical", policyRole: null }, adminId);
    // The later link of the chain is decided first, and "c" had a milder word of its own.
    merge({ from: "b", into: "c" });
    merge({ from: "a", into: "b" });
    merge({ name: "Elder Ostrel", kind, into: "d" });
    const now = policy.entities(other);
    for (const id of ["a", "b", "c", "d"]) expect(now.get(id), id).toEqual(victim);
    t.clock.advance(1000);
    policy.setEntity(other, "c", { realPerson: "historical", policyRole: null }, adminId);
    expect(policy.entities(other).get("c")).toEqual({ realPerson: "historical", policyRole: null });
  });

  it("keeps the stricter word when two records of one contributor are merged (S2)", async () => {
    const id = async (urn: string, name: string): Promise<string> => {
      const meta = `<dc:creator>${name}</dc:creator>`;
      const b = (await importBook(admin, essaysEpub(urn, meta), "c.epub")).result!.bookId;
      return policy.contributors(b)[0]!.contributorId;
    };
    const from = await id("urn:lore-test:one", "Iven Marrow");
    const into = await id("urn:lore-test:two", "I. Marrow");
    policy.setContributor(from, { realPerson: "living-private", policyRole: null }, adminId);
    policy.setContributor(into, { realPerson: "historical", policyRole: null }, adminId);
    const r = await api(admin, "POST", `/api/v1/admin/contributors/${from}/merge`, { intoId: into });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(policy.contributor(into)).toMatchObject({ realPerson: "living-private", source: "admin" });
  });

  it("refuses a part in what happened for someone invented, in the API and in the database (S2)", async () => {
    const id = (await people()).people.find((x: Json) => x.name === "Ostrel").id;
    const { contributorId } = policy.contributors(book)[0]!;
    for (const path of [`books/${book}/people/${id}`, `contributors/${contributorId}/classification`])
      for (const policyRole of ["victim", "accused", "convicted", "perpetrator"]) {
        const r = await put(path, { realPerson: "none", policyRole });
        expect(r).toMatchObject({ status: 400, json: { fields: [{ path: "policyRole", code: "needs-real-person" }] } });
      }
    const invented = { realPerson: "none", policyRole: "victim" } as const;
    expect(() => policy.setContributor(contributorId, invented, adminId)).toThrow(/CHECK/);
    expect(() => policy.setEntity(book, id, invented, adminId)).toThrow(/CHECK/);
  });

  it("keeps each restriction of merged records, shows them, and clears them with the next decision (S2)", async () => {
    const other = (await importBook(admin, essaysEpub("urn:lore-test:joined"), "j.epub")).result!.bookId;
    const living = { realPerson: "living-public", policyRole: null } as const;
    const harm = { realPerson: "historical", policyRole: "perpetrator" } as const;
    policy.setEntity(other, "x", living, adminId);
    policy.setEntity(other, "y", harm, adminId);
    app.ingestion.decide(other, "ideas", "merge", { from: "x", into: "y" }, adminId);
    expect(policy.entities(other).get("y")).toEqual({ ...harm, also: [living] });

    const [kept, gone] = ["Vell Aster", "V. Aster"].map(
      (name, i) => [name, `<dc:creator>${name}</dc:creator>`, `urn:lore-test:aster-${i}`] as const,
    );
    const bookOf = async (x: readonly [string, string, string]): Promise<string> =>
      (await importBook(admin, essaysEpub(x[2], x[1]), "v.epub")).result!.bookId;
    const b = await bookOf(kept!);
    const into = policy.contributors(b)[0]!.contributorId;
    const from = policy.contributors(await bookOf(gone!))[0]!.contributorId;
    policy.setContributor(into, living, adminId);
    policy.setContributor(from, harm, adminId);
    expect((await api(admin, "POST", `/api/v1/admin/contributors/${from}/merge`, { intoId: into })).status).toBe(200);
    const listed = (await get(`books/${b}/people?reveal=true`)).json.contributors[0];
    expect(listed).toMatchObject({ ...harm, also: [living] });
    const r = await put(`contributors/${into}/classification`, { realPerson: "historical" });
    expect(r.json).toEqual({ contributorId: into, realPerson: "historical", policyRole: null, source: "admin" });
  });

  it("asks for the same click before listing a book's merge proposals", async () => {
    const path = `books/${book}/registry/ideas`;
    expect(await get(path)).toMatchObject({ status: 409, json: { code: "policy.spoilers" } });
    expect((await get(`${path}?reveal=true`)).status).toBe(200);
  });

  it("forgets a deleted book's policy and people", async () => {
    const other = (await importBook(admin, essaysEpub("urn:lore-test:gone"), "g.epub")).result!.bookId;
    policy.setBook(other, { profileDisabled: true }, adminId);
    policy.setEntity(other, "e1", { realPerson: "historical", policyRole: null }, adminId);
    expect((await api(admin, "DELETE", `/api/v1/books/${other}`)).status).toBeLessThan(300);
    expect(policy.book(other).profileDisabled).toBe(false);
    expect(policy.entities(other).size).toBe(0);
  });
});

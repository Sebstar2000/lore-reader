// SPDX-License-Identifier: AGPL-3.0-only
// The searchable tier (ING-38 to ING-40, AI-10 to AI-12; ai-providers acceptance 7, ingestion
// acceptance 10). Passages are deterministic; a fixture becomes searchable with the bundled model and
// no outbound connection; changing the embed binding marks books stale, old vectors serve until the new
// set is complete, the swap is atomic, and a search never mixes spaces.
import type { Block } from "@lore/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "../app.ts";
import { modelInstalled, defaultModelsDir } from "../ai/embed/bundled.ts";
import type { Manifest, ManifestSection } from "../library/text.ts";
import type { AdapterTarget, EmbedRequest } from "../ai/adapters/adapter.ts";
import { chatModel, FakeAdapter } from "../testing/ai.ts";
import { turnScope } from "../ai/types.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { fixtureEpub, importBook, type Client } from "../testing/library.ts";
import { buildPassages, passageLimits } from "./passages.ts";

function block(seq: number, text: string, over: Partial<Block> = {}): Block {
  return { id: `b${seq}`, sectionId: "s1", seq, type: "paragraph", text, marks: [], attrs: {}, ...over };
}

function manifest(sections: Partial<ManifestSection>[], units: Manifest["units"] = []): Manifest {
  return {
    bookId: "b",
    contentVersion: "v",
    currentVersion: "v",
    converter: { id: "c", version: "1" },
    normalisationVersion: 1,
    sections: sections.map((s, i) => ({
      id: `s${i + 1}`,
      ordinal: i,
      role: "body",
      counts: true,
      title: null,
      level: null,
      firstSeq: 0,
      lastSeq: 0,
      unitIds: [],
      ...s,
    })),
    units,
    assets: [],
    stats: { sections: sections.length, blocks: 0, words: 0, countingLength: 0 },
  };
}

describe("passages (ING-38, ING-39)", { tags: ["unit"] }, () => {
  const para = (n: number): string => `Sentence number ${n} of a paragraph that goes on for a while. `.repeat(4);

  it("are deterministic block runs inside one counting section, sized by characters", () => {
    const blocks = Array.from({ length: 40 }, (_, i) => block(i, para(i)));
    const m = manifest([
      { id: "s1", title: "Chapter One" },
      { id: "front", role: "front", counts: false },
    ]);
    const get = (id: string): Block[] =>
      id === "s1" ? blocks : [block(100, "Front matter is apparatus.", { sectionId: "front", id: "f1" })];
    const a = buildPassages(m, get);
    expect(buildPassages(m, get)).toEqual(a);
    expect(a.every((p) => p.sectionId === "s1")).toBe(true);
    expect(a[0]!.id).toBe(`${a[0]!.startBlockId}~${a[0]!.endBlockId}`);
    // Contiguous and complete.
    a.forEach((p, i) => i > 0 && expect(p.startSeq).toBe(a[i - 1]!.endSeq + 1));
    expect(a[0]!.startSeq).toBe(0);
    expect(a.at(-1)!.endSeq).toBe(39);
    for (const p of a) expect(p.embedText.length).toBeLessThanOrEqual(passageLimits.maxChars + "Chapter One\n".length);
    // The title is the only metadata added (ING-39).
    expect(a[1]!.embedText.startsWith("Chapter One\nSentence number")).toBe(true);
  });

  it("never splits a speech or a stanza, and prefers separators", () => {
    const blocks: Block[] = [
      block(0, para(0)),
      block(1, para(1)),
      block(2, "A", { type: "speaker", attrs: { speechId: "sp1", speaker: "A" } }),
      ...Array.from({ length: 6 }, (_, i) =>
        block(3 + i, `A line of the long speech ${i}. `.repeat(5), { attrs: { speechId: "sp1" } }),
      ),
      block(9, "", { type: "separator" }),
      ...Array.from({ length: 4 }, (_, i) =>
        block(10 + i, `Verse line ${i}`, { type: "line", attrs: { stanzaId: "st1" } }),
      ),
    ];
    const ps = buildPassages(manifest([{ id: "s1" }]), () => blocks);
    const holding = (seq: number): string => ps.find((p) => p.startSeq <= seq && seq <= p.endSeq)!.id;
    for (let s = 3; s <= 8; s++) expect(holding(s)).toBe(holding(2));
    for (let s = 11; s <= 13; s++) expect(holding(s)).toBe(holding(10));
  });

  it("cuts a section of very many small blocks in one unit without going over it again for each", () => {
    const blocks = Array.from({ length: 40_000 }, (_, i) => block(i, "A line.", { unitId: "u1" }));
    const started = performance.now();
    const ps = buildPassages(
      manifest([{ id: "s1" }], [{ id: "u1", kind: "essay", label: null, title: null, startSeq: 0, endSeq: 39_999 }]),
      () => blocks,
    );
    expect(ps.length).toBeGreaterThan(100);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("keeps a short unit whole and never runs across a unit boundary", () => {
    const blocks: Block[] = [
      block(0, "Poem one, line one.", { unitId: "u1" }),
      block(1, "Poem one, line two.", { unitId: "u1" }),
      block(2, "Poem two, line one.", { unitId: "u2" }),
    ];
    const units = [
      { id: "u1", kind: "poem", label: "The First", title: null, startSeq: 0, endSeq: 1 },
      { id: "u2", kind: "poem", label: "The Second", title: null, startSeq: 2, endSeq: 2 },
    ];
    const ps = buildPassages(manifest([{ id: "s1", title: "Poems" }], units), () => blocks);
    expect(ps.map((p) => [p.startSeq, p.endSeq])).toEqual([
      [0, 1],
      [2, 2],
    ]);
    expect(ps[0]!.embedText.startsWith("Poems / The First\n")).toBe(true);
  });
});

describe("the default embed binding (AI-10, ING-12)", { tags: ["integration"] }, () => {
  it("runs a passage job on the bundled model when no embed role is bound", async () => {
    // A stand-in for the bundled model, so this runs where the model files are not installed: with no
    // binding the embed role falls back to it, and approval must pin that fallback.
    const fake = new FakeAdapter("in-process");
    fake.dims = 384;
    const bundled = Object.assign(fake, {
      countTokens: (text: string) => Math.ceil(text.length / 4),
      available: () => true,
      close: async () => {},
    });
    const t = testEnv({ LORE_INGESTION__AUTO_TIER: "searchable", LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "10000" });
    const app = await startTestApp(t, { ai: { bundled, sleep: async () => {} } });
    try {
      const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
        .id;
      const rec = await importBook({ app, headers: cookieFor(app, adminId) }, fixtureEpub("bacon-essays"), "b.epub");
      const bookId = rec.result!.bookId;
      await app.passages.idle();
      expect(app.passages.capability(bookId)).toMatchObject({
        tier: "searchable",
        passages: { state: "ready", active: { spaceId: expect.stringMatching(/^in-process:bge-small-en-v1\.5@/) } },
      });
      expect(fake.embedCalls.length).toBeGreaterThan(0);
    } finally {
      await app.stop("test");
      t.cleanup();
    }
  });
});

describe("searchable tier with a fake embedding provider (acceptance 7)", { tags: ["integration"] }, () => {
  let t: TestEnv;
  let app: App;
  afterEach(async () => {
    await app.stop("test");
    t.cleanup();
  });

  async function start(fake: FakeAdapter): Promise<{ c: Client; providerId: string }> {
    t = testEnv({ LORE_INGESTION__AUTO_TIER: "searchable", LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "10000" });
    app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
    for (const rev of ["r1", "r2"]) {
      app.ai.catalogue.put(
        chatModel(`fake:embed-${rev}`, {
          roles: ["embed"],
          prices: { input: 0, output: 0 },
          embedding: { dimensions: 8, normalisation: "l2", revision: rev, maxInputTokens: 512 },
        }),
      );
    }
    app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed-r1" }, null);
    return { c: { app, headers: cookieFor(app, adminId) }, providerId: p.id };
  }

  it("indexes a book, then re-embeds on a binding change with old vectors serving until an atomic swap", async () => {
    const fake = new FakeAdapter();
    const { c, providerId } = await start(fake);
    const rec = await importBook(c, fixtureEpub("stevenson-jekyll-hyde"), "jh.epub");
    const bookId = rec.result!.bookId;
    await app.passages.idle();
    const cap = app.passages.capability(bookId);
    expect(cap).toMatchObject({
      tier: "searchable",
      passages: { state: "ready", active: { spaceId: "openai-compatible:embed-r1@r1" } },
    });
    const count = (space: string): number =>
      (
        app.instance.db
          .prepare(`SELECT COUNT(*) AS n FROM passage_vectors WHERE book_id = ? AND space_id = ?`)
          .get(bookId, space) as { n: number }
      ).n;
    const total = (
      app.instance.db.prepare(`SELECT COUNT(*) AS n FROM passages WHERE book_id = ?`).get(bookId) as { n: number }
    ).n;
    expect(count("openai-compatible:embed-r1@r1")).toBe(total);
    expect(total).toBeGreaterThan(20);
    expect(app.ai.records.list({ purpose: "passages" }).every((r) => r.bookId === bookId && r.outcome === "ok")).toBe(
      true,
    );

    // Change the binding: the book is stale, and searches keep using the old set until the new one is complete.
    fake.embedDelayMs = 5;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = fake.embed.bind(fake);
    fake.embed = async (tg: AdapterTarget, req: EmbedRequest) => {
      if (req.model === "embed-r2" && req.inputType === "document") await gate;
      return original(tg, req);
    };
    app.ai.providers.bind({ role: "embed", providerId, modelId: "fake:embed-r2" }, null);
    await new Promise((r) => setTimeout(r, 20));
    expect(app.passages.status(bookId)).toMatchObject({
      state: "running",
      active: { spaceId: "openai-compatible:embed-r1@r1" },
    });
    expect(app.passages.capability(bookId).tier).toBe("readable");
    // The query cannot be embedded in the old space any more (not the bundled model), so it waits.
    const during = await app.passages.searchUnbounded(bookId, "a door");
    expect(during.status).toBe("reindexing");
    release();
    await app.passages.idle();
    expect(app.passages.status(bookId)).toMatchObject({
      state: "ready",
      active: { spaceId: "openai-compatible:embed-r2@r2" },
    });
    expect(count("openai-compatible:embed-r2@r2")).toBe(total);
    expect(count("openai-compatible:embed-r1@r1")).toBe(0);
    const after = await app.passages.searchUnbounded(bookId, "a door", { limit: 3 });
    expect(after).toMatchObject({ status: "ok", spaceId: "openai-compatible:embed-r2@r2" });
    if (after.status === "ok") expect(after.hits).toHaveLength(3);
    // Re-embedding the same text in a known space comes from the cache.
    expect(fake.embedCalls.filter((r) => r.model === "embed-r2" && r.inputType === "document").length).toBeGreaterThan(
      0,
    );
  });

  it("embeds a turn's question once per space, charged to the turn and its payer, and stops when cancelled", async () => {
    const fake = new FakeAdapter();
    const { c } = await start(fake);
    const bookId = (await importBook(c, fixtureEpub("stevenson-jekyll-hyde"), "jh2.epub")).result!.bookId;
    await app.passages.idle();
    const queries = (): number => fake.embedCalls.filter((r) => r.inputType === "query").length;
    const before = queries();
    const turn = turnScope({ payerUserId: "payer-1", turnId: "turn-1" });
    expect((await app.passages.searchUnbounded(bookId, "a locked door", { turn })).status).toBe("ok");
    expect((await app.passages.searchUnbounded(bookId, "a locked door", { turn })).status).toBe("ok");
    expect(queries()).toBe(before + 1);
    const rec = app.ai.records.list({ purpose: "search" })[0]!;
    expect(rec).toMatchObject({ payerUserId: "payer-1", purposeRef: "turn-1" });
    // A turn that searches for more than its question embeds them all in one call: each call counts against the
    // few a turn may make, and a follow-up's searches must not use up the answer's (AI-20).
    const several = turnScope({ turnId: "turn-2" });
    several.queries = ["who broke it?", "what broke? who broke it?", "a lamp. who broke it?"];
    for (const q of several.queries)
      expect((await app.passages.searchUnbounded(bookId, q, { turn: several })).status).toBe("ok");
    expect(queries()).toBe(before + 2);
    // A cancelled turn makes no further calls.
    const ac = new AbortController();
    ac.abort();
    await expect(
      app.passages.searchUnbounded(bookId, "another question", { turn: turnScope({ signal: ac.signal }) }),
    ).rejects.toBeDefined();
  });

  it("waits for approval when embedding costs money, then runs (ING-14)", async () => {
    const fake = new FakeAdapter();
    const { c, providerId } = await start(fake);
    app.ai.catalogue.put(
      chatModel("fake:embed-paid", {
        roles: ["embed"],
        prices: { input: 0.02, output: 0 },
        embedding: { dimensions: 8, normalisation: "l2", revision: "p", maxInputTokens: 512 },
      }),
    );
    app.ai.providers.bind({ role: "embed", providerId, modelId: "fake:embed-paid" }, null);
    const rec = await importBook(c, fixtureEpub("stevenson-jekyll-hyde"), "jh.epub");
    const bookId = rec.result!.bookId;
    await app.passages.idle();
    const s = app.passages.status(bookId);
    expect(s).toMatchObject({ state: "pending", reason: "awaiting-approval" });
    expect(s.estimate!.high).toBeGreaterThan(0);
    expect(fake.embedCalls).toHaveLength(0);
    expect(app.passages.waiting().map((w) => w.bookId)).toEqual([bookId]);
    // A start or a catalogue change that leaves the space as it was changes nothing.
    app.passages.embedBindingChanged();
    await app.passages.idle();
    expect(app.passages.status(bookId)).toMatchObject({ state: "pending", reason: "awaiting-approval" });
    const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string })
      .id;
    expect(app.passages.approve(undefined, adminId)).toEqual([bookId]);
    await app.passages.idle();
    expect(app.passages.capability(bookId).tier).toBe("searchable");
    // The approved run is charged to the approving admin, under the run's job cap.
    const recs = app.ai.records.list({ purpose: "passages" });
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.every((r) => r.payerUserId === adminId && r.outcome === "ok")).toBe(true);
    // A paid run interrupted after it started resumes on restart without a second approval.
    app.instance.db
      .prepare(`UPDATE facet_status SET state = 'running', reason = NULL, approved_by = ? WHERE book_id = ?`)
      .run(adminId, bookId);
    app.passages.resume();
    await app.passages.idle();
    expect(app.passages.status(bookId)).toMatchObject({ state: "ready", reason: null });
    // A restart finds nothing to do.
    const calls = fake.embedCalls.length;
    app.passages.resume();
    await app.passages.idle();
    expect(fake.embedCalls).toHaveLength(calls);
    expect(app.passages.status(bookId).state).toBe("ready");
  });
});

const requireModel = process.env["LORE_REQUIRE_EMBED_MODEL"] === "1";
const haveModel = modelInstalled(defaultModelsDir);

describe.runIf(haveModel || requireModel)(
  "the bundled embedding model (AI-10, ING-40; Done when: a fixture becomes searchable with no external provider)",
  { tags: ["integration"] },
  () => {
    it("makes a fixture searchable with no outbound connection", { timeout: 300_000 }, async () => {
      expect(haveModel, "the bundled model is not installed: run node tools/models/fetch.ts").toBe(true);
      const t = testEnv({ LORE_INGESTION__AUTO_TIER: "searchable" });
      const fake = new FakeAdapter();
      const app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake } } });
      const outbound: string[] = [];
      const real = globalThis.fetch;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname !== "127.0.0.1") outbound.push(url.host);
        return real(input, init);
      });
      try {
        const adminId = (
          app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }
        ).id;
        const rec = await importBook(
          { app, headers: cookieFor(app, adminId) },
          fixtureEpub("stevenson-jekyll-hyde"),
          "jh.epub",
        );
        const bookId = rec.result!.bookId;
        await app.passages.idle();
        const cap = app.passages.capability(bookId);
        expect(cap).toMatchObject({
          tier: "searchable",
          passages: {
            state: "ready",
            active: { spaceId: "in-process:bge-small-en-v1.5@ea104dacec62c0de699686887e3f920caeb4f3e3" },
          },
        });
        const r = await app.passages.searchUnbounded(
          bookId,
          "the lawyer reads the will that leaves everything to Hyde",
          {
            limit: 5,
          },
        );
        expect(r.status).toBe("ok");
        if (r.status !== "ok") return;
        const texts = r.hits.map((h) =>
          app.text
            .getBlocks(bookId, { fromSeq: h.startSeq, toSeq: h.endSeq })
            .map((b) => b.text)
            .join(" "),
        );
        // The passage where the will itself is read (it names Hyde as "friend and benefactor") is in the
        // top three: with this small model it ranks third, behind two passages about Utterson and Hyde.
        expect(texts.slice(0, 3).some((x) => /benefactor/.test(x))).toBe(true);
        expect(r.hits[0]!.score).toBeGreaterThan(r.hits[4]!.score - 1e-9);
        // Every embedding call was made in process and is recorded, free.
        const recs = app.ai.records.list({ purpose: "passages" }, 500);
        expect(recs.length).toBeGreaterThan(0);
        expect(recs.every((x) => x.adapter === "in-process" && x.actualCost === 0 && x.tokensExact)).toBe(true);
        expect(outbound).toEqual([]);

        // Old vectors serve until the new set is complete (AI-12): the bundled space stays searchable while
        // a new binding's run is held, and the query is embedded in the bundled space, never the new one.
        let release!: () => void;
        const gate = new Promise<void>((res) => (release = res));
        const original = fake.embed.bind(fake);
        fake.embed = async (tg: AdapterTarget, req: EmbedRequest) => {
          await gate;
          return original(tg, req);
        };
        const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
        app.ai.catalogue.put(
          chatModel("fake:embed", {
            roles: ["embed"],
            prices: { input: 0, output: 0 },
            embedding: { dimensions: 8, normalisation: "l2", revision: "x", maxInputTokens: 512 },
          }),
        );
        app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed" }, null);
        await new Promise((res) => setTimeout(res, 20));
        expect(app.passages.status(bookId).state).toBe("running");
        const during = await app.passages.searchUnbounded(bookId, "the will", { limit: 1 });
        expect(during).toMatchObject({ status: "ok", spaceId: cap.passages.active!.spaceId });
        release();
        await app.passages.idle();
        expect(app.passages.status(bookId).active!.spaceId).toBe("openai-compatible:embed@x");
      } finally {
        spy.mockRestore();
        await app.stop("test");
        t.cleanup();
      }
    });
  },
);

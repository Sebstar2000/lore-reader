// SPDX-License-Identifier: AGPL-3.0-only
// The `ideas` facet on a real instance (M21, PHIL-1 to PHIL-6, PHIL-I1, PHIL-I2): a run end to end with a
// fake model on an invented book of essays, the facet's own validation rules, argument-state snapshots
// at every section end and per unit, open-policy signposting, "only up to here" leak checks at several
// points, and no apparatus attributed to the author. No live model calls.
import { afterEach, describe, expect, it } from "vitest";
import { comparePoints, type Locator } from "@lore/api";
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import type { App } from "../app.ts";
import { computeBoundary } from "../boundary/core.ts";
import { chatModel, FakeAdapter, type Scripted } from "../testing/ai.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import {
  catalogue,
  plainPage,
  essays,
  essaysEpub,
  ideasResponder,
  introduction,
  type IdeasOptions,
} from "../testing/ideas.ts";
import { api, fixtureEpub, importBook, type Client, readingBasis, upload } from "../testing/library.ts";
import { buildEpub } from "../testing/zip.ts";
import { checkIdeasFact } from "./ideas.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_INGESTION__AUTO_TIER: "searchable",
  LORE_SYNC__FRONTIER_TOLERANCE_CHARS: "0",
};

interface World {
  t: TestEnv;
  app: App;
  calls: string[];
  /** Every request the fake model received, in order. */
  requests: ChatRequest[];
  adminId: string;
  admin: Client;
}

let worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds) {
    await w.app.stop("test");
    w.t.cleanup();
  }
  worlds = [];
});

async function world(
  o: IdeasOptions = {},
  change: (req: ChatRequest, answer: Scripted) => Scripted = (_, answer) => answer,
): Promise<World> {
  const t = testEnv(env);
  const fake = new FakeAdapter();
  const r = ideasResponder(o);
  const requests: ChatRequest[] = [];
  fake.respond = (req) => {
    requests.push(req);
    return change(req, r.respond(req));
  };
  // No `facets` option: the release facets register by default.
  const app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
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
  const w = { t, app, calls: r.calls, requests, adminId, admin: { app, headers: cookieFor(app, adminId) } };
  worlds.push(w);
  return w;
}

async function importEssays(w: World): Promise<{ bookId: string; version: string }> {
  const rec = await importBook(w.admin, essaysEpub(), "garden.epub");
  await w.app.ingestion.runner.idle();
  return { bookId: rec.result!.bookId, version: rec.result!.contentVersion };
}

async function extract(w: World, bookId: string): Promise<void> {
  expect(w.app.ingestion.schedule(bookId, "ideas", { by: w.adminId, approve: true })).not.toBeNull();
  await w.app.ingestion.runner.idle();
}

/** Reports reading from the start through the end of counting paragraph `i`. */
async function readThrough(w: World, bookId: string, version: string, i: number): Promise<Locator> {
  const v = w.app.text.view(bookId);
  const body = v.blocks.filter((b) => v.counts(b.seq) && b.type === "paragraph");
  // From the book's first block: the translator's introduction comes before the essays.
  const from: Locator = { blockId: v.blocks[0]!.id, offset: 0 };
  const to: Locator = { blockId: body[i]!.id, offset: body[i]!.text.length };
  const s = (await api(w.admin, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${w.adminId}`)).json;
  const r = await api(w.admin, "POST", `/api/v1/books/${bookId}/reading/reports`, {
    expectedOwner: w.adminId,
    basis: await readingBasis(w.admin, w.adminId, bookId),
    contentVersion: version,
    reports: [{ reportId: `rep-${bookId.slice(0, 6)}-${i}-ideas`, kind: "span", from, to, via: "reading" }],
    position: { baseRevision: s.revision, locator: to },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json.results[0].status, JSON.stringify(r.json.results)).toBe("applied");
  return to;
}

const rows = (w: World, sql: string, ...args: (string | number)[]): Record<string, unknown>[] =>
  w.app.instance.db.prepare(sql).all(...args) as Record<string, unknown>[];

describe("the ideas facet end to end (PHIL-1, PHIL-3)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("runs from the profile, stores cited ideas and argument-state snapshots, and reaches full", async () => {
    const w = await world();
    const { bookId } = await importEssays(w);
    // The profile enabled the facet by name in data only; the book's units are its essays.
    const book = (await api(w.admin, "GET", `/api/v1/books/${bookId}`)).json;
    expect(book.profile).toMatchObject({ profileId: "philosophy-essays", policy: "open" });
    const m = (await api(w.admin, "GET", `/api/v1/books/${bookId}/text`)).json;
    expect(m.units.map((u: { kind: string; title: string }) => [u.kind, u.title])).toEqual(
      essays.map((e) => ["essay", e.title]),
    );
    expect(w.app.ingestion.capability(bookId).facets).toMatchObject({ ideas: { state: "pending" } });
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    expect(w.app.ingestion.capability(bookId).tier).toBe("full");
    expect(job.actual.micros / 1e6).toBeLessThanOrEqual(job.estimate!.money.high);

    const run = rows(w, `SELECT id FROM extraction_runs WHERE book_id = ? AND facet = 'ideas' AND active = 1`, bookId);
    const runId = run[0]!["id"] as string;
    const types = rows(w, `SELECT type, COUNT(*) AS n FROM facts WHERE run_id = ? GROUP BY type`, runId);
    const count = (t: string): number => Number(types.find((x) => x["type"] === t)?.["n"] ?? 0);
    expect(count("ideas.claim")).toBe(12);
    expect(count("ideas.argument")).toBeGreaterThan(0);
    expect(count("ideas.position")).toBeGreaterThan(0);
    // Arguments link their stated premise to a stored claim by id (factRefs) and mark the implicit one.
    const arg = JSON.parse(
      rows(w, `SELECT payload FROM facts WHERE run_id = ? AND type = 'ideas.argument' LIMIT 1`, runId)[0]![
        "payload"
      ] as string,
    ) as { premises: { claimId: string; implicit: boolean }[] };
    const claimIds = rows(w, `SELECT id FROM facts WHERE run_id = ? AND type = 'ideas.claim'`, runId).map(
      (r) => r["id"],
    );
    expect(claimIds).toContain(arg.premises[0]!.claimId);
    expect(arg.premises[1]).toMatchObject({ implicit: true, claimId: "" });
    // A position that develops an earlier one links that stored position (a chain of versions).
    const positions = rows(w, `SELECT id, payload FROM facts WHERE run_id = ? AND type = 'ideas.position'`, runId).map(
      (r) => ({ id: String(r["id"]), p: JSON.parse(String(r["payload"])) as { develops: string; previous: string } }),
    );
    const later = positions.filter((x) => x.p.develops !== "new");
    expect(later.length).toBeGreaterThan(0);
    for (const x of later) expect(positions.map((y) => y.id)).toContain(x.p.previous);
    // A reported view keeps its thinker as holder (PHIL-4).
    const ostrel = rows(
      w,
      `SELECT f.payload, f.entities FROM facts f WHERE f.run_id = ? AND f.type = 'ideas.claim' AND f.payload LIKE '%Ostrel%'`,
      runId,
    );
    expect(JSON.parse(ostrel[0]!["payload"] as string)).toMatchObject({ holder: "thinker", mode: "reports" });
    expect(JSON.parse(ostrel[0]!["entities"] as string)).toHaveLength(1);

    // PHIL-3: a book-scoped snapshot at every section end, and a unit-scoped one per essay.
    const v = w.app.text.view(bookId);
    const snaps = rows(
      w,
      `SELECT s.scope_kind, s.unit_id, b.seq FROM snapshots s JOIN blocks b ON b.id = s.as_of_block AND b.book_id = ? AND b.content_version = ?
       WHERE s.run_id = ?`,
      bookId,
      v.contentVersion,
      runId,
    );
    const sectionEnds = v.sections
      .filter((s) => s.counts)
      .map((s) => Math.max(...v.blocks.filter((b) => b.sectionId === s.id).map((b) => b.seq)));
    expect(
      snaps
        .filter((s) => s["scope_kind"] === "book")
        .map((s) => s["seq"])
        .sort(),
    ).toEqual(sectionEnds.sort());
    expect(
      snaps
        .filter((s) => s["scope_kind"] === "unit")
        .map((s) => s["unit_id"])
        .sort(),
    ).toEqual(m.units.map((u: { id: string }) => u.id).sort());

    // Concept names add to future terms only when rare; thinker names always (facet contract §4).
    const terms = rows(w, `SELECT term FROM term_contributions WHERE book_id = ? AND source = 'ideas'`, bookId).map(
      (r) => r["term"],
    );
    expect(terms).toEqual(expect.arrayContaining(["Ostrel", "Corvane", "prohairesis"]));
    expect(terms).not.toContain("assent");
  });

  it("never reads the translator's introduction, so no apparatus is attributed to the author (PHIL-I1)", async () => {
    const w = await world();
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    const payloads = rows(w, `SELECT payload FROM facts WHERE facet = 'ideas'`).map((r) => String(r["payload"]));
    for (const line of introduction) expect(payloads.join("\n")).not.toContain(line.slice(0, 30));
    expect(payloads.join("\n")).not.toContain("pleasure is the only good");
    // Corvane is met only in the fourth essay, never earlier, though the introduction names him first.
    const v = w.app.text.view(bookId);
    const corvane = rows(w, `SELECT first_block FROM entities WHERE name = 'Corvane'`)[0]!;
    const seq = v.blocks.find((b) => b.id === corvane["first_block"])!.seq;
    expect(v.counts(seq)).toBe(true);
    expect(v.sections.find((s) => s.id === v.blocks[seq]!.sectionId)!.title).toBe("Of Endings");
  });

  it("keeps every ideas item and snapshot within the point under only up to here (PHIL-I2)", async () => {
    const w = await world();
    const { bookId, version } = await importEssays(w);
    await extract(w, bookId);
    const v = w.app.text.view(bookId);
    for (const i of [0, 2, 4, 7, 10]) {
      const to = await readThrough(w, bookId, version, i);
      const point = { seq: v.blocks.find((b) => b.id === to.blockId)!.seq, offset: to.offset };
      const b = w.app.boundary.resolve(w.adminId, { bookIds: [bookId] }, "up-to-here");
      const facts = w.app.bounded.factPayloads(b, { facet: "ideas" });
      expect(facts.length).toBeGreaterThan(0);
      for (const f of facts) {
        expect(comparePoints(f.stamp, point)).toBeLessThanOrEqual(0);
        expect(f.flags.forward).toBe(false);
      }
      const snaps = w.app.bounded.snapshot(b, "ideas.argument-state", "book");
      for (const s of snaps) expect(comparePoints(s.stamp, point)).toBeLessThanOrEqual(0);
      // No entity met after the point is served (thinker names are future terms).
      for (const e of w.app.bounded.entities(b)) expect(comparePoints(e.stamp, point)).toBeLessThanOrEqual(0);
    }
  });

  it("serves later ideas under the open policy, flagged forward for signposting (PHIL-2, PHIL-6)", async () => {
    const w = await world();
    const { bookId, version } = await importEssays(w);
    await extract(w, bookId);
    await readThrough(w, bookId, version, 1);
    const open = w.app.boundary.resolve(w.adminId, { bookIds: [bookId] }, "follow");
    const facts = w.app.bounded.factPayloads(open, { facet: "ideas" });
    expect(facts.some((f) => f.flags.forward)).toBe(true);
    expect(facts.some((f) => !f.flags.forward)).toBe(true);
    // Every later item is flagged; none earlier is.
    const point = open.books[0]!.readerPoint!;
    for (const f of facts) expect(f.flags.forward).toBe(comparePoints(f.stamp, point) > 0);
  });
});

describe(
  "per-unit: a jump straight to a later essay (BND-3, review 2)",
  { tags: ["integration"], timeout: 60_000 },
  () => {
    it("serves only what rests wholly inside the reached essay, and its summary saw nothing else", async () => {
      const w = await world();
      const { bookId } = await importEssays(w);
      await extract(w, bookId);
      const v = w.app.text.view(bookId);
      const unit = v.units[1]!;
      const inUnit = (seq: number): boolean => seq >= unit.startSeq && seq <= unit.endSeq;
      const end = v.blockEnd(unit.endSeq);
      const b = computeBoundary({
        userId: w.adminId,
        mode: "follow",
        now: new Date(0),
        scope: "book",
        members: [
          {
            view: v,
            policy: "per-unit",
            frontier: end,
            position: end,
            storedRange: null,
            hint: null,
            reachedUnits: [unit.id],
            toleranceChars: 0,
          },
        ],
      });
      // Every served fact's stored support (not only the citations the layer kept) lies in the essay.
      const seqOf = new Map(v.blocks.map((x) => [x.id, x.seq]));
      const facts = w.app.bounded.factPayloads(b, { facet: "ideas" });
      expect(facts.length).toBeGreaterThan(0);
      for (const f of facts) {
        const stored = JSON.parse(
          String(rows(w, `SELECT citations FROM facts WHERE id = ? LIMIT 1`, f.item.id)[0]!["citations"]),
        ) as { start: { blockId: string }; end: { blockId: string } }[];
        for (const c of stored) {
          expect(inUnit(seqOf.get(c.start.blockId)!), f.item.type).toBe(true);
          expect(inUnit(seqOf.get(c.end.blockId)!), f.item.type).toBe(true);
        }
      }
      // An argument that also rests on the first essay is held back.
      const args = rows(w, `SELECT id, citations FROM facts WHERE facet = 'ideas' AND type = 'ideas.argument'`);
      const spanning = args.filter((a) =>
        (JSON.parse(String(a["citations"])) as { end: { blockId: string } }[]).some(
          (c) => !inUnit(seqOf.get(c.end.blockId)!),
        ),
      );
      expect(spanning.length).toBeGreaterThan(0);
      for (const a of spanning) expect(facts.map((f) => f.item.id)).not.toContain(a["id"]);
      // The essay's own summary is served; the book summary is not (the first essay was skipped).
      const snaps = w.app.bounded.snapshot(b, "ideas.argument-state", "book");
      expect(snaps.map((s) => [s.item.scopeKind, s.item.unitId])).toEqual([["unit", unit.id]]);
      // The model writing that summary was given only this essay's text and facts resting in it.
      const unitParas = new Set(essays[1]!.paras);
      const unitRequests = w.requests.filter((r) => {
        const props = (r.schema as { properties?: Record<string, { properties?: object }> }).properties ?? {};
        return "snapshots" in props && Object.keys(props["facts"]?.properties ?? {}).length === 0;
      });
      const mine = unitRequests.filter((r) =>
        r.parts.some((p) => p.kind === "user" && p.text.includes(essays[1]!.paras[0]!)),
      );
      expect(mine.length).toBeGreaterThan(0);
      for (const r of mine) {
        const known = r.parts
          .filter((p) => p.text.startsWith("Known facts:"))
          .map((p) => p.text)
          .join("\n");
        for (const e of essays.filter((_, i) => i !== 1)) for (const para of e.paras) expect(known).not.toContain(para);
        const user = r.parts
          .filter((p) => p.kind === "user")
          .map((p) => p.text)
          .join("\n");
        for (const line of user.split("\n").filter((l) => l.startsWith("[b")))
          expect(unitParas.has(line.replace(/^\[b\d+\] /, ""))).toBe(true);
      }
    });
  },
);

describe("a unit-only edit (review risk: cache estimate)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("plans the steps a unit change invalidates instead of predicting cache hits", async () => {
    const w = await world();
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    // Same prose, units rejected: every step's input carries different units, so nothing is free.
    const up = await upload(w.admin, essaysEpub(), "garden.epub", { targetBookId: bookId });
    const pre = await api(w.admin, "POST", `/api/v1/imports/${up.json.id}/preflight`, {
      revision: up.json.report.revision,
      edits: { units: { accept: false }, profile: { profileId: "philosophy-essays", policy: "open" } },
    });
    expect(pre.status, JSON.stringify(pre.json)).toBe(200);
    const done = await api(w.admin, "POST", `/api/v1/imports/${up.json.id}/confirm`, {
      revision: pre.json.report.revision,
    });
    expect(done.status).toBe(200);
    const planned = await api(w.admin, "POST", `/api/v1/admin/books/${bookId}/ingestion/ideas/plan`, {});
    expect(planned.status, JSON.stringify(planned.json)).toBe(200);
    const e = planned.json.estimate;
    expect(e.cachedSteps).toBeLessThan(e.modelSteps);
    expect(e.money.high).toBeGreaterThan(0);
  });
});

describe("the ideas facet's own rules", { tags: ["unit"] }, () => {
  const text = "We are disturbed not by events but by our judgements about them. Ostrel says pain is evil.";
  const claim = (payload: object, entityKinds: string[] = []): string | null =>
    checkIdeasFact({ type: "ideas.claim", payload, entityKinds, text });
  it("rejects a thinker's view asserted in the author's voice, and an author's view marked reported (PHIL-4)", () => {
    expect(claim({ holder: "thinker", mode: "asserts", quote: "" }, ["ideas.thinker"])).toMatch(/reported or quoted/);
    expect(claim({ holder: "thinker", mode: "reports", quote: "" }, [])).toMatch(/name that thinker/);
    expect(claim({ holder: "author", mode: "reports", quote: "" })).toMatch(/not the author's own/);
    expect(claim({ holder: "thinker", mode: "reports", quote: "Ostrel says pain" }, ["ideas.thinker"])).toBeNull();
  });
  it("rejects a quote that is not verbatim", () => {
    expect(claim({ holder: "author", mode: "asserts", quote: "we are troubled by events" })).toMatch(/verbatim/);
    expect(claim({ holder: "author", mode: "asserts", quote: "WE ARE  disturbed" })).toBeNull();
  });
  it("refuses evidence that says what it supports by a key of its answer, which a reader would see", () => {
    const evidence = (supports: string) =>
      checkIdeasFact({ type: "ideas.evidence", payload: { supports, quote: "" }, entityKinds: [], text: "" });
    expect(evidence("c5")).toMatch(/not by a key/);
    expect(evidence("That a garden needs patience.")).toBeNull();
  });

  it("keeps implicit premises unquoted and at most two (PHIL-5)", () => {
    const arg = (premises: object[]): string | null =>
      checkIdeasFact({ type: "ideas.argument", payload: { holder: "author", premises }, entityKinds: [], text });
    const stated = { statement: "s", implicit: false, claimId: "", quote: "We are disturbed" };
    const implicit = { statement: "i", implicit: true, claimId: "", quote: "" };
    expect(arg([stated, implicit, implicit])).toBeNull();
    expect(arg([stated, implicit, implicit, implicit])).toMatch(/at most two/);
    expect(arg([stated, { ...implicit, quote: "We are disturbed" }])).toMatch(/no quote/);
    expect(arg([implicit])).toMatch(/stated premise/);
  });
});

describe("rejected output on a real run", { tags: ["integration"], timeout: 60_000 }, () => {
  it("keeps a thinker's view off the author when the model attributes it wrongly (PHIL-4)", async () => {
    const w = await world({ misattribute: true });
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    // The verifier, given the cited attribution, refuses it, so the wrong claim is not stored.
    const claims = rows(w, `SELECT payload FROM facts WHERE facet = 'ideas' AND type = 'ideas.claim'`).map((r) =>
      JSON.parse(String(r["payload"])),
    ) as { statement: string; holder: string }[];
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.filter((c) => c.statement.includes("Ostrel"))).toEqual([]);
    expect(claims.every((c) => c.holder === "author")).toBe(true);
  });

  it("learns a claim at the end of its quote when the citation gives only the quote's first words", async () => {
    const w = await world({ citeOpening: true });
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    const claims = rows(
      w,
      `SELECT payload, learned_block, learned_offset FROM facts WHERE facet = 'ideas' AND type = 'ideas.claim'`,
    );
    expect(claims.length).toBeGreaterThan(0);
    const view = w.app.text.view(bookId);
    for (const c of claims) {
      const { quote } = JSON.parse(String(c["payload"])) as { quote: string };
      const text = view.blocks.find((b) => b.id === c["learned_block"])!.text;
      expect(Number(c["learned_offset"])).toBeGreaterThanOrEqual(text.indexOf(quote) + quote.length);
    }
  });

  it("drops an argument whose implicit premise is quoted, with the reason recorded (PHIL-5)", async () => {
    const w = await world({ quoteImplicit: true });
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    // The argument is one item among the window's claims (one call returns both, D28): it alone is
    // rejected, and the run goes on with the rest.
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    expect(rows(w, `SELECT id FROM facts WHERE facet = 'ideas' AND type = 'ideas.claim'`).length).toBeGreaterThan(0);
    const events = rows(
      w,
      `SELECT detail FROM ingestion_events WHERE book_id = ? AND kind = 'rejected' AND rule = 'facet'`,
      bookId,
    ).map((r) => String(r["detail"]));
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((d) => /implicit premise carries no quote/.test(d))).toBe(true);
    expect(rows(w, `SELECT id FROM facts WHERE facet = 'ideas' AND type = 'ideas.argument'`)).toHaveLength(0);
  });

  it("moves a stamp to the verifier's later evidence, and drops a fact resting on another unit (D28)", async () => {
    // Numbered entries, many to a section: a window holds several units, so evidence can cross one.
    const w = await world({ laterEvidence: true });
    const rec = await importBook(w.admin, fixtureEpub("meditations-long"), "m.epub");
    await w.app.ingestion.runner.idle();
    const bookId = rec.result!.bookId;
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    const v = w.app.text.view(bookId);
    const seq = (id: string): number => v.blocks.find((b) => b.id === id)!.seq;
    const claims = rows(
      w,
      `SELECT learned_block, citations FROM facts WHERE facet = 'ideas' AND type = 'ideas.claim'`,
    ).map((r) => ({
      learned: seq(String(r["learned_block"])),
      cited: (JSON.parse(String(r["citations"])) as { start: { blockId: string } }[]).map((c) => seq(c.start.blockId)),
    }));
    expect(claims.length).toBeGreaterThan(0);
    // A kept claim is stamped at the block after its citation, which joined its support; a citation in
    // a window's last block has no later block to quote, so its stamp stays.
    expect(claims.filter((c) => c.learned > Math.min(...c.cited)).length).toBeGreaterThan(0);
    for (const c of claims) {
      expect([Math.min(...c.cited), Math.min(...c.cited) + 1]).toContain(c.learned);
      expect(c.cited).toContain(c.learned);
      // Never across units: the stamp is in the same unit as the citation.
      expect(v.blocks[c.learned]!.unitId).toBe(v.blocks[Math.min(...c.cited)]!.unitId);
    }
    const details = rows(
      w,
      `SELECT detail FROM ingestion_events WHERE book_id = ? AND kind = 'unverified' AND rule = 'support'`,
      bookId,
    ).map((r) => String(r["detail"]));
    expect(details.some((d) => /another unit/.test(d))).toBe(true);
  });

  it("fails the run, rather than reaching full, when snapshot steps return no snapshot (PHIL-3)", async () => {
    const w = await world({ noSnapshots: true });
    const { bookId } = await importEssays(w);
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state).toBe("failed");
    expect(w.app.ingestion.capability(bookId).tier).not.toBe("full");
  });

  it("fails when the model finds nothing in the whole book, or nothing in a long passage (PHIL-3)", async () => {
    const long = `${plainPage} ${"It says no more than that. ".repeat(100)}`.trim();
    for (const [o, bytes] of [
      [{ silent: true }, essaysEpub("urn:lore-test:silent")],
      [{}, essaysEpub("urn:lore-test:long", undefined, { before: 1, paras: [long] })],
    ] as const) {
      const w = await world(o);
      const rec = await importBook(w.admin, bytes, "quiet.epub");
      await w.app.ingestion.runner.idle();
      const { bookId } = rec.result!;
      await extract(w, bookId);
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
      expect(job.state).toBe("failed");
      expect(JSON.stringify(job.error)).toContain("no valid book snapshot");
      expect(w.app.ingestion.capability(bookId).tier).not.toBe("full");
    }
  });

  it("goes on past a page that argues nothing, first in the book or between essays (PHIL-3)", async () => {
    for (const before of [0, 2]) {
      const w = await world();
      const rec = await importBook(
        w.admin,
        essaysEpub(`urn:lore-test:plain-${before}`, undefined, { before }),
        "plain.epub",
      );
      await w.app.ingestion.runner.idle();
      const { bookId } = rec.result!;
      await extract(w, bookId);
      expect(w.calls.filter((c) => c === "nothing").length, "the page was asked about").toBeGreaterThan(0);
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
      expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
      expect(w.app.ingestion.capability(bookId).tier).toBe("full");
      // The page has no snapshot of its own; every essay's end still has one.
      const ends = rows(
        w,
        `SELECT DISTINCT s.as_of_block AS b FROM snapshots s JOIN extraction_runs r ON r.id = s.run_id WHERE r.book_id = ?`,
        bookId,
      ).map((x) => w.app.text.view(bookId).blocks.find((b) => b.id === x["b"])!.text);
      expect(ends).not.toContain(plainPage);
      for (const e of essays) expect(ends).toContain(e.paras.at(-1)!);
    }
  });
});

describe("a long list that argues nothing", { tags: ["integration"], timeout: 60_000 }, () => {
  const run = async (o: Parameters<typeof world>[0], answer?: Parameters<typeof world>[1]) => {
    const w = await world(o, answer);
    const bytes = essaysEpub("urn:lore-test:catalogue", undefined, {
      before: essays.length,
      paras: catalogue,
      times: 3,
    });
    const { bookId } = (await importBook(w.admin, bytes, "catalogue.epub")).result!;
    await w.app.ingestion.runner.idle();
    await extract(w, bookId);
    return { w, bookId, job: w.app.ingestion.jobs.latest(bookId, "extract", "ideas")! };
  };

  it("reaches full when the book ends with a publisher's catalogue, and records what it skipped (PHIL-3)", async () => {
    expect(catalogue.join(" ").split(" ").length).toBeGreaterThan(1000);
    const { w, bookId, job } = await run({});
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    expect(w.app.ingestion.capability(bookId).tier).toBe("full");
    // Both its step in the book's sequence and its own unit's step were asked and skipped.
    const skipped = rows(
      w,
      `SELECT step_key FROM ingestion_events WHERE book_id = ? AND kind = 'rejected' AND rule = 'empty'`,
      bookId,
    ).map((r) => String(r["step_key"]).split(":")[0]);
    expect(skipped.sort()).toEqual(["prog", "unit"]);
    // The last essay's snapshot is still the book's latest.
    const v = w.app.text.view(bookId);
    const ends = rows(
      w,
      `SELECT DISTINCT s.as_of_block AS b FROM snapshots s JOIN extraction_runs r ON r.id = s.run_id WHERE r.book_id = ?`,
      bookId,
    ).map((r) => v.blocks.find((b) => b.id === r["b"])!);
    expect(ends.sort((a, b) => a.seq - b.seq).at(-1)!.text).toBe(essays.at(-1)!.paras.at(-1)!);
    // A reader who has read past the catalogue is still given it.
    const last = ends.at(-1)!;
    const end = v.blocks.at(-1)!;
    expect(last.seq).toBeLessThan(end.seq);
    const past = computeBoundary({
      userId: w.adminId,
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view: v,
          policy: "progressive",
          frontier: v.blockEnd(end.seq),
          position: v.blockEnd(end.seq),
          storedRange: null,
          hint: null,
          reachedUnits: [],
          toleranceChars: 0,
        },
      ],
    });
    const book = w.app.bounded
      .snapshot(past, "ideas.argument-state", "book")
      .filter((x) => x.item.scopeKind !== "unit");
    expect(book.map((x) => x.stamp.seq)).toEqual([last.seq]);
  });

  it("still fails when another pass found an idea in the list (PHIL-3)", async () => {
    const { job } = await run({}, (req, answer) => {
      const schema = JSON.stringify(req.schema ?? {});
      const h = /^\[(b\d+)\](?: \([^)]*\))? Printed for the Garden Press/m.exec(
        req.parts.map((p) => p.text).join("\n"),
      )?.[1];
      if (!h || !schema.includes('"ideas.claim"') || !("text" in answer)) return answer;
      const claim = {
        key: "c1",
        payload: { statement: plainPage, holder: "author", mode: "asserts", kind: "principle", quote: "Printed for" },
        entities: [],
        citations: [{ h, quote: plainPage }],
      };
      return { ...answer, text: JSON.stringify({ facts: { "ideas.claim": [claim] } }) };
    });
    expect(job.state).toBe("failed");
    expect(JSON.stringify(job.error)).toContain("no valid book snapshot");
  });
});

describe("what a run reads of its own earlier work (ING-21)", { tags: ["integration"], timeout: 60_000 }, () => {
  it("keeps the reconcile step's input flat across a long book, however many positions it has taken", async () => {
    const isReconcile = (req: ChatRequest): boolean => JSON.stringify(req.schema ?? {}).includes('"ideas.position"');
    let taken = 0;
    // Every step takes eight new positions, the most one may: far more over the book than a step may read.
    const w = await world({}, (req, answer) => {
      if (!isReconcile(req) || !("text" in answer)) return answer;
      const v = JSON.parse(answer.text) as { facts: Record<string, { payload: object }[]> };
      const [one] = v.facts["ideas.position"]!;
      v.facts["ideas.position"] = Array.from({ length: 8 }, (_, i) => {
        const question = `Is habit${++taken} good?`;
        return { ...one!, key: `p${i + 1}`, payload: { ...one!.payload, question, develops: "new", previous: "" } };
      });
      return { ...answer, text: JSON.stringify(v) };
    });
    const chapters = Array.from({ length: 16 }, (_, i) => ({
      id: `c${i}`,
      title: `Of Habit ${i + 1}`,
      body: `<p>Habit number ${i + 1} is kept by daily work, and what is kept grows.</p><p>So choose habit ${i + 1} with care.</p>`,
    }));
    const metadataExtra = `<dc:subject>Philosophy</dc:subject><dc:subject>Essays</dc:subject><dc:creator>Test Author</dc:creator>`;
    const epub = buildEpub({ title: "Long Garden", identifier: "urn:lore-test:long", metadataExtra, chapters });
    const { bookId } = (await importBook(w.admin, epub, "long.epub")).result!;
    await w.app.ingestion.runner.idle();
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "ideas")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    expect(taken).toBeGreaterThan(100);
    const read = w.requests.filter(isReconcile).map((req) => {
      const text = req.parts.map((p) => p.text).join("\n");
      return { positions: text.match(/^f\d+: ideas\.position: /gm)?.length ?? 0, chars: text.length };
    });
    // It grows to its limit, then stays there to the end of the book.
    const full = read.filter((x) => x.positions === 40);
    expect(Math.max(...read.map((x) => x.positions))).toBe(40);
    expect(full.length).toBeGreaterThan(5);
    const sizes = full.map((x) => x.chars);
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeLessThan(1.1);
  });
});

describe("only up to here in conversations on an ideas book (PHIL-2)", { tags: ["unit"] }, () => {
  it("offers it under the open and per-unit policies, not under progressive", async () => {
    const { headerOf } = await import("../conversation/engine.ts");
    const { computeBoundary } = await import("../boundary/core.ts");
    const { tinyView } = await import("../boundary/testing.ts");
    const view = tinyView([{ title: "Essays", paras: ["One.", "Two."], units: ["u1", "u2"] }]);
    const header = (policy: "open" | "per-unit" | "progressive"): string[] =>
      headerOf(
        computeBoundary({
          userId: "u",
          mode: "follow",
          now: new Date(0),
          scope: "book",
          members: [
            {
              view,
              policy,
              frontier: { seq: 0, offset: 4 },
              position: null,
              storedRange: null,
              hint: null,
              reachedUnits: ["u1"],
              toleranceChars: 0,
            },
          ],
        }),
      ).overrides.map((o) => o.mode);
    expect(header("open")).toContain("up-to-here");
    expect(header("per-unit")).toContain("up-to-here");
    expect(header("progressive")).not.toContain("up-to-here");
  });
});

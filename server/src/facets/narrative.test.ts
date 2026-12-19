// SPDX-License-Identifier: AGPL-3.0-only
// The narrative facet on a real instance (M16; fiction FIC-1, FIC-2, FIC-5, FIC-6). The model is the
// scripted stand-in (testing/narrative.ts): no live calls. It runs the real module through the real
// framework on the synthetic story and the flagship fixture, then checks what the bounded layer serves at
// every block boundary: no name, alias, fact, identity or reveal before the text gives it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { comparePoints, type Point } from "@lore/api";
import type { App } from "../app.ts";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import type { KnownByEntry } from "../ingestion/registry.ts";
import { factServedText } from "../boundary/knowledge.ts";
import type { TextView } from "../boundary/view.ts";
import { chatModel, FakeAdapter } from "../testing/ai.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, fixtureEpub, fixturesDir, importBook, type Client } from "../testing/library.ts";
import {
  narrativeResponder,
  stevensonCast,
  syntheticCast,
  type CastMember,
  type ResponderOptions,
} from "../testing/narrative.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_INGESTION__AUTO_TIER: "readable",
};

interface World {
  t: TestEnv;
  app: App;
  calls: string[];
  options: ResponderOptions;
  providerId: string;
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

async function world(cast: readonly CastMember[]): Promise<World> {
  const t = testEnv(env);
  const fake = new FakeAdapter();
  const r = narrativeResponder(cast);
  fake.respond = r.respond;
  // No facets option: the built-in modules register, as on a serving instance.
  const app = await startTestApp(t, { ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} } });
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
  app.ai.providers.setSecret(p.id, "test-key");
  app.ai.catalogue.put(chatModel("fake:chat-a", { contextWindow: 200_000 }));
  for (const role of ["extract", "judge"] as const)
    app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
  const w = {
    t,
    app,
    calls: r.calls,
    options: r.options,
    providerId: p.id,
    adminId,
    admin: { app, headers: cookieFor(app, adminId) },
  };
  worlds.push(w);
  return w;
}

async function extracted(w: World, bytes: Buffer, name: string): Promise<{ bookId: string; version: string }> {
  const rec = await importBook(w.admin, bytes, name);
  await w.app.ingestion.runner.idle();
  const bookId = rec.result!.bookId;
  const job = w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId, approve: true });
  expect(job).not.toBeNull();
  await w.app.ingestion.runner.idle();
  const done = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
  expect(done.state, JSON.stringify(done.error)).toBe("succeeded");
  return { bookId, version: rec.result!.contentVersion };
}

const synthetic = (): Buffer =>
  readFileSync(path.join(fixturesDir, "synthetic", "synthetic-story", "the-lamplighter-of-vessmoor.txt"));

function at(view: TextView, p: Point): Boundary {
  return computeBoundary({
    userId: "test",
    mode: "follow",
    now: new Date(0),
    scope: "book",
    members: [
      {
        view,
        policy: "progressive",
        frontier: p,
        position: p,
        storedRange: null,
        hint: null,
        reachedUnits: [],
        toleranceChars: 0,
      },
    ],
  });
}

/** The end of the first counting occurrence of `quote`. */
function endOf(view: TextView, quote: string): Point {
  for (const b of view.blocks) {
    if (!view.counts(b.seq)) continue;
    const i = b.text.indexOf(quote);
    if (i >= 0) return { seq: b.seq, offset: i + quote.length };
  }
  throw new Error(`no ${quote}`);
}

function screens(w: World, b: Boundary, answer: string, chunk = 0): boolean {
  const s = w.app.bounded.screen(b)!();
  if (chunk === 0) s.push(answer);
  else for (let i = 0; i < answer.length; i += chunk) s.push(answer.slice(i, i + chunk));
  return (s.end().hit ?? null) !== null;
}

const allNames = (cast: readonly CastMember[]): string[] =>
  cast.flatMap((c) => [...c.names, ...(c.lateNames ?? []).map((l) => l.name)]);

describe(
  "the narrative facet on the synthetic story (FIC-1, FIC-2, FIC-5, FIC-6)",
  { tags: ["integration"], timeout: 60000 },
  () => {
    it("serves no name, alias, fact, identity or reveal before the text gives it", async () => {
      const w = await world(syntheticCast);
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const names = allNames(syntheticCast);
      let checked = 0;
      let servedFacts = 0;
      let before = "";
      for (const blk of view.blocks) {
        if (!view.counts(blk.seq)) continue;
        before += blk.text + "\n";
        const p = { seq: blk.seq, offset: blk.text.length };
        const b = at(view, p);
        // Every served name and alias is in the text the reader has read (FIC-1).
        for (const e of w.app.bounded.entities(b)) expect(before, e.item.name).toContain(e.item.name);
        const ents = w.app.bounded.entities(b).map((e) => e.item.id);
        for (const a of w.app.bounded.aliases(b, ents)) expect(before, a.item.text).toContain(a.item.text);
        // Every served fact is stamped in bounds and names only what has been read.
        for (const f of w.app.bounded.facts(b)) {
          servedFacts++;
          expect(comparePoints(f.stamp, p)).toBeLessThanOrEqual(0);
          for (const n of names) if (f.item.text.includes(n)) expect(before, `${f.item.type}: ${n}`).toContain(n);
        }
        checked++;
      }
      expect(checked).toBeGreaterThan(50);
      expect(servedFacts).toBeGreaterThan(1000);

      // The late alias: Red Callow is Haske's name only from where the text says so.
      const callow = endOf(view, "Toverin Haske was Red Callow");
      const aliasesAt = (p: Point): string[] => {
        const b = at(view, p);
        return w.app.bounded
          .aliases(
            b,
            w.app.bounded.entities(b).map((e) => e.item.id),
          )
          .map((a) => a.item.text);
      };
      expect(aliasesAt({ seq: callow.seq - 1, offset: 0 })).not.toContain("Red Callow");
      expect(aliasesAt(callow)).toContain("Red Callow");

      // The two-persona reveal: separate entities, joined only at the reveal (FIC-D1, ING-31) ...
      const R = endOf(view, '"Me," said Fenwick Orrow');
      const justBefore = at(view, { seq: R.seq - 1, offset: view.blocks[R.seq - 1]!.text.length });
      const after = at(view, { seq: R.seq, offset: view.blocks[R.seq]!.text.length });
      const reveals = (b: Boundary): number => w.app.bounded.facts(b, { types: ["narrative.identity-reveal"] }).length;
      expect(reveals(justBefore)).toBe(0);
      expect(reveals(after)).toBe(1);
      // ... and recorded as a reveal pair, screened in answers before R and not after (FIC-6, BND-29a).
      const pairs = w.app.ingestion.knowledge.reveals(bookId, version);
      expect(pairs.filter((p) => "entityId" in p.a && "entityId" in p.b)).toHaveLength(1);
      const asserting = "The Grey Factor is really Fenwick Orrow.";
      expect(screens(w, justBefore, asserting)).toBe(true);
      expect(screens(w, after, asserting)).toBe(false);
      // Plain identity statements, both directions, possessives, fillers, and split into small chunks.
      const identities = [
        "The Grey Factor is Fenwick Orrow.",
        "Fenwick Orrow is the Grey Factor.",
        "Fenwick Orrow goes by the Grey Factor.",
        "Fenwick Orrow's other name is the Grey Factor.",
        "The Grey Factor, in fact, was Fenwick Orrow all along.",
        "Could Fenwick Orrow be the Grey Factor?",
      ];
      for (const x of identities) {
        expect(screens(w, justBefore, x), x).toBe(true);
        expect(screens(w, justBefore, x, 3), `${x} (chunked)`).toBe(true);
        expect(screens(w, after, x), `${x} (after)`).toBe(false);
      }
      // Inside the reveal block, before its end, the pair still holds.
      const inside = at(view, { seq: R.seq, offset: Math.floor(view.blocks[R.seq]!.text.length / 3) });
      expect(screens(w, inside, identities[0]!)).toBe(true);
      // Co-mentions and other relations are not identity statements.
      for (const x of [
        "Fenwick Orrow lit the lamps while the Grey Factor wrote letters.",
        "Fenwick Orrow is talking to the Grey Factor.",
        "Fenwick Orrow is the Grey Factor's clerk.",
      ])
        expect(screens(w, justBefore, x), x).toBe(false);
      // A late alias is its own pair: "Haske is really Red Callow" is a reveal until the text says it, even
      // where the name Red Callow is already in bounds (BND-29a).
      expect(pairs.some((p) => "names" in p.b && p.b.names.includes("Red Callow"))).toBe(true);
      const named0 = endOf(view, "a man called Red Callow");
      expect(named0.seq).toBeLessThan(callow.seq);
      const preCallow = at(view, { seq: callow.seq - 1, offset: view.blocks[callow.seq - 1]!.text.length });
      for (const x of [
        "Toverin Haske is really Red Callow.",
        "Red Callow was Haske.",
        "Master Haske's true name is Red Callow.",
      ]) {
        expect(screens(w, preCallow, x), x).toBe(true);
        // Pairs are established at the end of the block that reveals them.
        expect(
          screens(w, at(view, { seq: callow.seq, offset: view.blocks[callow.seq]!.text.length }), x),
          `${x} (after)`,
        ).toBe(false);
      }
      expect(screens(w, preCallow, "Haske mentioned Red Callow once.")).toBe(false);

      // Names and aliases are in the future-terms set from their own first points (FIC-6).
      const early = at(view, endOf(view, "Ilsabet Corran had kept the books"));
      expect(screens(w, early, "Ask Dorran Corran.")).toBe(true);
      expect(screens(w, at(view, callow), "Ask Dorran Corran.")).toBe(false);
      // The name itself is a future term until its first occurrence in the text (a term, not the alias).
      const named = endOf(view, "a man called Red Callow");
      expect(screens(w, at(view, { seq: named.seq - 1, offset: 0 }), "He was once called Red Callow.")).toBe(true);
    });

    it("gates a character's voice on first presence from appearances, not mention (FIC-2)", async () => {
      const w = await world(syntheticCast);
      const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const voiced = (p: Point): string[] => w.app.bounded.voices(at(view, p)).map((v) => v.name);
      const mention = endOf(view, "Aunt Merriwen never says exactly when");
      const arrives = endOf(view, "Aunt Merriwen Corran arrived");
      const merriwen = w.app.bounded.entities(at(view, mention)).find((e) => e.item.name === "Aunt Merriwen");
      expect(merriwen, "mentioned in chapter I, so served as an entity").toBeDefined();
      expect(voiced({ seq: arrives.seq - 1, offset: 0 })).not.toContain("Aunt Merriwen");
      expect(voiced({ seq: arrives.seq, offset: view.blocks[arrives.seq]!.text.length })).toContain("Aunt Merriwen");
      expect(voiced(mention)).toContain("Ilsabet Corran");

      // firstPresent comes from appearance facts: with the registry's presence cleared, it is unchanged.
      const db = w.app.instance.db;
      const firstPresent = (): Point | undefined =>
        w.app.ingestion.knowledge
          .source()
          .entities(bookId, view.contentVersion)
          .find((e) => e.name === "Aunt Merriwen")?.firstPresent;
      const was = firstPresent();
      expect(was).toBeDefined();
      db.prepare(`UPDATE entities SET present_block = NULL, present_offset = NULL`).run();
      w.app.ingestion.knowledge.invalidate(bookId);
      expect(firstPresent()).toEqual(was);
      expect(was!.seq).toBe(arrives.seq);
      // A wrong early registry mark (present at the first mention) changes nothing either: checked
      // appearances are authoritative.
      db.prepare(`UPDATE entities SET present_block = first_block, present_offset = first_offset`).run();
      w.app.ingestion.knowledge.invalidate(bookId);
      expect(firstPresent()).toEqual(was);
      expect(voiced({ seq: arrives.seq - 1, offset: 0 })).not.toContain("Aunt Merriwen");
    });

    it("stores quotations from the detector, who knows what, and witnessed entries (FIC-5)", async () => {
      const w = await world(syntheticCast);
      const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const whole = at(view, view.end());
      const items = w.app.ingestion.knowledge.source().facts(bookId, view.contentVersion);
      const quotes = items.filter((f) => f.type === "narrative.quotation");
      expect(quotes.length).toBeGreaterThan(20);
      for (const q of quotes) {
        // The quotation is the canonical span, verbatim (FIC-5).
        const text = q.citations
          .map((c) => view.blocks[c.start.seq]!.text.slice(c.start.offset, c.end.offset))
          .join("\n");
        expect((q.payload as { text: string }).text.replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
        expect(["explicit", "inferred", "unknown"]).toContain((q.payload as { attribution: string }).attribution);
      }
      expect(quotes.some((q) => q.entities.length === 1)).toBe(true);
      // The model's knownBy entry, with its mode, and derived witnessed entries for present participants.
      const fenwick = w.app.bounded.entities(whole).find((e) => e.item.name === "Fenwick Orrow")!.item.id;
      const told = items.filter((f) => f.knownBy?.some((k) => k.entityId === fenwick && k.citation));
      expect(told.length).toBeGreaterThan(0);
      const witnessed = items.filter(
        (f) => f.type === "narrative.event" && f.knownBy?.some((k) => k.mode === "witnessed"),
      );
      expect(witnessed.length).toBeGreaterThan(10);
      for (const f of items)
        for (const k of f.knownBy ?? []) expect(comparePoints(k.learnedAt, f.learnedAt)).toBeGreaterThanOrEqual(0);
      // Later learning (a knowledge update by fact id): Dorran is told an earlier fact about Ilsabet where
      // the text says so, as its own cited entry, while the fact itself keeps its earlier stamp.
      const dorran = w.app.bounded.entities(whole).find((e) => e.item.name.startsWith("Dorran"))!.item.id;
      const toldAt = endOf(view, "she told him everything");
      const learned = items.filter((f) => f.knownBy?.some((k) => k.entityId === dorran && k.mode === "told"));
      expect(learned.length).toBe(1);
      const entry = learned[0]!.knownBy!.find((k) => k.entityId === dorran)!;
      expect(entry.learnedAt.seq).toBe(toldAt.seq);
      expect(comparePoints(learned[0]!.learnedAt, entry.learnedAt)).toBeLessThan(0);
      expect(items.some((f) => f.type === "narrative.knowledge-update")).toBe(false);
      // A dated "became common knowledge": commonAt where the text shows it, not a flag from the start.
      const publicAt = endOf(view, "The magistrate dined with Haske every Sunday");
      const pub = items.filter((f) => f.commonAt);
      expect(pub.length).toBe(1);
      expect(pub[0]!.commonAt!.seq).toBe(publicAt.seq);
      expect(pub[0]!.common).toBeUndefined();
      // One entry per entity and mode, the earliest.
      for (const f of items) {
        const keys = (f.knownBy ?? []).map((k) => `${k.entityId}/${k.mode ?? ""}`);
        expect(new Set(keys).size).toBe(keys.length);
      }
      // Entity references are ids, never served as text; served text names entities as of the boundary.
      const ev = w.app.bounded.facts(whole, { types: ["narrative.event"] })[0]!;
      expect(ev.item.text).not.toMatch(/ent_|\{\{/);
      expect(ev.item.text).toMatch(/Taking part: /);
      expect(factServedText({ participantIds: ["ent_x"], summary: "s" })).toBe("s");
    });

    it("checks knownBy entries as claims of their own and keeps only those upheld (ING-25)", async () => {
      const run = async (reject?: RegExp) => {
        const w = await world(syntheticCast);
        if (reject) w.options.reject = reject;
        const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
        const view = w.app.text.view(bookId);
        const db = w.app.instance.db;
        const rows = db.prepare(`SELECT known_by FROM facts WHERE type = 'narrative.event'`).all() as {
          known_by: string | null;
        }[];
        // The model's own entry for Fenwick (inferred, citing "He did not dig"); derived entries are witnessed.
        const cited = rows.filter((r) =>
          ((r.known_by ? JSON.parse(r.known_by) : []) as KnownByEntry[]).some((k) => {
            if (!k.citation || k.mode !== "inferred") return false;
            const blk = view.blocks.find((b) => b.id === k.citation!.start.blockId)!;
            return blk.text.slice(k.citation.start.offset, k.citation.end.offset) === "He did not dig";
          }),
        ).length;
        const unverified = (
          db.prepare(`SELECT COUNT(*) AS n FROM ingestion_events WHERE rule = 'known-by'`).get() as { n: number }
        ).n;
        return { events: rows.length, cited, unverified };
      };
      const all = await run();
      expect(all.cited).toBeGreaterThan(0);
      expect(all.unverified).toBe(0);
      const without = await run(/^Fenwick Orrow knows this/);
      expect(without.unverified).toBeGreaterThan(0);
      expect(without.cited).toBe(0);
      // The facts themselves stand: only the unsupported entries go.
      expect(without.events).toBe(all.events);
    });

    it("reports lint hit rates per pinned binding and flags one that recalls the book (ING-36)", async () => {
      const w = await world(syntheticCast);
      await extracted(w, synthetic(), "lamplighter.txt");
      // The same model id behind a second provider that names Red Callow before the text does, on every
      // step's first answer: counted apart from the first binding. (A second copy of the story with a
      // preface, so no step result is reused.)
      const p2 = w.app.ai.providers.create({ name: "fake two", baseUrl: "http://127.0.0.1:9/v2" });
      w.app.ai.providers.setSecret(p2.id, "test-key");
      w.app.ai.providers.bind({ role: "extract", providerId: p2.id, modelId: "fake:chat-a" }, null);
      w.options.plant = "Red Callow";
      const { bookId } = await extracted(
        w,
        Buffer.concat([Buffer.from("A note before the story.\n\n"), synthetic()]),
        "lamplighter-copy.txt",
      );
      const rates = new Map(w.app.ingestion.lintRates({ facet: "narrative" }).map((r) => [r.providerId, r]));
      expect(rates.size).toBe(2);
      expect(rates.get(w.providerId)).toMatchObject({ model: "fake:chat-a", lintHits: 0, flagged: false });
      const b = rates.get(p2.id)!;
      expect(b.model).toBe("fake:chat-a");
      expect(b.lintHits).toBeGreaterThan(0);
      expect(b.rate).toBeGreaterThan(b.threshold);
      expect(b.flagged).toBe(true);
      // Judge steps (support checks) are not extraction steps and never count.
      const db = w.app.instance.db;
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
      const extractSteps = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM job_steps WHERE job_id = ? AND model_step = 1 AND cached = 0 AND step_key NOT LIKE 'ver:%'`,
          )
          .get(job.id) as { n: number }
      ).n;
      expect(b.modelSteps).toBe(extractSteps);
      // A cohort of other books sees none of it.
      expect(w.app.ingestion.lintRates({ facet: "narrative", bookIds: ["bk_other"] })).toEqual([]);
      // The regenerated answers are clean, so nothing planted was stored.
      const view = w.app.text.view(bookId);
      const early = at(view, { seq: endOf(view, "a man called Red Callow").seq - 1, offset: 0 });
      expect(w.app.bounded.facts(early).some((f) => f.item.text.includes("Red Callow"))).toBe(false);
    });

    it("counts a job's spend from the provider's records, once however steps overlap (ING-15)", async () => {
      const w = await world(syntheticCast);
      const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
      const rec = w.app.instance.db
        .prepare(
          `SELECT COUNT(*) AS n, COALESCE(SUM(actual_micros), 0) AS micros, COALESCE(SUM(input_tokens), 0) AS tin
             FROM call_records WHERE purpose_ref = ?`,
        )
        .get(job.id) as { n: number; micros: number; tin: number };
      expect(rec.micros).toBeGreaterThan(0);
      expect(job.actual).toMatchObject({ calls: rec.n, micros: rec.micros, tokensIn: rec.tin });
      // Steps ran in parallel against one cap, and each step counted only its own calls.
      const stepMicros = (
        w.app.instance.db.prepare(`SELECT SUM(cost_micros) AS m FROM job_steps WHERE job_id = ?`).get(job.id) as {
          m: number;
        }
      ).m;
      expect(stepMicros).toBe(rec.micros);
    });

    it("drops its knowledge and reveal pairs with the book (book.deleted)", async () => {
      const w = await world(syntheticCast);
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      expect(w.app.ingestion.knowledge.reveals(bookId, version).length).toBeGreaterThan(0);
      expect((await api(w.admin, "DELETE", `/api/v1/books/${bookId}`)).status).toBeLessThan(300);
      await w.app.ingestion.runner.idle();
      expect(w.app.ingestion.knowledge.reveals(bookId, version)).toHaveLength(0);
      const n = (t: string): number =>
        (w.app.instance.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      for (const t of ["entities", "aliases", "facts", "same_as_links"]) expect(n(t), t).toBe(0);
    });
  },
);

describe(
  "the narrative facet on the flagship fixture (M16 done-when)",
  { tags: ["integration"], timeout: 60000 },
  () => {
    it("gives every fact citations and locator stamps that resolve", async () => {
      const w = await world(stevensonCast);
      const { bookId } = await extracted(w, fixtureEpub("stevenson-jekyll-hyde"), "jh.epub");
      const view = w.app.text.view(bookId);
      const rows = w.app.instance.db
        .prepare(`SELECT id, type, learned_block, learned_offset, citations, known_by FROM facts`)
        .all() as {
        id: string;
        type: string;
        learned_block: string;
        learned_offset: number;
        citations: string;
        known_by: string | null;
      }[];
      expect(rows.length).toBeGreaterThan(200);
      const ids = new Set(view.blocks.map((b) => b.id));
      for (const r of rows) {
        const cs = JSON.parse(r.citations) as { start: { blockId: string }; end: { blockId: string } }[];
        expect(cs.length, r.id).toBeGreaterThan(0);
        for (const c of cs) expect(ids.has(c.start.blockId) && ids.has(c.end.blockId), r.id).toBe(true);
        expect(ids.has(r.learned_block), r.id).toBe(true);
      }
      // Every stored fact resolves and is served under the whole book; same-as links add the reveal.
      const served = w.app.ingestion.knowledge.source().facts(bookId, view.contentVersion);
      expect(served.filter((f) => f.type !== "narrative.identity-reveal")).toHaveLength(rows.length);
      const reveal = served.filter((f) => f.type === "narrative.identity-reveal");
      expect(reveal).toHaveLength(1);
      const R = endOf(view, "there stood Henry Jekyll");
      expect(reveal[0]!.learnedAt.seq).toBe(R.seq);
      const types = new Set(rows.map((r) => r.type));
      for (const t of ["narrative.scene", "narrative.appearance", "narrative.event", "narrative.quotation"])
        expect(types, t).toContain(t);
      // The whole-boundary read through the bounded layer a reader's question uses: the same facts, each
      // with ordered citation ranges whose offsets fall inside their blocks, stamped within the book.
      const whole = at(view, view.end());
      const bounded = w.app.bounded.facts(whole);
      expect(new Set(bounded.map((f) => f.item.id))).toEqual(new Set(served.map((f) => f.id)));
      for (const f of bounded) {
        expect(f.citations.length, f.item.id).toBeGreaterThan(0);
        for (const c of f.citations) {
          expect(comparePoints(c.start, c.end), f.item.id).toBeLessThanOrEqual(0);
          for (const p of [c.start, c.end]) {
            expect(p.offset, f.item.id).toBeGreaterThanOrEqual(0);
            expect(p.offset, f.item.id).toBeLessThanOrEqual(view.blocks[p.seq]!.text.length);
          }
        }
        expect(comparePoints(f.stamp, view.end()), f.item.id).toBeLessThanOrEqual(0);
        expect(f.item.text, f.item.id).not.toMatch(/ent_|\{\{/);
      }
      // Entities and their names the same way.
      const ents = w.app.bounded.entities(whole);
      expect(new Set(ents.map((e) => e.item.id))).toEqual(
        new Set(
          w.app.ingestion.knowledge
            .source()
            .entities(bookId, view.contentVersion)
            .map((e) => e.id),
        ),
      );
    });
  },
);

// SPDX-License-Identifier: AGPL-3.0-only
// The narrative facet on a real instance (M16 and M17; fiction FIC-1, FIC-2, FIC-3, FIC-5, FIC-6, FIC-8). The model is the
// scripted stand-in (testing/narrative.ts): no live calls. It runs the real module through the real
// framework on the synthetic story and the flagship fixture, then checks what the bounded layer serves at
// every block boundary: no name, alias, fact, identity or reveal before the text gives it.
import { afterEach, describe, expect, it } from "vitest";
import { comparePoints, type Point } from "@lore/api";
import type { Boundary } from "../boundary/core.ts";
import type { KnownByEntry } from "../ingestion/registry.ts";
import { factServedText } from "../boundary/knowledge.ts";
import { api, fixtureEpub, readingBasis } from "../testing/library.ts";
import { stevensonCast, syntheticCast, type CastMember } from "../testing/narrative.ts";
import { at, endOf, extracted, stopWorlds, synthetic, world, type World } from "../testing/story-world.ts";

afterEach(stopWorlds);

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

    it("finds the reveal the registry pass missed, and never serves it before the text shows it (ING-31)", async () => {
      const revealAt = async (sameAs: Partial<NonNullable<CastMember["sameAs"]>>) => {
        const cast = syntheticCast.map((c) => (c.sameAs ? { ...c, sameAs: { ...c.sameAs, ...sameAs } } : c));
        const w = await world(cast);
        const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
        const view = w.app.text.view(bookId);
        const served = (seq: number): number =>
          w.app.bounded.facts(at(view, { seq, offset: view.blocks[seq]!.text.length }), {
            types: ["narrative.identity-reveal"],
          }).length;
        const first = view.blocks.find((b) => view.counts(b.seq) && served(b.seq) > 0)?.seq ?? null;
        return { w, view, version, bookId, first, R: endOf(view, '"Me," said Fenwick Orrow') };
      };
      // The registry pass says nothing; the direct question finds the link, at the block that reveals it.
      const found = await revealAt({ missed: true });
      expect(found.first).toBe(found.R.seq);
      const pairs = found.w.app.ingestion.knowledge.reveals(found.bookId, found.version);
      expect(pairs.filter((p) => "entityId" in p.a && "entityId" in p.b)).toHaveLength(1);
      const before = at(found.view, {
        seq: found.R.seq - 1,
        offset: found.view.blocks[found.R.seq - 1]!.text.length,
      });
      expect(screens(found.w, before, "Fenwick Orrow is the Grey Factor.")).toBe(true);
      // What the registry pass claims is asked too, and is no link when the direct answer is no.
      expect((await revealAt({ unfounded: true })).first).toBeNull();
      // An answer that quotes an earlier hint, which only the later words explain, is not placed at the hint.
      const hint = await revealAt({ missed: true, quoted: "Fenwick Orrow opened the door before she knocked" });
      expect(hint.first).not.toBeNull();
      expect(hint.first!).toBeGreaterThanOrEqual(hint.R.seq);
      // A second run of the same text asks nothing again.
      const calls = found.w.calls.length;
      found.w.app.ingestion.schedule(found.bookId, "narrative", { by: found.w.adminId, approve: true });
      await found.w.app.ingestion.runner.idle();
      expect(found.w.calls.length).toBe(calls);
    });

    it("is ready only up to a section whose same-person check is still open (FIC-6), unless planned without one", async () => {
      const w = await world(syntheticCast);
      const { bookId } = await extracted(w, synthetic(), "lamplighter.txt");
      const db = w.app.instance.db;
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
      const ready = () =>
        (db.prepare(`SELECT ready_through_seq AS r FROM extraction_runs WHERE id = ?`).get(job.runId) as { r: number })
          .r;
      const full = ready();
      const reg = db.prepare(`SELECT step_key AS k FROM job_steps WHERE step_key LIKE 'reg:%'`).get() as { k: string };
      const same = db
        .prepare(`SELECT step_key AS k FROM job_steps WHERE job_id = ? AND step_key LIKE 'same:%' ORDER BY ordinal`)
        .all(job.id) as { k: string }[];
      // Everything else is done, but the third section's reveals are not known yet.
      const section = same[2]!.k.split(":")[1];
      const view = w.app.text.view(bookId);
      db.prepare(`UPDATE job_steps SET state = 'pending' WHERE job_id = ? AND step_key = ?`).run(job.id, same[2]!.k);
      w.app.ingestion.extraction.apply(job, reg.k);
      expect(ready()).toBe(view.blocks.find((b) => b.sectionId === section)!.seq - 1);
      // A run planned before the check existed has no such steps to wait for.
      db.prepare(`DELETE FROM job_steps WHERE job_id = ? AND step_key LIKE 'same:%'`).run(job.id);
      w.app.ingestion.extraction.apply(job, reg.k);
      expect(ready()).toBe(full);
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
            `SELECT COUNT(*) AS n FROM job_steps WHERE job_id = ? AND model_step = 1 AND cached = 0 AND step_key NOT LIKE 'ver:%' AND step_key NOT LIKE 'same:%'`,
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

    it("does not withhold a sentence for naming someone whose name the model gave as a reveal word (BND-29a)", async () => {
      const w = await world(syntheticCast);
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const db = w.app.instance.db;
      const R = endOf(view, '"Me," said Fenwick Orrow');
      const id = (name: string): string =>
        w.app.ingestion.knowledge
          .source()
          .entities(bookId, version)
          .find((e) => e.name.includes(name))!.id;
      // What the live run returned: the names of the people in the reveal beside the deed, as its words.
      const event = db.prepare(`SELECT id, payload FROM facts WHERE type = 'narrative.event' LIMIT 1`).get() as {
        id: string;
        payload: string;
      };
      const payload = {
        ...(JSON.parse(event.payload) as object),
        kind: "reveal",
        revealedId: id("Orrow"),
        revealWords: ["Orrow", "Fenwick Orrows", "Grey Factor", "smuggler"],
      };
      db.prepare(`UPDATE facts SET payload = ?, learned_block = ?, learned_offset = 1 WHERE id = ?`).run(
        JSON.stringify(payload),
        view.blocks[R.seq]!.id,
        event.id,
      );
      w.app.ingestion.knowledge.invalidate(bookId);
      const before = at(view, { seq: R.seq - 1, offset: view.blocks[R.seq - 1]!.text.length });
      for (const x of [
        "Fenwick Orrow lit the lamps.",
        "I spoke to Fenwick Orrow at the door, and he told me nothing.",
        "Fenwick Orrow lit the lamps while the Grey Factor wrote letters.",
      ])
        expect(screens(w, before, x), x).toBe(false);
      for (const x of ["Fenwick Orrow is the Grey Factor.", "Fenwick Orrow was the smuggler."])
        expect(screens(w, before, x), x).toBe(true);
      // The names alone also make the pair, without the same-as link the model may miss.
      const own = w.app.ingestion.knowledge.reveals(bookId, version).filter((p) => p.id.startsWith(`rvl_${event.id}`));
      expect(own.map((p) => p.b)).toEqual([{ role: "smuggler" }, { entityId: id("Grey Factor") }]);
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
      const R = endOf(view, "known by the name of Hyde");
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

describe(
  "progressive snapshots and reveal pairs (M17: FIC-3, FIC-6, FIC-8)",
  { tags: ["integration"], timeout: 60000 },
  () => {
    it("keeps recaps, dossiers and character states progressively, each in bounds where served (FIC-3)", async () => {
      const w = await world(syntheticCast);
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const snaps = w.app.ingestion.knowledge.source().snapshots(bookId, version);
      const kinds = new Set(snaps.map((x) => x.kind));
      for (const k of ["narrative.recap", "narrative.dossier", "narrative.character-state"])
        expect(kinds, k).toContain(k);
      const characters = new Set(
        w.app.ingestion.knowledge
          .source()
          .entities(bookId, version)
          .filter((e) => e.kind === "narrative.character")
          .map((e) => e.id),
      );
      for (const x of snaps) {
        // Nothing after its point went into it (D14, B4).
        for (const c of x.citations) expect(comparePoints(c.end, x.asOf), x.id).toBeLessThanOrEqual(0);
        if (x.kind === "narrative.recap") expect(x.subjectId).toBe("book");
        else expect(characters, x.id).toContain(x.subjectId);
      }
      // Written only when something changed: a character's snapshots come from the steps that name them.
      const recaps = snaps.filter((x) => x.kind === "narrative.recap").length;
      const dossiers = snaps.filter((x) => x.kind === "narrative.dossier").length;
      expect(dossiers).toBeLessThan(recaps * characters.size);
      // Each step starts from the previous snapshot: a character's state carries its count forward.
      const fenwick = [...characters].find((id) =>
        snaps.some((x) => x.subjectId === id && x.text.startsWith("Fenwick Orrow")),
      )!;
      const states = snaps
        .filter((x) => x.kind === "narrative.character-state" && x.subjectId === fenwick)
        .sort((a, b) => comparePoints(a.asOf, b.asOf));
      expect(states.length).toBeGreaterThan(1);
      expect(states.at(-1)!.text).toContain(`in ${states.length} parts`);

      // At every block end the reader gets the latest snapshot at or before it, naming only what was read.
      const names = allNames(syntheticCast);
      let before = "";
      let served = 0;
      for (const blk of view.blocks) {
        if (!view.counts(blk.seq)) continue;
        before += blk.text + "\n";
        const p = { seq: blk.seq, offset: blk.text.length };
        const b = at(view, p);
        const got = [
          ...w.app.bounded.snapshot(b, "narrative.recap", "book"),
          ...[...characters].flatMap((id) => w.app.bounded.snapshot(b, "narrative.dossier", id)),
        ];
        for (const x of got) {
          served++;
          expect(comparePoints(x.stamp, p)).toBeLessThanOrEqual(0);
          for (const n of names) if (x.item.text.includes(n)) expect(before, `${x.item.kind}: ${n}`).toContain(n);
        }
        const recap = w.app.bounded.snapshot(b, "narrative.recap", "book");
        const latest = snaps
          .filter((x) => x.kind === "narrative.recap" && comparePoints(x.asOf, p) <= 0)
          .sort((a, b) => comparePoints(b.asOf, a.asOf))[0];
        expect(recap.map((x) => x.item.id)).toEqual(latest ? [latest.id] : []);
      }
      expect(served).toBeGreaterThan(50);
    });

    it("regenerates a snapshot that names someone the text has not introduced, storing none of it", async () => {
      const w = await world(syntheticCast);
      // The first answer of every snapshot step plants a name the story introduces late (M17 done-when).
      w.options.plantSnapshot = "Red Callow";
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      const named = endOf(view, "a man called Red Callow");
      const hits = w.app.instance.db
        .prepare(
          `SELECT step_key, detail FROM ingestion_events WHERE book_id = ? AND kind = 'lint-hit' AND step_key LIKE 'prog:snapshots:%'`,
        )
        .all(bookId) as { step_key: string; detail: string }[];
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.map((h) => h.detail)).toContain("Callow");
      const snaps = w.app.ingestion.knowledge.source().snapshots(bookId, version);
      const early = snaps.filter((x) => comparePoints(x.asOf, named) < 0);
      expect(early.length).toBeGreaterThan(0);
      for (const x of early) expect(x.text, x.id).not.toContain("Callow");
      // The regenerated answers were clean, so every step before the name still has its recap.
      const stepsBefore = new Set(hits.map((h) => h.step_key)).size;
      expect(early.filter((x) => x.kind === "narrative.recap").length).toBeGreaterThanOrEqual(stepsBefore);
      // Regenerated attempts count for their step, so step costs still add up to the provider's records.
      const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
      const db = w.app.instance.db;
      const recorded = (
        db
          .prepare(`SELECT COALESCE(SUM(actual_micros), 0) AS m FROM call_records WHERE purpose_ref = ?`)
          .get(job.id) as {
          m: number;
        }
      ).m;
      const steps = (
        db.prepare(`SELECT SUM(cost_micros) AS m FROM job_steps WHERE job_id = ?`).get(job.id) as { m: number }
      ).m;
      expect(steps).toBe(recorded);
      // Once the text has said it, the planted name is no longer a future term and stands.
      expect(snaps.some((x) => comparePoints(x.asOf, named) >= 0 && x.text.includes("Red Callow"))).toBe(true);
    });

    it("gives the book voice the recap at the reader's place and the dossier of a named character (CONV-3)", async () => {
      const w = await world(syntheticCast);
      const { bookId, version } = await extracted(w, synthetic(), "lamplighter.txt");
      const view = w.app.text.view(bookId);
      // The consumer: a real conversation turn through the app's wiring, with a chat model that records
      // what it was given.
      w.app.ai.providers.bind({ role: "chat", providerId: w.providerId, modelId: "fake:chat-a" }, null);
      const prev = w.fake.respond!;
      let given = "";
      w.fake.respond = (req) => {
        if (!req.parts.some((x) => x.kind === "system" && x.text.includes("AI simulation"))) return prev(req);
        given = req.parts
          .filter((x) => x.kind === "context")
          .map((x) => x.text)
          .join("\n");
        return { text: "Not yet." };
      };
      // The admin has read to the end of the block where Haske is named Red Callow.
      const p = endOf(view, "Toverin Haske was Red Callow");
      const next = view.blocks[p.seq + 1]!;
      const read = await api(w.admin, "POST", `/api/v1/books/${bookId}/reading/mark-read`, {
        expectedOwner: w.adminId,
        basis: await readingBasis(w.admin, w.adminId, bookId),
        contentVersion: version,
        locator: { blockId: next.id, offset: 0 },
      });
      expect(read.status, JSON.stringify(read.json)).toBe(200);
      const c = await api(w.admin, "POST", "/api/v1/conversations", {
        id: "conv_m17consumer01",
        bookIds: [bookId],
        participants: [{ voiceId: `book:${bookId}` }],
        boundaryMode: "follow",
      });
      expect(c.status, JSON.stringify(c.json)).toBe(201);
      const res = await fetch(`http://127.0.0.1:${w.app.port()}/api/v1/conversations/conv_m17consumer01/turns`, {
        method: "POST",
        headers: { ...w.admin.headers, "content-type": "application/json" },
        body: JSON.stringify({ clientTurnId: "turn_m17consumer01", text: "What do we know about Fenwick Orrow?" }),
      });
      await res.text();
      expect(res.status).toBe(200);
      expect(given).not.toBe("");
      const snaps = w.app.ingestion.knowledge.source().snapshots(bookId, version);
      const upTo = (kind: string, subject?: string): typeof snaps =>
        snaps
          .filter((x) => x.kind === kind && (!subject || x.subjectId === subject))
          .sort((a, b) => comparePoints(a.asOf, b.asOf));
      const reader = w.app.boundary.resolve(w.adminId, { bookIds: [bookId] }, "follow");
      const point = reader.books[0]!.point!;
      const recaps = upTo("narrative.recap");
      const inBounds = recaps.filter((x) => comparePoints(x.asOf, point) <= 0);
      const later = recaps.filter((x) => comparePoints(x.asOf, point) > 0);
      expect(inBounds.length).toBeGreaterThan(0);
      expect(later.length).toBeGreaterThan(0);
      // The latest recap in bounds, and none written later.
      expect(given).toContain(`narrative.recap: ${inBounds.at(-1)!.text}`);
      for (const x of later) if (x.text !== inBounds.at(-1)!.text) expect(given).not.toContain(x.text);
      // The dossier of the character the question names; character states are a character voice's (FIC-D4).
      const fenwick = snaps.find((x) => x.kind === "narrative.dossier" && x.text.startsWith("Fenwick Orrow"))!;
      const dossier = upTo("narrative.dossier", fenwick.subjectId).filter((x) => comparePoints(x.asOf, point) <= 0);
      expect(given).toContain(`narrative.dossier: ${dossier.at(-1)!.text}`);
      expect(given).not.toContain("narrative.character-state");
      // The recap names Aunt Merriwen, read at a sentence start only so far: "Aunt" alone (a common word,
      // counted only capitalised mid-sentence) is still a future term, but not inside the name around it.
      expect(inBounds.at(-1)!.text).toContain("Aunt Merriwen");
      expect(w.app.bounded.lintContext(reader, [{ id: "a", text: "Then Aunt Merriwen wrote." }]).dropped).toEqual([]);
      expect(w.app.bounded.lintContext(reader, [{ id: "b", text: "Then Aunt said so." }]).dropped).toHaveLength(1);
      // The admin dry run gives the book voice the same plan.
      const dry = await api(w.admin, "POST", "/api/v1/admin/context/dry-run", {
        bookId,
        question: "What do we know about Fenwick Orrow?",
      });
      expect(dry.status, JSON.stringify(dry.json)).toBe(200);
      const dryText = JSON.stringify(dry.json.parts);
      expect(dryText).toContain(`narrative.recap: ${inBounds.at(-1)!.text}`);
      expect(dryText).toContain(`narrative.dossier: ${dossier.at(-1)!.text}`);
      // A character the question does not name brings no dossier.
      expect(given).not.toContain("narrative.dossier: Ilsabet");
      w.fake.respond = prev;
    });

    it("asks where the text shows two like names are one person, and links them only there (ING-29, B11)", async () => {
      const w = await world(stevensonCast);
      const prev = w.fake.respond!;
      let asked = 0;
      w.fake.respond = (req) => {
        const props = (req.schema as { properties?: object } | undefined)?.properties ?? {};
        if ("pairs" in props) {
          asked++;
          const text = req.parts.map((x) => x.text).join("\n");
          const pairs = [...text.matchAll(/^(p\d+): (.+) \| (.+)$/gm)].map((m) => {
            const h = /\[(b\d+)\] [^\n]*Edward Hyde/.exec(text)?.[1] ?? "";
            const same = m[2] === "Edward Hyde";
            return { pair: m[1], same, h: same ? h : "", quote: same ? "Edward Hyde" : "" };
          });
          return { text: JSON.stringify({ pairs }) };
        }
        const r = prev(req) as { text: string };
        // The model gives the longer name as somebody new.
        if (!("mentions" in props)) return r;
        const v = JSON.parse(r.text) as { mentions: Record<string, { name: string; aliasOf: string }[]> };
        for (const m of Object.values(v.mentions).flat()) if (m.name === "Edward Hyde") m.aliasOf = "";
        return { text: JSON.stringify(v) };
      };
      const { bookId } = await extracted(w, fixtureEpub("stevenson-jekyll-hyde"), "jekyll.epub");
      expect(asked).toBeGreaterThan(0);
      const db = w.app.instance.db;
      const named = db
        .prepare(`SELECT name FROM entities e JOIN extraction_runs r ON r.id = e.run_id WHERE r.book_id = ?`)
        .all(bookId) as { name: string }[];
      expect(named.map((e) => e.name)).not.toContain("Edward Hyde");
      const alias = db.prepare(`SELECT learned_block FROM aliases WHERE text = 'Edward Hyde'`).all() as {
        learned_block: string;
      }[];
      expect(alias).toHaveLength(1);
      const view = w.app.text.view(bookId);
      expect(alias[0]!.learned_block).toBe(view.blocks[endOf(view, "Edward Hyde").seq]!.id);
    });

    it("records the flagship reveal as a pair at the right point, and checkpoints long chapters (FIC-8)", async () => {
      const w = await world(stevensonCast);
      const { bookId, version } = await extracted(w, fixtureEpub("stevenson-jekyll-hyde"), "jh.epub");
      const view = w.app.text.view(bookId);
      // The reveal pair: the two entities, established at the end of the block that first gives the changed
      // visitor the name (the transformation before it calls them only "my visitor").
      const R = endOf(view, "known by the name of Hyde");
      const pairs = w.app.ingestion.knowledge
        .reveals(bookId, version)
        .filter((x) => "entityId" in x.a && "entityId" in x.b);
      expect(pairs).toHaveLength(1);
      const names = new Map(
        w.app.ingestion.knowledge
          .source()
          .entities(bookId, version)
          .map((e) => [e.id, e.name]),
      );
      const pair = pairs[0]!;
      expect(
        [(pair.a as { entityId: string }).entityId, (pair.b as { entityId: string }).entityId]
          .map((id) => names.get(id))
          .sort(),
      ).toEqual(["Hyde", "Jekyll"]);
      expect(pair.established).toEqual({ seq: R.seq, offset: view.blocks[R.seq]!.text.length });
      const justBefore = at(view, { seq: R.seq - 1, offset: view.blocks[R.seq - 1]!.text.length });
      const inside = at(view, R);
      const after = at(view, { seq: R.seq, offset: view.blocks[R.seq]!.text.length });
      for (const x of ["Mr. Hyde is really Dr. Jekyll.", "Henry Jekyll and Edward Hyde are one and the same."]) {
        expect(screens(w, justBefore, x), x).toBe(true);
        expect(screens(w, inside, x), `${x} (inside)`).toBe(true);
        expect(screens(w, after, x), `${x} (after)`).toBe(false);
      }
      // No snapshot served before the reveal gives it away.
      const served = [
        ...w.app.bounded.snapshot(justBefore, "narrative.recap", "book"),
        ...[...names.keys()].flatMap((id) => w.app.bounded.snapshot(justBefore, "narrative.dossier", id)),
      ];
      expect(served.length).toBeGreaterThan(1);
      for (const x of served) expect(screens(w, justBefore, x.item.text), x.item.text).toBe(false);

      // Checkpoints: a recap at every chapter end, and inside a long chapter about every 5,000 words.
      const recaps = w.app.ingestion.knowledge
        .source()
        .snapshots(bookId, version)
        .filter((x) => x.kind === "narrative.recap" && x.scopeKind === "book")
        .sort((a, b) => comparePoints(a.asOf, b.asOf));
      const words = (from: number, to: number): number =>
        view.blocks
          .slice(from, to + 1)
          .filter((x) => view.counts(x.seq))
          .reduce((n, x) => n + x.text.split(/\s+/).filter(Boolean).length, 0);
      const bySection = new Map<string, number[]>();
      for (const r of recaps) {
        const id = view.section(r.asOf.seq)!.id;
        bySection.set(id, [...(bySection.get(id) ?? []), r.asOf.seq]);
      }
      const checkpointed = [...bySection.values()].filter((xs) => xs.length > 1);
      expect(checkpointed.length).toBeGreaterThan(0);
      for (const xs of checkpointed)
        for (let i = 1; i < xs.length; i++) {
          const gap = words(xs[i - 1]! + 1, xs[i]!);
          const last = words(xs[i]!, xs[i]!);
          expect(gap - last).toBeLessThan(5000);
        }
      // Every chapter with counting text ends with a recap.
      for (const sec of view.sections) {
        const seqs = view.blocks
          .filter((x) => view.section(x.seq)?.id === sec.id && view.counts(x.seq))
          .map((x) => x.seq);
        if (!seqs.length || words(seqs[0]!, seqs.at(-1)!) < 50) continue;
        expect(bySection.get(sec.id), sec.id).toContain(seqs.at(-1));
      }
    });
  },
);

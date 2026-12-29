// SPDX-License-Identifier: AGPL-3.0-only
// The ingestion framework on a real instance (M15 done-when, ingestion acceptance 1 to 12): a facet run
// end to end with a fake model, knowledge served only through the bounded layer and only within the
// reader's boundary, a killed runner resuming without repeating steps, a structure-only change carrying
// every piece of knowledge forward with no model call, the hindsight lint, budget refusal, cancel, and
// the deterministic-only run with no extract binding. No live model calls.
import { afterEach, describe, expect, it } from "vitest";
import { comparePoints, type Locator } from "@lore/api";
import type { App } from "../app.ts";
import { chatModel, FakeAdapter } from "../testing/ai.ts";
import { cookieFor, seedUser, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { demoChapters, demoEpub, demoNarrative, demoResponder, type DemoOptions } from "../testing/ingestion.ts";
import { api, importBook, type Client, readingBasis } from "../testing/library.ts";

const env = {
  LORE_RATE_LIMIT__PER_ADDRESS_PER_MINUTE: "1000000",
  LORE_RATE_LIMIT__PER_USER_PER_MINUTE: "1000000",
  LORE_INGESTION__AUTO_TIER: "searchable",
  LORE_SYNC__FRONTIER_TOLERANCE_CHARS: "0",
};

interface World {
  t: TestEnv;
  app: App;
  fake: FakeAdapter;
  calls: string[];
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

async function boot(t: TestEnv, o: DemoOptions = {}, setup = true): Promise<World> {
  const fake = new FakeAdapter();
  const r = demoResponder(o);
  fake.respond = r.respond;
  const app = await startTestApp(t, {
    facets: [demoNarrative],
    ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} },
  });
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  if (setup) {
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
  }
  return { t, app, fake, calls: r.calls, adminId, admin: { app, headers: cookieFor(app, adminId) } };
}

async function world(o: DemoOptions = {}): Promise<World> {
  const w = await boot(testEnv(env), o);
  worlds.push(w);
  return w;
}

async function importDemo(w: World, chapters = demoChapters): Promise<{ bookId: string; version: string }> {
  const rec = await importBook(w.admin, demoEpub(chapters), "voyage.epub");
  await w.app.ingestion.runner.idle();
  return { bookId: rec.result!.bookId, version: rec.result!.contentVersion };
}

async function extract(w: World, bookId: string): Promise<void> {
  const job = w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId, approve: true });
  expect(job).not.toBeNull();
  await w.app.ingestion.runner.idle();
}

/** What the call records say a job spent: the job's actual cost must equal it (ING-15, M28a review). */
function recordedMicros(w: World, jobId: string): number {
  return (
    w.app.instance.db
      .prepare(`SELECT COALESCE(SUM(actual_micros), 0) AS m FROM call_records WHERE purpose_ref = ?`)
      .get(jobId) as { m: number }
  ).m;
}

function knowledgeRows(w: World, runId?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of ["entities", "aliases", "facts", "snapshots"])
    out[t] = (
      w.app.instance.db
        .prepare(`SELECT COUNT(*) AS n FROM ${t}${runId ? " WHERE run_id = ?" : ""}`)
        .get(...(runId ? [runId] : [])) as { n: number }
    ).n;
  return out;
}

/** Reports reading from the start through the end of block `i` of the counting paragraphs. */
async function readThrough(w: World, userId: string, bookId: string, version: string, i: number): Promise<void> {
  const v = w.app.text.view(bookId);
  const body = v.blocks.filter((b) => v.counts(b.seq) && b.type === "paragraph");
  const c = { app: w.app, headers: cookieFor(w.app, userId) };
  const from: Locator = { blockId: body[0]!.id, offset: 0 };
  const to: Locator = { blockId: body[i]!.id, offset: body[i]!.text.length };
  const s = (await api(c, "GET", `/api/v1/books/${bookId}/reading?expectedOwner=${userId}`)).json;
  const r = await api(c, "POST", `/api/v1/books/${bookId}/reading/reports`, {
    expectedOwner: userId,
    basis: await readingBasis(c, userId, bookId),
    contentVersion: version,
    reports: [
      { reportId: `rep-${bookId.slice(0, 6)}-${i}-${userId.slice(0, 6)}`, kind: "span", from, to, via: "reading" },
    ],
    position: { baseRevision: s.revision, locator: to },
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

const names = (w: World, userId: string, bookId: string): string[] =>
  w.app.bounded
    .entities(w.app.boundary.resolve(userId, { bookIds: [bookId] }, "follow"))
    .map((e) => e.item.name)
    .sort();

describe("a facet run end to end (ingestion acceptance 1, 2, 5)", { tags: ["integration"] }, () => {
  it("extracts with the fake model and serves knowledge only within the boundary", async () => {
    const w = await world();
    const { bookId, version } = await importDemo(w);
    expect(w.app.ingestion.capability(bookId)).toMatchObject({
      tier: "searchable",
      facets: { narrative: { state: "pending", reason: "auto-tier" } },
    });
    expect(w.calls).toHaveLength(0);
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    expect(w.app.ingestion.capability(bookId).tier).toBe("full");
    expect(job.actual.calls).toBeGreaterThan(0);
    // The estimate covers what was spent (ING-12).
    expect(job.actual.micros / 1e6).toBeLessThanOrEqual(job.estimate!.money.high);
    expect(job.actual.calls).toBeLessThanOrEqual(job.estimate!.calls.high);
    // Steps run in parallel; each counts only its own calls, so the total is what was really spent.
    expect(job.actual.micros).toBeGreaterThan(0);
    expect(job.actual.micros).toBe(recordedMicros(w, job.id));
    // Every step's output passed validation, and facts were verified.
    const report = w.app.ingestion.report(job.id);
    expect(report.rejectionRate).toBe(0);
    expect(report.verificationRate).toBe(1);

    const alice = await seedUser(w.app.instance.db, w.t, "alice");
    // Nothing read: nothing known.
    expect(names(w, alice, bookId)).toEqual([]);
    // Through the first chapter: the captain and the navigator, never the stranger.
    await readThrough(w, alice, bookId, version, 4);
    expect(names(w, alice, bookId)).toEqual(["Mira Sallow", "Orrin Vell"]);
    const b1 = w.app.boundary.resolve(alice, { bookIds: [bookId] }, "follow");
    const facts = w.app.bounded.facts(b1, { types: ["narrative.event"] });
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.every((f) => !JSON.stringify(f).includes("Dace"))).toBe(true);
    // The admin, reading nothing, sees nothing either: the boundary is per reader.
    expect(names(w, w.adminId, bookId)).toEqual([]);
    // Into the second chapter: the stranger arrives.
    await readThrough(w, alice, bookId, version, 5);
    expect(names(w, alice, bookId)).toEqual(["Dace Hollin", "Mira Sallow", "Orrin Vell"]);
    // The running summary is the latest one at or before the reader's point (D14).
    const snap = w.app.bounded.snapshot(
      w.app.boundary.resolve(alice, { bookIds: [bookId] }, "follow"),
      "narrative.summary",
      "book",
    );
    expect(snap.length).toBe(1);
    expect(snap[0]!.item.text).not.toContain("Dace");
  });

  it("re-materialising from cached results gives identical rows and needs no model call (ING-41)", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const dump = (): string =>
      JSON.stringify(
        ["entities", "aliases", "facts", "snapshots"].map((t) =>
          w.app.instance.db
            .prepare(`SELECT * FROM ${t}`)
            .all()
            .map((r) => JSON.stringify(r))
            .sort(),
        ),
      );
    const before = dump();
    const calls = w.calls.length;
    w.app.ingestion.rematerialise(bookId, "narrative");
    expect(dump()).toBe(before);
    expect(w.calls.length).toBe(calls);
  });
});

describe("resume (M15 done-when 2, RL4)", { tags: ["integration"] }, () => {
  it("a killed job resumes on restart without repeating finished steps", async () => {
    const t = testEnv(env);
    let w = await boot(t);
    const { bookId } = await importDemo(w);
    // Crash after a few model calls: the runner stops without releasing its lease.
    let n = 0;
    const respond = w.fake.respond!;
    w.fake.respond = (req) => {
      if (++n === 4) void w.app.ingestion.runner.close({ release: false });
      return respond(req);
    };
    w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId, approve: true });
    await w.app.ingestion.runner.idle();
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    expect(job.state).toBe("running");
    const doneBefore = (
      w.app.instance.db.prepare(`SELECT step_key FROM job_steps WHERE job_id = ? AND state = 'done'`).all(job.id) as {
        step_key: string;
      }[]
    ).map((r) => r.step_key);
    expect(doneBefore.length).toBeGreaterThan(0);
    // Verification steps can make one call per horizon (ING-25), so steps are counted apart from them.
    const modelDone = (
      w.app.instance.db
        .prepare(
          `SELECT COUNT(*) AS n FROM job_steps WHERE job_id = ? AND state = 'done' AND model_step = 1 AND step_key NOT LIKE 'ver:%'`,
        )
        .get(job.id) as { n: number }
    ).n;
    await w.app.stop("crash");

    // A new process: the dead runner's lease is reclaimed at once, and only unfinished steps run.
    w = await boot(t, {}, false);
    worlds.push(w);
    await w.app.ingestion.runner.idle();
    const after = w.app.ingestion.jobs.get(job.id)!;
    expect(after.state, JSON.stringify(after.error)).toBe("succeeded");
    expect(after.attempts).toBe(1);
    // Exactly the unfinished model steps were sent to the model, each once.
    const total = (
      w.app.instance.db
        .prepare(
          `SELECT COUNT(*) AS n FROM job_steps WHERE job_id = ? AND model_step = 1 AND step_key NOT LIKE 'ver:%'`,
        )
        .get(job.id) as { n: number }
    ).n;
    expect(w.calls.filter((k) => k !== "verify").length).toBe(total - modelDone);
    for (const key of doneBefore) {
      const s = w.app.instance.db
        .prepare(`SELECT attempts FROM job_steps WHERE job_id = ? AND step_key = ?`)
        .get(job.id, key) as { attempts: number };
      expect(s.attempts, key).toBeLessThanOrEqual(1);
    }
    expect(w.app.ingestion.capability(bookId).facets["narrative"]!.state).toBe("ready");
  });
});

describe("structure-only change (M15 done-when 3, ING-44)", { tags: ["integration"] }, () => {
  it("carries all knowledge forward to the new version with no model call", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const oldRun = w.app.ingestion.knowledge.activeRun(bookId, "narrative")!.id;
    const before = knowledgeRows(w, oldRun);
    const calls = w.calls.length;
    const alice = await seedUser(w.app.instance.db, w.t, "alice");
    const all = (version: string): { entities: string[]; facts: number; snapshots: number } => {
      const b = w.app.bounded;
      void version;
      const boundary = w.app.boundary.resolve(alice, { bookIds: [bookId] }, "whole");
      return {
        entities: b
          .entities(boundary)
          .map((e) => e.item.name)
          .sort(),
        facts: b.facts(boundary).length,
        snapshots: b.snapshot(boundary, "narrative.summary", "book").length,
      };
    };
    const old = all("");
    expect(old.entities).toHaveLength(3);
    // A structural revision (LIB-41): the second chapter becomes a part. Every block's text and counting
    // status stay the same, so the content version changes and nothing needs a model.
    const from = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!.contentVersion;
    const re = await api(w.admin, "POST", `/api/v1/books/${bookId}/reconvert`, {});
    expect(re.status).toBe(202);
    await w.app.imports.idle();
    const rec = (await api(w.admin, "GET", `/api/v1/imports/${re.json.id}`)).json;
    const key = rec.report.sections.find((x: { title: string | null }) => x.title === "The Stranger").key;
    const edit = await api(w.admin, "POST", `/api/v1/imports/${re.json.id}/preflight`, {
      revision: rec.report.revision,
      edits: { sections: { [key]: { role: "part" } } },
    });
    expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    const done = await api(w.admin, "POST", `/api/v1/imports/${re.json.id}/confirm`, {
      revision: edit.json.report.revision,
    });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect(done.json.result.contentVersion).not.toBe(from);
    await w.app.ingestion.runner.idle();
    // Nothing was sent to a model, and the reader sees the same knowledge.
    expect(w.calls.length).toBe(calls);
    // A new run for the new version, built from cached steps: the same knowledge.
    const newRun = w.app.ingestion.knowledge.activeRun(bookId, "narrative")!.id;
    expect(newRun).not.toBe(oldRun);
    expect(knowledgeRows(w, newRun)).toEqual(before);
    const now = all("");
    expect(now.entities).toEqual(old.entities);
    expect(now.facts).toBe(old.facts);
    expect(now.snapshots).toBe(old.snapshots);
    // The facet is ready on the new version, with nothing to re-run.
    expect(w.app.ingestion.capability(bookId)).toMatchObject({
      tier: "full",
      facets: { narrative: { state: "ready" } },
    });
  });
});

describe("an edited block (ING-44, QA-20)", { tags: ["integration"] }, () => {
  it("drops knowledge stamped or cited in the changed block and never moves a stamp earlier", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const alice = await seedUser(w.app.instance.db, w.t, "alice");
    const served = () =>
      new Map(
        w.app.bounded
          .facts(w.app.boundary.resolve(alice, { bookIds: [bookId] }, "whole"))
          .map((f) => [f.item.id, { citations: f.citations, learnedAt: f.stamp }]),
      );
    const before = served();
    const old = w.app.text.view(bookId);
    const target = old.blocks.find((b) => b.text.startsWith("On the quay he met Mira Sallow"))!;
    // A typo fix in one paragraph of the first chapter: that block changes, every other stays.
    const edited = [
      {
        ...demoChapters[0]!,
        paras: demoChapters[0]!.paras.map((p) => (p.startsWith("On the quay") ? p.replace("carried", "held") : p)),
      },
      ...demoChapters.slice(1),
    ];
    const rec = await importBook(w.admin, demoEpub(edited), "voyage.epub", { targetBookId: bookId });
    await w.app.ingestion.runner.idle();
    const view = w.app.text.view(bookId);
    expect(rec.result!.contentVersion).not.toBe(old.contentVersion);
    expect(view.blocks.some((b) => b.id === target.id)).toBe(false);
    const after = served();
    expect(after.size).toBeGreaterThan(0);
    expect(after.size).toBeLessThan(before.size);
    for (const [id, f] of after) {
      // Nothing served cites the changed block, and nothing moved earlier.
      expect(f.citations.every((c) => c.start.seq !== target.seq && c.end.seq !== target.seq)).toBe(true);
      const was = before.get(id);
      expect(was, id).toBeDefined();
      expect(comparePoints(f.learnedAt, was!.learnedAt)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("validation and the hindsight lint (ING-20, ING-34)", { tags: ["integration"] }, () => {
  it("regenerates once when an answer names a later character, then keeps the clean answer", async () => {
    const w = await world({ plant: "Dace Hollin", plantOnce: true });
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    expect(job.state).toBe("succeeded");
    const report = w.app.ingestion.report(job.id);
    expect(report.lintHits).toBeGreaterThan(0);
    const facts = w.app.instance.db.prepare(`SELECT payload FROM facts`).all() as { payload: string }[];
    expect(facts.length).toBeGreaterThan(0);
    // No fact learned before he is introduced names him.
    const v = w.app.text.view(bookId);
    const intro = v.blocks.find((b) => b.text.includes("Dace Hollin"))!.seq;
    const stored = w.app.instance.db.prepare(`SELECT payload, learned_block FROM facts`).all() as {
      payload: string;
      learned_block: string;
    }[];
    for (const f of stored)
      if (v.blocks.find((b) => b.id === f.learned_block)!.seq < intro) expect(f.payload).not.toContain("Dace");
  });

  it("rejects an answer that still names a later character and fails the step past the reject share", async () => {
    const w = await world({ plant: "Dace Hollin" });
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    const rows = w.app.instance.db
      .prepare(`SELECT rule, COUNT(*) AS n FROM ingestion_events WHERE job_id = ? AND kind = 'rejected' GROUP BY rule`)
      .all(job.id) as { rule: string; n: number }[];
    expect(rows.find((r) => r.rule === "terms")?.n ?? 0).toBeGreaterThan(0);
    // Failed regenerations still count, and nothing counts twice.
    expect(w.app.ingestion.jobs.get(job.id)!.actual.micros).toBe(recordedMicros(w, job.id));
    // Facts that survived never name him before he is introduced.
    const v = w.app.text.view(bookId);
    const intro = v.blocks.find((b) => b.text.includes("Dace Hollin"))!.seq;
    const stored = w.app.instance.db.prepare(`SELECT payload, learned_block FROM facts`).all() as {
      payload: string;
      learned_block: string;
    }[];
    for (const f of stored) {
      const seq = v.blocks.find((b) => b.id === f.learned_block)!.seq;
      if (seq < intro) expect(f.payload).not.toContain("Dace");
    }
  });

  it("rejects only the malformed item of an answer, reads wrapped entity handles, and retries a cut-off answer", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    const respond = w.fake.respond!;
    let passes = 0;
    w.fake.respond = (req) => {
      const r = respond(req) as { text: string };
      if (w.calls.at(-1) !== "pass") return r;
      const facts = (JSON.parse(r.text) as { facts: Record<string, Record<string, unknown>[]> }).facts;
      const events = facts["narrative.event"];
      if (!events?.length) return r;
      // The first answer is cut off by the length limit; the next ones carry one malformed item.
      if (++passes === 1) return { text: r.text.slice(0, 40), finish: "length" };
      // Three ways real models have wrapped a handle: as a citation, under another key, and as the key.
      const wrap = (h: string, i: number) => [{ h }, { type: h }, { [h]: "" }][i % 3];
      const wrapped = events.map((e, n) => ({
        ...e,
        entities: (e["entities"] as string[]).map((h, i) => wrap(h, n + i)),
      }));
      const first = wrapped[0] as unknown as { payload: { summary: string }; citations?: unknown };
      // The citations put inside the payload instead of beside it.
      Object.assign(first.payload, { citations: first.citations });
      delete first.citations;
      // A key nobody asked for.
      Object.assign(first, { mood: "calm" });
      first.payload.summary = `c3: ${first.payload.summary}`;
      return { text: JSON.stringify({ facts: { "narrative.event": [...wrapped, { payload: { summary: 7 } }] } }) };
    };
    await extract(w, bookId);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    expect(job.state, JSON.stringify(job.error)).toBe("succeeded");
    const rejected = w.app.instance.db
      .prepare(`SELECT DISTINCT rule FROM ingestion_events WHERE job_id = ? AND kind = 'rejected'`)
      .all(job.id) as { rule: string }[];
    expect(rejected.map((r) => r.rule)).toEqual(["schema"]);
    const stored = w.app.instance.db
      .prepare(`SELECT entities, payload FROM facts WHERE type = 'narrative.event'`)
      .all() as { entities: string; payload: string }[];
    expect(stored.length).toBeGreaterThan(0);
    for (const f of stored) {
      expect(JSON.parse(f.entities)).not.toEqual([]);
      // The handle of another item is never part of the words served.
      expect(f.payload).not.toContain("c3:");
    }
    // No malformed item cost a repair, and the cut-off attempt's cost is counted.
    const repairs = w.app.instance.db
      .prepare(`SELECT COUNT(*) AS n FROM call_records WHERE purpose_ref = ? AND retry_of IS NOT NULL`)
      .get(job.id) as { n: number };
    expect(repairs.n).toBe(0);
    expect(job.actual.micros).toBe(recordedMicros(w, job.id));
  });

  it("drops facts a verification call does not support (ING-25)", async () => {
    const w = await world({ reject: true });
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    const types = w.app.instance.db.prepare(`SELECT type FROM facts`).all() as { type: string }[];
    // Only the detected quotations remain: they are found by rule, with no speaker, so nothing to verify.
    expect(types.map((t) => t.type)).toEqual(["narrative.quotation", "narrative.quotation"]);
    const job = w.app.ingestion.jobs.latest(bookId, "extract", "narrative")!;
    expect(w.app.ingestion.report(job.id).verificationRate).toBe(0);
  });
});

describe("approval, budget, cancel and no provider (ING-11 to ING-15)", { tags: ["integration"] }, () => {
  it("waits for approval, refuses a plan over the budget, and cancels", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    const planned = await api(w.admin, "POST", `/api/v1/admin/books/${bookId}/ingestion/narrative/plan`, {});
    expect(planned.status).toBe(200);
    expect(planned.json).toMatchObject({ state: "estimated", kind: "extract", facet: "narrative" });
    expect(planned.json.estimate.money.high).toBeGreaterThan(0);
    expect(w.app.ingestion.capability(bookId).facets["narrative"]).toMatchObject({
      state: "pending",
      reason: "awaiting-approval",
    });
    // A budget smaller than the high estimate refuses the approval.
    w.app.ai.budgets.setInstance({ limit: planned.json.estimate.money.high / 10, enabled: true });
    const refused = await api(w.admin, "POST", `/api/v1/admin/ingestion/jobs/${planned.json.id}/approve`, {});
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe("ingestion.budget-exceeded");
    const cancelled = await api(w.admin, "POST", `/api/v1/admin/ingestion/jobs/${planned.json.id}/cancel`);
    expect(cancelled.json.state).toBe("cancelled");
    expect(w.calls).toHaveLength(0);
    const listed = await api(w.admin, "GET", `/api/v1/admin/ingestion/jobs?bookId=${bookId}&kind=extract`);
    expect(listed.json.items.map((j: { state: string }) => j.state)).toEqual(["cancelled"]);
  });

  it("shows an admin another reader's private book without the fingerprint of its text (SRV-39, P2)", async () => {
    const w = await world();
    const annId = await seedUser(w.app.instance.db, w.t, "ann");
    const ann: Client = { app: w.app, headers: cookieFor(w.app, annId) };
    const rec = await importBook(ann, demoEpub(demoChapters), "voyage.epub", { visibility: "private" });
    await w.app.ingestion.runner.idle();
    const { bookId } = rec.result!;
    expect(w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId })).not.toBeNull();
    const list = async () =>
      (await api(w.admin, "GET", `/api/v1/admin/ingestion/jobs?bookId=${bookId}&kind=extract`)).json.items;
    expect((await list())[0]).toMatchObject({ bookId, contentVersion: null });
    // The admin's own books keep it: it says which text the job read.
    const own = await importDemo(w, demoChapters.slice(0, 2));
    w.app.ingestion.schedule(own.bookId, "narrative", { by: w.adminId });
    const mine = await api(w.admin, "GET", `/api/v1/admin/ingestion/jobs?bookId=${own.bookId}&kind=extract`);
    expect(mine.json.items[0].contentVersion).toBe(own.version);
  });

  it("approves only the reviewed plan, and the preview names where text goes (ING-12, D27)", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    const planned = await api(w.admin, "POST", `/api/v1/admin/books/${bookId}/ingestion/narrative/plan`, {});
    const jobId = planned.json.id as string;
    const first = await api(w.admin, "GET", `/api/v1/admin/ingestion/jobs/${jobId}/preview`);
    expect(first.status).toBe(200);
    // Extraction and the judge that verifies facts both receive text.
    expect(first.json.destinations).toEqual([
      expect.objectContaining({ role: "extract", fallback: false, provider: "fake", model: "chat-a", local: true }),
      expect.objectContaining({ role: "judge", fallback: false, provider: "fake", model: "chat-a", local: true }),
    ]);
    // The admin switches the same model to a hosted provider after the page was shown.
    const hosted = w.app.ai.providers.create({ name: "hosted", baseUrl: "https://ai.example.org/v1" });
    w.app.ai.providers.setSecret(hosted.id, "test-key");
    w.app.ai.providers.bind({ role: "extract", providerId: hosted.id, modelId: "fake:chat-a" }, null);
    const open = w.app.ingestion.jobs.get(jobId)!;
    expect(open.state).toBe("estimated");
    const stale = await api(w.admin, "POST", `/api/v1/admin/ingestion/jobs/${jobId}/approve`, {
      revision: first.json.revision,
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("ingestion.plan-changed");
    expect(w.app.ingestion.jobs.get(jobId)!.state).toBe("estimated");
    const second = await api(w.admin, "GET", `/api/v1/admin/ingestion/jobs/${jobId}/preview`);
    expect(second.json.revision).not.toBe(first.json.revision);
    expect(second.json.destinations[0]).toMatchObject({ role: "extract", provider: "hosted", local: false });
    // Approval pins the primary and its fallbacks as previewed.
    const ok = await api(w.admin, "POST", `/api/v1/admin/ingestion/jobs/${jobId}/approve`, {
      revision: second.json.revision,
    });
    expect(ok.status).toBe(200);
    expect(ok.json.pinnedBindings.extract).toEqual({ providerId: hosted.id, modelId: "fake:chat-a", fallbacks: [] });
  });

  it("sizes the run's largest call from the text up to its horizon, capped by the context window", async () => {
    // Long filler early in the book grows what a late step may carry (registry, snapshots, facts).
    const filler = Array.from(
      { length: 2_000 },
      (_, i) => `Day ${i + 1} passed with grey water, slack sails and the slow count of the ship's bell.`,
    );
    const padded = [{ ...demoChapters[0]!, paras: [...demoChapters[0]!.paras, ...filler] }, ...demoChapters.slice(1)];
    const maxCall = async (w: World, chapters: typeof demoChapters): Promise<number> => {
      const { bookId } = await importDemo(w, chapters);
      const r = await api(w.admin, "POST", `/api/v1/admin/books/${bookId}/ingestion/narrative/plan`, {});
      expect(r.status).toBe(200);
      return r.json.estimate.maxCallMoney as number;
    };
    const short = await maxCall(await world(), demoChapters);
    const long = await maxCall(await world(), padded);
    expect(long).toBeGreaterThan(short);
    const small = await world();
    small.app.ai.catalogue.put(chatModel("fake:chat-a", { contextWindow: 9_000 }));
    const capped = await maxCall(small, padded);
    expect(capped).toBeLessThan(long);
    expect(capped).toBeLessThanOrEqual(
      small.app.ai.layer.estimate([{ role: "extract", calls: 1, inputTokens: 9_000, outputTokens: 12_000 }]).high,
    );
  });

  it("runs only the deterministic steps with no extract binding, and the book stays searchable", async () => {
    const t = testEnv({ ...env, LORE_INGESTION__AUTO_TIER: "full" });
    const w = await boot(t, {}, false);
    worlds.push(w);
    const p = w.app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
    w.app.ai.catalogue.put(
      chatModel("fake:embed", {
        roles: ["embed"],
        prices: { input: 0, output: 0 },
        embedding: { dimensions: 8, normalisation: "l2", revision: "r1", maxInputTokens: 512 },
      }),
    );
    w.app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed" }, null);
    const { bookId } = await importDemo(w);
    expect(w.calls).toHaveLength(0);
    expect(w.app.ingestion.capability(bookId)).toMatchObject({
      tier: "searchable",
      facets: { narrative: { state: "pending", reason: "no-extraction-provider" } },
    });
  });

  it("removes jobs and knowledge when the book is deleted", async () => {
    const w = await world();
    const { bookId } = await importDemo(w);
    await extract(w, bookId);
    expect(knowledgeRows(w).facts).toBeGreaterThan(0);
    const del = await api(w.admin, "DELETE", `/api/v1/books/${bookId}`);
    expect(del.status).toBeLessThan(300);
    await w.app.ingestion.runner.idle();
    expect(knowledgeRows(w)).toEqual({ entities: 0, aliases: 0, facts: 0, snapshots: 0 });
    expect(w.app.ingestion.jobs.list({ bookId })).toEqual([]);
  });
});

describe("the job protocol (ingestion §6.1, RL4)", { tags: ["integration"] }, () => {
  it("leases a job once, rejects an expired holder after another takes over, and stops on cancel", async () => {
    const t = testEnv({ ...env, LORE_INGESTION__RUNNER: "false" });
    const w = await boot(t);
    worlds.push(w);
    const { bookId } = await importDemo(w);
    const jobs = w.app.ingestion.jobs;
    const job = w.app.ingestion.schedule(bookId, "narrative", { by: w.adminId, approve: true })!;
    expect(job.state).toBe("queued");
    const caps = { kinds: ["extract"] };
    const a = jobs.lease("worker:a", caps)!;
    expect(a.jobId).toBe(job.id);
    expect(jobs.lease("worker:b", caps)).toBeNull(); // one holder at a time
    expect(a.steps.length).toBeGreaterThan(0);
    // A's lease runs out; B takes over with a new generation and A can write nothing.
    t.clock.advance(61_000);
    const b = jobs.lease("worker:b", caps)!;
    expect(b.jobId).toBe(job.id);
    expect(b.generation).toBeGreaterThan(a.generation);
    expect(() => jobs.heartbeat(a.token)).toThrow(/no longer current|expired/);
    expect(() => jobs.input(a.token, b.steps[0]!)).toThrow();
    expect(jobs.get(job.id)!.attempts).toBe(1);
    // Cancelled while B holds it: B's next call is told to stop.
    jobs.cancel(job.id, "test");
    expect(() => jobs.heartbeat(b.token)).toThrow(/cancelled/);
  });
});

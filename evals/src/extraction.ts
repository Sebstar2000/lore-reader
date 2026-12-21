// SPDX-License-Identifier: AGPL-3.0-only
// Extraction cost per novel (M16, D21, ING-15): runs a knowledge facet over a fixture on a disposable
// instance and reports cost per 100,000 words.
//
//   pnpm evals extraction --fixture <id> [--facet narrative] [--mode dry-run|record|replay]
//                         [--profile <name>] [--budget <usd> --max-calls <n>]
//
// - dry-run (default): no network. The plan's estimate with the profile's `chat` prices (bound to the
//   `extract` role) and `judge` prices (verification), then a run against the facet's scripted stand-in
//   that measures what the pipeline really sends, priced per role: calls and input tokens are exact for
//   the prompts; output is the stand-in's. A facet with no stand-in has no dry run.
// - record: a live run under a budget and call cap (refused in CI), recorded to a cassette under
//   evals/cassettes/extraction/ with the report beside it (`.report.json`); reports the spend from the
//   provider's records. Needs the owner's approval of the spend.
// - replay: the same run from that cassette, with no network; spend is the record-time report's (a
//   replayed call costs nothing).
// Every mode reports coverage through the bounded data layer (whether the run reached the end of the
// book and what it serves there) and the facet's lint rate for the run's binding (ING-36).
// Fixtures are public domain or written for the project; a local corpus is never sent here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  Adapter,
  AdapterTarget,
  ChatRequest,
  EmbedRequest,
  EmbedResult,
} from "@lore/server/src/ai/adapters/adapter.ts";
import { Cassette } from "@lore/server/src/ai/cassette.ts";
import type { StreamEvent } from "@lore/server/src/ai/types.ts";
import { startApp, type App } from "@lore/server/src/app.ts";
import { insertUser } from "@lore/server/src/accounts/users.ts";
import { computeBoundary } from "@lore/server/src/boundary/core.ts";
import { loadConfig } from "@lore/server/src/config/load.ts";
import { randomIds, systemClock } from "@lore/server/src/determinism.ts";
import { createLogger } from "@lore/server/src/log/logger.ts";
import { fixtureEpub, importBook } from "@lore/server/src/testing/library.ts";
import {
  narrativeResponder,
  stevensonCast,
  syntheticCast,
  type CastMember,
} from "@lore/server/src/testing/narrative.ts";
import { ideasResponder } from "@lore/server/src/testing/ideas.ts";
import { HarnessError } from "./errors.ts";
import { evalsDir, fixturesDir, removeTemp, runTempDir } from "./paths.ts";
import { assertLiveAllowed, type Profile } from "./runtime.ts";

export type ExtractionMode = "dry-run" | "record" | "replay";

const casts: Record<string, CastMember[]> = {
  "synthetic-story": syntheticCast,
  "stevenson-jekyll-hyde": stevensonCast,
};

/** Scripted stand-ins per facet, for the dry run: each knows the fixtures it has a script for. */
const standIns: Record<string, (fixture: string) => ((req: ChatRequest) => { text: string }) | null> = {
  narrative: (fixture) => {
    if (!casts[fixture]) return null;
    const respond = narrativeResponder(casts[fixture]).respond;
    // The narrative stand-in answers with text only.
    return (req) => respond(req) as { text: string };
  },
  // The ideas stand-in states a claim per paragraph and an argument per window, so it checks more than a
  // model would; it measures the prompts and the call count (D28), not the answers.
  ideas: (fixture) => {
    if (
      !["meditations-long", "epictetus-long-discourses", "epictetus-long-short-works", "bacon-essays"].includes(fixture)
    )
      return null;
    const respond = ideasResponder().respond;
    return (req) => respond(req) as { text: string };
  },
};

function bookFile(fixture: string): { bytes: Buffer; name: string } {
  if (fixture === "synthetic-story")
    return {
      bytes: readFileSync(path.join(fixturesDir, "synthetic", fixture, "the-lamplighter-of-vessmoor.txt")),
      name: "story.txt",
    };
  if (!existsSync(path.join(fixturesDir, "books", fixture, "epub")))
    throw new HarnessError("ScenarioInvalid", `no fixture ${fixture}`);
  return { bytes: fixtureEpub(fixture), name: `${fixture}.epub` };
}

/** Where the dry run's two roles point, so the measuring adapter can tell judge calls from extraction. */
const dryUrl = { extract: "http://127.0.0.1:9/extract", judge: "http://127.0.0.1:9/judge" } as const;

/** The scripted stand-in as an adapter, counting what each role is sent (about four characters a token). */
class MeasuringAdapter implements Adapter {
  readonly id = "openai-compatible";
  readonly by = {
    extract: { calls: 0, inChars: 0, outChars: 0 },
    judge: { calls: 0, inChars: 0, outChars: 0 },
  };
  private readonly respond: (req: ChatRequest) => { text: string };
  constructor(respond: (req: ChatRequest) => { text: string }) {
    this.respond = respond;
  }
  async *stream(t: AdapterTarget, req: ChatRequest): AsyncIterable<StreamEvent> {
    const s = this.respond(req);
    const inChars = req.parts.reduce((n, p) => n + p.text.length, 0) + JSON.stringify(req.schema ?? {}).length;
    const role = this.by[t.baseUrl === dryUrl.judge ? "judge" : "extract"];
    role.calls++;
    role.inChars += inChars;
    role.outChars += s.text.length;
    yield { type: "delta", text: s.text };
    yield {
      type: "usage",
      usage: {
        inputTokens: Math.ceil(inChars / 4),
        cachedTokens: 0,
        outputTokens: Math.ceil(s.text.length / 4),
        exact: true,
      },
    };
    yield { type: "end", finishReason: "stop", model: req.model };
  }
  async embed(_t: AdapterTarget, req: EmbedRequest): Promise<EmbedResult> {
    return {
      vectors: req.texts.map(() => new Float32Array([1, 0, 0, 0, 0, 0, 0, 0])),
      usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, exact: true },
      model: req.model,
    };
  }
}

export interface ExtractionReport {
  fixture: string;
  facet: string;
  mode: ExtractionMode;
  words: number;
  estimate: { calls: [number, number]; tokensIn: [number, number]; tokensOut: [number, number]; usd: [number, number] };
  per100k: { usd: [number, number] };
  perPass: { pass: string; calls: number; usd: [number, number] }[];
  actual: {
    calls: number;
    /** Calls refused before sending (caps, budget): they cost nothing. */
    refused: number;
    tokensIn: number;
    tokensOut: number;
    usd: number;
    /** Per role: extraction at the `chat` profile's prices, verification at the `judge` profile's. */
    byRole: { role: "extract" | "judge"; calls: number; tokensIn: number; tokensOut: number; usd: number }[];
    state: string;
    error?: string;
  };
  actualPer100k: { calls: number; tokensIn: number; tokensOut: number; usd: number };
  /** On replay: the spend recorded when the cassette was made (a replayed call costs nothing). */
  recorded?: { usd: number; calls: number; at: string };
  /** What the run left servable at the end of the book, read through the bounded data layer. */
  coverage: {
    full: boolean;
    sections: number;
    sectionsReady: number;
    failedSteps: number;
    entities: number;
    facts: number;
    quotations: number;
  };
  /** The facet's lint rate for this run's binding (ING-36). */
  lint: { model: string; rate: number; threshold: number; flagged: boolean }[];
  scripted: boolean;
}

export async function measureExtraction(o: {
  fixture: string;
  facet?: string;
  mode: ExtractionMode;
  profile: Profile;
  budget?: number;
  maxCalls?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<ExtractionReport> {
  const env = o.env ?? process.env;
  const facet = o.facet ?? "narrative";
  const live = o.mode === "record";
  if (live) {
    assertLiveAllowed(env);
    if (!(o.budget && o.budget > 0) || !(o.maxCalls && o.maxCalls > 0))
      throw new HarnessError("BudgetExceeded", "a live run needs an explicit budget and call cap (QA-I2)");
    for (const r of [o.profile.chat, o.profile.judge])
      if (!r.baseUrlEnv || !env[r.baseUrlEnv] || !r.keyEnv || !env[r.keyEnv] || !r.prices)
        throw new HarnessError("LiveRefused", `profile ${o.profile.name} needs prices and its URL and key variables`);
  }
  const cassetteFile = path.join(evalsDir, "cassettes", "extraction", `${o.fixture}.${facet}.${o.profile.name}.jsonl`);
  if (o.mode === "replay" && !existsSync(cassetteFile))
    throw new HarnessError("CassetteMiss", `no cassette ${path.relative(evalsDir, cassetteFile)}; record it first`);
  if (live) mkdirSync(path.dirname(cassetteFile), { recursive: true });
  let measuring: MeasuringAdapter | null = null;
  if (o.mode === "dry-run") {
    const respond = standIns[facet]?.(o.fixture) ?? null;
    if (!respond)
      throw new HarnessError(
        "ScenarioInvalid",
        `no scripted stand-in for the ${facet} facet on ${o.fixture}: a dry run cannot measure it`,
      );
    measuring = new MeasuringAdapter(respond);
  }
  const reportFile = cassetteFile.replace(/\.jsonl$/, ".report.json");
  if (o.mode === "replay" && !existsSync(reportFile))
    throw new HarnessError("CassetteMiss", `no record-time report ${path.relative(evalsDir, reportFile)}`);

  const dir = runTempDir();
  const { config, problems } = loadConfig({
    LORE_PUBLIC_URL: "http://localhost:3000",
    LORE_PATHS__DATA: dir,
    LORE_SERVER__HOST: "127.0.0.1",
    LORE_SERVER__PORT: "0",
    // Readable: extraction is planned explicitly, and the bundled embedding model is not needed.
    LORE_INGESTION__AUTO_TIER: "readable",
  });
  if (!config) throw new Error(problems.map((p) => p.message).join("; "));
  let adminId = "";
  const app: App = await startApp({
    config,
    clock: systemClock,
    ids: randomIds,
    log: createLogger({ level: "error", clock: systemClock, write: (l) => process.stderr.write(l + "\n") }),
    scheduler: false,
    mountinfo: "",
    webDir: null,
    ai: {
      ...(measuring ? { adapters: { "openai-compatible": measuring } } : {}),
      ...(o.mode !== "dry-run" ? { cassette: new Cassette(cassetteFile, live ? "record" : "replay") } : {}),
      processCap: live ? o.maxCalls! : null,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    },
    beforeServe: (instance, accounts) => {
      if (accounts.setupComplete()) return;
      adminId = insertUser(
        instance.db,
        { clock: systemClock, ids: randomIds },
        { username: "admin", email: null, role: "admin", passwordHash: "unused", createdBy: null },
      );
      instance.db.prepare(`UPDATE setup_state SET completed_at = ?, token_hash = NULL`).run(new Date().toISOString());
    },
  });
  try {
    const ai = app.ai;
    for (const role of ["extract", "judge"] as const) {
      const r = role === "extract" ? o.profile.chat : o.profile.judge;
      const baseUrl = live ? env[r.baseUrlEnv!]! : dryUrl[role];
      const p = ai.providers.create({ name: `eval-${role}`, baseUrl, noStore: true });
      ai.providers.setSecret(p.id, live ? env[r.keyEnv!]! : "scripted");
      app.instance.db
        .prepare(`UPDATE ai_providers SET data_ack_by = NULL, data_ack_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), p.id);
      const id = `eval-${role}:${r.model}`;
      ai.catalogue.put({
        id,
        adapter: "openai-compatible",
        model: r.model,
        family: r.family,
        roles: [role],
        contextWindow: r.contextWindow ?? 128_000,
        maxOutput: r.maxOutput ?? 16_384,
        structuredOutput: r.structuredOutput ?? "json-schema",
        promptCaching: "automatic",
        streaming: true,
        reasoning: null,
        tokenizer: "estimate",
        prices: r.prices ? { input: r.prices.input, output: r.prices.output } : { input: null, output: null },
        data: { trainsOnInputs: r.trainsOnInputs ?? "unknown", retention: null, checkedAt: null },
        allowsMinors: null,
        weightsLicence: null,
        evalStatus: [],
      });
      ai.providers.bind(
        {
          role,
          providerId: p.id,
          modelId: id,
          settings: r.temperature !== undefined ? { temperature: r.temperature } : {},
        },
        null,
      );
    }
    if (live) ai.budgets.setInstance({ limit: o.budget!, enabled: true, currency: "USD" });
    else ai.budgets.setInstance({ enabled: false });

    const book = bookFile(o.fixture);
    const client = {
      app,
      headers: {
        cookie: `${app.accounts.sessions.cookieName}=${app.accounts.sessions.create(adminId, "cookie").token}`,
        origin: "http://localhost:3000",
      },
    };
    const rec = await importBook(client, book.bytes, book.name);
    await app.ingestion.runner.idle();
    const bookId = rec.result!.bookId;
    const view = app.text.view(bookId);
    const words = view.blocks
      .filter((b) => view.counts(b.seq))
      .reduce((n, b) => n + (b.text.match(/\S+/g)?.length ?? 0), 0);
    const job = app.ingestion.schedule(bookId, facet, {
      by: adminId,
      approve: true,
      ...(live ? { ceiling: o.budget! } : {}),
    });
    if (!job) throw new HarnessError("LiveRefused", `the ${facet} facet could not be planned`);
    const e = job.estimate!;
    await app.ingestion.runner.idle();
    const done = app.ingestion.jobs.latest(bookId, "extract", facet)!;
    const scale = 100_000 / Math.max(1, words);
    const round = (n: number, d = 4): number => Math.round(n * 10 ** d) / 10 ** d;
    const price = (r: Profile["chat"], i: number, out: number): number =>
      r.prices ? (i * r.prices.input + out * r.prices.output) / 1e6 : 0;
    // Per role: from the stand-in's counts in a dry run, else from the provider's call records.
    const byRole = (["extract", "judge"] as const).map((role) => {
      const prof = role === "extract" ? o.profile.chat : o.profile.judge;
      if (measuring) {
        const m = measuring.by[role];
        const tin = Math.ceil(m.inChars / 4);
        const tout = Math.ceil(m.outChars / 4);
        return { role, calls: m.calls, tokensIn: tin, tokensOut: tout, usd: round(price(prof, tin, tout)) };
      }
      const r = app.instance.db
        .prepare(
          `SELECT COUNT(*) AS n, COALESCE(SUM(input_tokens), 0) AS tin, COALESCE(SUM(output_tokens), 0) AS tout,
             COALESCE(SUM(actual_micros), 0) AS micros
           FROM call_records WHERE purpose_ref = ? AND role = ? AND outcome = 'ok'`,
        )
        .get(done.id, role) as { n: number; tin: number; tout: number; micros: number };
      return { role, calls: r.n, tokensIn: r.tin, tokensOut: r.tout, usd: round(r.micros / 1e6) };
    });
    const sum = (k: "calls" | "tokensIn" | "tokensOut" | "usd"): number => byRole.reduce((n, r) => n + r[k], 0);
    const calls = measuring ? sum("calls") : done.actual.calls;
    const inTok = measuring ? sum("tokensIn") : done.actual.tokensIn;
    const outTok = measuring ? sum("tokensOut") : done.actual.tokensOut;
    const usd = measuring ? sum("usd") : done.actual.micros / 1e6;
    // Coverage through the bounded layer at the end of the book: what a reader who has finished it gets.
    const end = computeBoundary({
      userId: "evals",
      mode: "follow",
      now: new Date(0),
      scope: "book",
      members: [
        {
          view,
          policy: "progressive",
          frontier: view.end(),
          position: view.end(),
          storedRange: null,
          hint: null,
          reachedUnits: [],
          toleranceChars: 0,
        },
      ],
    });
    const run = app.ingestion.knowledge.activeRun(bookId, facet);
    const lastCounting = [...view.blocks].reverse().find((b) => view.counts(b.seq))?.seq ?? -1;
    const sections = new Set(view.blocks.filter((b) => view.counts(b.seq)).map((b) => b.sectionId));
    const readySeq = run ? (run.state === "complete" ? lastCounting : (run.ready_through_seq ?? -1)) : -1;
    const sectionsReady = new Set(
      view.blocks.filter((b) => view.counts(b.seq) && b.seq <= readySeq).map((b) => b.sectionId),
    );
    const failedSteps = (
      app.instance.db
        .prepare(`SELECT COUNT(*) AS n FROM job_steps WHERE job_id = ? AND state = 'failed'`)
        .get(done.id) as {
        n: number;
      }
    ).n;
    const facts = app.bounded.facts(end, { facet });
    const coverage = {
      full: done.state === "succeeded" && run?.state === "complete" && readySeq >= lastCounting && failedSteps === 0,
      sections: sections.size,
      sectionsReady: [...sectionsReady].filter((x) => sections.has(x)).length,
      failedSteps,
      entities: app.bounded.entities(end).length,
      facts: facts.length,
      quotations: facts.filter((f) => f.item.type === `${facet}.quotation`).length,
    };
    const lint = app.ingestion
      .lintRates({ facet, bookIds: [bookId] })
      .map((r) => ({ model: r.model, rate: round(r.rate), threshold: r.threshold, flagged: r.flagged }));
    let recorded: ExtractionReport["recorded"];
    if (o.mode === "replay") {
      const prev = JSON.parse(readFileSync(reportFile, "utf8")) as ExtractionReport & { recordedAt: string };
      recorded = { usd: prev.actual.usd, calls: prev.actual.calls, at: prev.recordedAt };
    }
    const report: ExtractionReport = {
      fixture: o.fixture,
      facet,
      mode: o.mode,
      words,
      estimate: {
        calls: [e.calls.low, e.calls.high],
        tokensIn: [e.tokensIn.low, e.tokensIn.high],
        tokensOut: [e.tokensOut.low, e.tokensOut.high],
        usd: [e.money.low, e.money.high],
      },
      per100k: { usd: [round(e.money.low * scale), round(e.money.high * scale)] },
      perPass: e.perPass.map((p) => ({
        pass: p.pass,
        calls: p.calls.low,
        usd: [round(p.money.low), round(p.money.high)],
      })),
      actual: {
        calls,
        refused: done.actual.refused ?? 0,
        tokensIn: inTok,
        tokensOut: outTok,
        usd: round(usd),
        byRole,
        state: done.state,
        ...(done.error ? { error: JSON.stringify(done.error) } : {}),
      },
      actualPer100k: {
        calls: Math.round(calls * scale),
        tokensIn: Math.round(inTok * scale),
        tokensOut: Math.round(outTok * scale),
        usd: round(usd * scale),
      },
      ...(recorded ? { recorded } : {}),
      coverage,
      lint,
      scripted: o.mode === "dry-run",
    };
    if (live)
      writeFileSync(reportFile, JSON.stringify({ ...report, recordedAt: new Date().toISOString() }, null, 2) + "\n");
    return report;
  } finally {
    await app.stop("evals");
    removeTemp(dir);
  }
}

export function summariseExtraction(r: ExtractionReport): string {
  const usd = (n: number): string => `US$${n.toFixed(n < 1 ? 3 : 2)}`;
  const lines = [
    `Extraction ${r.facet} on ${r.fixture} (${r.words.toLocaleString("en")} words), ${r.mode}`,
    `Estimate: ${r.estimate.calls[0]}-${r.estimate.calls[1]} calls, ${r.estimate.tokensIn[0].toLocaleString("en")}-${r.estimate.tokensIn[1].toLocaleString("en")} tokens in, ${r.estimate.tokensOut[0].toLocaleString("en")}-${r.estimate.tokensOut[1].toLocaleString("en")} out, ${usd(r.estimate.usd[0])}-${usd(r.estimate.usd[1])}`,
    `Estimate per 100,000 words: ${usd(r.per100k.usd[0])}-${usd(r.per100k.usd[1])}`,
    ...r.perPass.map((p) => `  ${p.pass}: ${p.calls} calls, ${usd(p.usd[0])}-${usd(p.usd[1])}`),
    `${r.scripted ? "Scripted run (prompts real, answers stand-in)" : "Run"}: ${r.actual.state}, ${r.actual.calls} calls, ${r.actual.tokensIn.toLocaleString("en")} tokens in, ${r.actual.tokensOut.toLocaleString("en")} out, ${usd(r.actual.usd)}`,
    `Per 100,000 words: ${r.actualPer100k.calls} calls, ${r.actualPer100k.tokensIn.toLocaleString("en")} in, ${r.actualPer100k.tokensOut.toLocaleString("en")} out, ${usd(r.actualPer100k.usd)}${r.scripted ? " (output side is the stand-in's, not a model's)" : ""}`,
  ];
  for (const x of r.actual.byRole)
    lines.push(
      `  ${x.role}: ${x.calls} calls, ${x.tokensIn.toLocaleString("en")} in, ${x.tokensOut.toLocaleString("en")} out, ${usd(x.usd)}`,
    );
  if (r.actual.refused) lines.push(`Refused before sending: ${r.actual.refused} calls`);
  if (r.recorded) lines.push(`Recorded spend (${r.recorded.at}): ${r.recorded.calls} calls, ${usd(r.recorded.usd)}`);
  const c = r.coverage;
  lines.push(
    `Coverage: ${c.full ? "full" : "NOT full"}, ${c.sectionsReady}/${c.sections} sections, ${c.failedSteps} failed steps; served at the end: ${c.entities} entities, ${c.facts} facts (${c.quotations} quotations)`,
  );
  for (const l of r.lint)
    lines.push(
      `Lint (ING-36) ${l.model}: ${(l.rate * 100).toFixed(1)}% of steps, threshold ${(l.threshold * 100).toFixed(0)}%${l.flagged ? " FLAGGED: the model recalls the book" : ""}`,
    );
  if (r.actual.error) lines.push(`Error: ${r.actual.error}`);
  return lines.join("\n");
}

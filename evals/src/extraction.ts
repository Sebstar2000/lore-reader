// SPDX-License-Identifier: AGPL-3.0-only
// Extraction cost per novel (M16, D21, ING-15): runs a knowledge facet over a fixture on a disposable
// instance and reports cost per 100,000 words.
//
//   pnpm evals extraction --fixture <id> [--facet narrative] [--mode dry-run|record|replay]
//                         [--profile <name>] [--budget <usd> --max-calls <n>]
//
// - dry-run (default): no network. The plan's estimate with the profile's `chat` prices (bound to the
//   `extract` role) and `judge` prices (verification), then a scripted run that measures what the
//   pipeline really sends: calls and input tokens are exact for the prompts; output is the stand-in's.
// - record: a live run under a budget and call cap (refused in CI), recorded to a cassette under
//   evals/cassettes/extraction/; reports the measured cost. Needs the owner's approval of the spend.
// - replay: the same run from that cassette, with no network.
// Fixtures are public domain or written for the project; a local corpus is never sent here.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
import { HarnessError } from "./errors.ts";
import { evalsDir, fixturesDir, removeTemp, runTempDir } from "./paths.ts";
import { assertLiveAllowed, type Profile } from "./runtime.ts";

export type ExtractionMode = "dry-run" | "record" | "replay";

const casts: Record<string, CastMember[]> = {
  "synthetic-story": syntheticCast,
  "stevenson-jekyll-hyde": stevensonCast,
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

/** The scripted stand-in as an adapter, counting what it is sent (about four characters a token). */
class MeasuringAdapter implements Adapter {
  readonly id = "openai-compatible";
  calls = 0;
  inChars = 0;
  outChars = 0;
  private readonly respond: (req: ChatRequest) => { text: string } | object;
  constructor(cast: CastMember[]) {
    this.respond = narrativeResponder(cast).respond;
  }
  async *stream(_t: AdapterTarget, req: ChatRequest): AsyncIterable<StreamEvent> {
    const s = this.respond(req) as { text: string };
    const inChars = req.parts.reduce((n, p) => n + p.text.length, 0) + JSON.stringify(req.schema ?? {}).length;
    this.calls++;
    this.inChars += inChars;
    this.outChars += s.text.length;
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
  actual: { calls: number; tokensIn: number; tokensOut: number; usd: number; state: string; error?: string };
  actualPer100k: { calls: number; tokensIn: number; tokensOut: number; usd: number };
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
  const measuring = o.mode === "dry-run" ? new MeasuringAdapter(casts[o.fixture] ?? []) : null;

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
      const baseUrl = live ? env[r.baseUrlEnv!]! : "http://127.0.0.1:9/v1";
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
    const inTok = measuring ? Math.ceil(measuring.inChars / 4) : done.actual.tokensIn;
    const outTok = measuring ? Math.ceil(measuring.outChars / 4) : done.actual.tokensOut;
    const price = (r: Profile["chat"], i: number, out: number): number =>
      r.prices ? (i * r.prices.input + out * r.prices.output) / 1e6 : 0;
    const usd = measuring ? price(o.profile.chat, inTok, outTok) : done.actual.micros / 1e6;
    return {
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
        calls: measuring ? measuring.calls : done.actual.calls,
        tokensIn: inTok,
        tokensOut: outTok,
        usd: round(usd),
        state: done.state,
        ...(done.error ? { error: JSON.stringify(done.error) } : {}),
      },
      actualPer100k: {
        calls: Math.round((measuring ? measuring.calls : done.actual.calls) * scale),
        tokensIn: Math.round(inTok * scale),
        tokensOut: Math.round(outTok * scale),
        usd: round(usd * scale),
      },
      scripted: o.mode === "dry-run",
    };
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
  if (r.actual.error) lines.push(`Error: ${r.actual.error}`);
  return lines.join("\n");
}

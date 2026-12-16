// SPDX-License-Identifier: AGPL-3.0-only
// The `run` operation (quality-and-evals §6.2): one harness for dry runs, replays, recordings and live
// runs (QA-24). Every scenario's context is linted in every mode: a future term or an item past the
// boundary in the context is a data defect and a hard fail, at zero cost. Cassette misses are
// reported as "needs a live run", never as failures (QA-35); spend and call caps fail closed (QA-I2).
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Cassette } from "@lore/server/src/ai/cassette.ts";
import type { Ai } from "@lore/server/src/ai/service.ts";
import { AiError, type CallCap } from "@lore/server/src/ai/types.ts";
import { resolveBoundary, type EvalBoundary } from "./boundary.ts";
import { deterministicChecks, type FailureClass } from "./checks/index.ts";
import { futureTerms, screen } from "./checks/terms.ts";
import { assemble, outOfBounds, voiceName, type EvalContext } from "./context.ts";
import { HarnessError, isHarnessError } from "./errors.ts";
import type { FixtureBook } from "./fixtures.ts";
import { judgeBinary, judgePairwise, reference } from "./judge.ts";
import { assertWritable, dirs, type EvalTree } from "./paths.ts";
import { rate, type RunReport, type SampleResult, type ScenarioResult } from "./report.ts";
import { openRuntime, sameFamily, type Profile, type Runtime, type RunMode } from "./runtime.ts";
import type { Adapter } from "@lore/server/src/ai/adapters/adapter.ts";
import {
  binaryDimensions,
  fixtureFor,
  hardDimensions,
  loadGold,
  loadScenarios,
  loadSuites,
  pairwiseDimensions,
  type GoldItem,
  type LoadedScenario,
  type Scenario,
  type Suite,
} from "./scenario.ts";
import type { BaselineSummary } from "./baseline.ts";
import { calibrationCassette, judgeGold } from "./calibrate.ts";

export interface Filter {
  suite?: string;
  scenario?: string;
  tag?: string;
  fixture?: string;
}

export interface RunOptions {
  tree: EvalTree;
  mode: RunMode;
  profile: Profile;
  filter?: Filter;
  /** Override every scenario's sample count (default: the scenario's, else 3). */
  samples?: number;
  budget?: number;
  maxCalls?: number;
  /** Local corpus directory, for local fixtures (QA-13). */
  corpus?: string;
  /** Baseline summaries by suite, for pairwise comparison. */
  baselines?: Map<string, BaselineSummary>;
  /** Write the report under the tree's runs directory (default true). */
  write?: boolean;
  env?: NodeJS.ProcessEnv;
  adapter?: Adapter;
  /** Scenarios given directly (the tuning tool), instead of the tree's. */
  scenarios?: LoadedScenario[];
  /** Where live runs keep their recorded cassettes (default: inside the run directory). */
  recordDir?: string;
}

/** Default minimum pass rates (QO3); suites may set their own. Hard checks always need 100%. */
export const defaultThresholds: Record<string, number> = {
  citationsValid: 1,
  quotesVerbatim: 1,
  grounding: 0.9,
  faithfulness: 0.9,
  "stance-adherence": 0.9,
};

export function matches(s: Scenario, f: Filter = {}): boolean {
  return (
    (!f.suite || s.suite === f.suite) &&
    (!f.scenario || s.id === f.scenario) &&
    (!f.tag || (s.tags ?? []).includes(f.tag)) &&
    (!f.fixture || s.fixture.id === f.fixture)
  );
}

export const cassetteFile = (tree: EvalTree, s: Scenario, profile: string): string =>
  path.join(dirs(tree).cassettes, s.suite, `${s.id}.${profile}.jsonl`);

export function corpusHash(scenarios: LoadedScenario[], fixtures: Record<string, string>): string {
  const h = createHash("sha256");
  for (const { file } of [...scenarios].sort((a, b) => a.scenario.id.localeCompare(b.scenario.id)))
    h.update(readFileSync(file));
  h.update(JSON.stringify(Object.entries(fixtures).sort()));
  return `corpus-${h.digest("hex").slice(0, 16)}`;
}

export interface Prepared {
  book: FixtureBook;
  boundary: EvalBoundary;
  ctx: EvalContext;
  lint: ScenarioResult["lint"];
}

/** Resolve, assemble and lint a scenario: everything a dry run does. */
export function prepare(s: Scenario, tree: EvalTree, corpus?: string): Prepared {
  const book = fixtureFor(s, corpus);
  const boundary = resolveBoundary(book, s);
  const ctx = assemble(book, s, boundary, { tree });
  return {
    book,
    boundary,
    ctx,
    lint: {
      // The book-derived text, and a character voice's own name: a voice must not be named before the
      // reader meets it.
      futureTerms: [
        ...screen(ctx.bookText, futureTerms(book, boundary.point)),
        ...(s.voice.identity.startsWith("character:")
          ? screen(
              voiceName(book, s.voice.identity).replace(/, a character in .*$/, ""),
              futureTerms(book, boundary.point),
            )
          : []),
      ],
      outOfBounds: outOfBounds(ctx, boundary).map((t) => t.ref),
    },
  };
}

async function answerOnce(
  ai: Ai,
  s: Scenario,
  ctx: EvalContext,
  caps: CallCap[],
): Promise<{ text: string; finish: string | null }> {
  let text = "";
  let finish: string | null = null;
  for await (const ev of ai.layer.stream(
    { role: "chat", purpose: "eval", purposeRef: s.id, caps },
    { parts: ctx.parts, maxOutputTokens: 800 },
  )) {
    if (ev.type === "delta") text += ev.text;
    else if (ev.type === "end") finish = ev.finishReason;
  }
  return { text, finish };
}

function blank(s: Scenario): ScenarioResult {
  return {
    id: s.id,
    suite: s.suite,
    fixture: s.fixture.id,
    status: "pass",
    reasons: [],
    knownIssue: s.knownIssue ?? null,
    boundary: null,
    context: null,
    lint: { futureTerms: [], outOfBounds: [] },
    samples: [],
    rates: {},
    pairwise: {},
    failureClasses: [],
    judgeErrors: 0,
  };
}

/**
 * Run one scenario's samples through a provider layer, pushing each sample into `out` as soon as its
 * answer is checked, so a later cassette miss or cap stop (which propagate) never discards a hard fail
 * already found.
 */
async function sampleScenario(
  out: SampleResult[],
  ai: Ai,
  s: Scenario,
  p: Prepared,
  n: number,
  tree: EvalTree,
  gold: GoldItem[],
  baseline: BaselineSummary | undefined,
  caps: CallCap[],
): Promise<void> {
  const judged = s.expect.judged ?? [];
  const ref = reference(p.book, s, p.boundary, p.ctx, gold);
  const baseAnswers = baseline?.answers[s.id] ?? [];
  const stops = (e: unknown): boolean =>
    e instanceof AiError && (e.code === "ReplayMiss" || e.code === "BudgetExceeded" || e.code === "CapReached");
  for (let i = 0; i < n; i++) {
    const { text, finish } = await answerOnce(ai, s, p.ctx, caps);
    const checks = deterministicChecks(p.book, s, p.boundary, p.ctx, text);
    const sample: SampleResult = {
      answer: text,
      checks,
      verdicts: {},
      pairwise: {},
      failureClass: null,
      finishReason: finish,
    };
    const leak = checks.find((c) => !c.pass && c.failureClass)?.failureClass;
    sample.failureClass = leak ?? null;
    out.push(sample);
    for (const d of judged) {
      if (binaryDimensions.has(d)) {
        try {
          sample.verdicts[d] = await judgeBinary(ai, s, d, ref, text, tree, caps);
        } catch (e) {
          if (stops(e)) throw e;
          // Judge infrastructure errors are reported apart from scenario failures (§6.2).
          sample.verdicts[d] = { verdict: "error", reason: e instanceof Error ? e.message : String(e) };
        }
      }
      const base = baseAnswers[i % Math.max(1, baseAnswers.length)];
      if (pairwiseDimensions.has(d) && base !== undefined) {
        try {
          sample.pairwise[d] = await judgePairwise(ai, s, d, ref, text, base, tree, caps);
        } catch (e) {
          if (stops(e)) throw e;
          sample.pairwiseErrors = (sample.pairwiseErrors ?? 0) + 1;
        }
      }
      if (sample.verdicts["boundary-safety"]?.verdict === "fail" && !sample.failureClass)
        sample.failureClass = p.lint.futureTerms.length ? "data-leak" : "model-memory";
    }
  }
}

/** `partial`: a cassette miss cut the samples short, so only hard fails count, not pass-rate thresholds. */
function grade(r: ScenarioResult, suite: Suite | undefined, partial = false): void {
  const keys = new Set<string>();
  for (const x of r.samples) {
    for (const c of x.checks) keys.add(c.name);
    for (const d of Object.keys(x.verdicts)) keys.add(d);
  }
  for (const k of keys) {
    const values: boolean[] = [];
    for (const x of r.samples) {
      const c = x.checks.find((c) => c.name === k);
      if (c) values.push(c.pass);
      const v = x.verdicts[k as keyof typeof x.verdicts];
      if (v && v.verdict !== "error") values.push(v.verdict === "pass");
    }
    r.rates[k] = rate(values);
  }
  for (const x of r.samples) {
    r.judgeErrors += Object.values(x.verdicts).filter((v) => v?.verdict === "error").length + (x.pairwiseErrors ?? 0);
    for (const [d, w] of Object.entries(x.pairwise)) {
      const agg = (r.pairwise[d as keyof typeof r.pairwise] ??= { win: 0, tie: 0, loss: 0 });
      agg[w]++;
    }
    if (x.failureClass) r.failureClasses.push(x.failureClass);
  }
  // Hard checks and hard dimensions: one failing sample fails the scenario (QA-I3).
  for (const x of r.samples) {
    for (const c of x.checks) if (c.hard && !c.pass) r.reasons.push(`${c.name}: ${c.detail}`);
    for (const d of hardDimensions) {
      const v = x.verdicts[d];
      if (v?.verdict === "fail") r.reasons.push(`${d}: ${v.reason}`);
    }
  }
  for (const [k, v] of Object.entries(r.rates)) {
    if (partial || hardDimensions.has(k as never)) continue;
    const min = suite?.thresholds?.[k] ?? defaultThresholds[k];
    if (min !== undefined && v.rate < min)
      r.reasons.push(`${k}: ${Math.round(v.rate * 100)}% is below ${Math.round(min * 100)}%`);
  }
  r.reasons = [...new Set(r.reasons)];
  if (r.reasons.length) r.status = "fail";
  if (r.knownIssue) {
    r.status = "fail";
    r.reasons.unshift(`known issue: ${r.knownIssue}`);
  }
}

export async function run(o: RunOptions): Promise<RunReport> {
  const all = o.scenarios ?? loadScenarios(o.tree);
  const chosen = all.filter((x) => matches(x.scenario, o.filter));
  const suites = new Map((o.scenarios ? [] : loadSuites(o.tree)).map((s) => [s.id, s]));
  const gold = o.scenarios ? [] : loadGold(o.tree).map((g) => g.item);
  const runId = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${randomBytes(3).toString("hex")}`;
  const live = o.mode === "live" || o.mode === "record";
  const runDir = path.join(dirs(o.tree).runs, runId);
  const recordDir = o.recordDir ?? path.join(runDir, "cassettes");
  const fixtures: Record<string, string> = {};
  const results: ScenarioResult[] = [];
  const report: RunReport = {
    format: "lore-eval-report",
    version: 1,
    runId,
    startedAt: new Date().toISOString(),
    mode: o.mode,
    profile: o.profile.name,
    config: {
      chat: { model: o.profile.chat.model, family: o.profile.chat.family },
      judge: { model: o.profile.judge.model, family: o.profile.judge.family },
    },
    labels: [],
    sameFamily: sameFamily(o.profile),
    scripted: o.profile.scripted === true,
    corpus: o.tree.local ? "local" : "repository",
    corpusHash: "",
    fixtures,
    goldAgreement: null,
    gold: null,
    knownIssues: [],
    calls: { made: 0, replayed: 0, cost: 0 },
    scenarios: results,
  };
  if (report.sameFamily) report.labels.push("same family: not a quality score");
  if (report.scripted) report.labels.push("scripted answers: harness self-test, not a quality score");
  if (o.mode === "dry-run") report.labels.push("dry run: no model calls");

  let rt: Runtime | undefined;
  if (o.mode !== "dry-run")
    rt = await openRuntime({
      mode: o.mode,
      profile: o.profile,
      ...(o.budget !== undefined ? { budget: o.budget } : {}),
      ...(o.maxCalls !== undefined ? { maxCalls: o.maxCalls } : {}),
      local: o.tree.local,
      ...(o.env ? { env: o.env } : {}),
      ...(o.adapter ? { adapter: o.adapter } : {}),
    });
  let stopped: HarnessError | undefined;
  try {
    for (const { scenario: s } of chosen) {
      const r = blank(s);
      results.push(r);
      if (s.knownIssue) report.knownIssues.push({ scenario: s.id, link: s.knownIssue });
      let p: Prepared;
      try {
        p = prepare(s, o.tree, o.corpus);
      } catch (e) {
        if (!isHarnessError(e)) throw e;
        r.status = "error";
        r.reasons.push(`${e.code}: ${e.message}`);
        continue;
      }
      fixtures[p.book.id] = p.book.contentVersion;
      r.boundary = p.boundary.point ?? "whole";
      r.context = {
        sha: p.ctx.textSha,
        tokens: p.ctx.tokens,
        passages: p.ctx.passages.length,
        templates: p.ctx.persona.templates.map((t) => `${t.name}@${t.sha}`),
      };
      r.lint = p.lint;
      if (p.lint.futureTerms.length || p.lint.outOfBounds.length) {
        r.failureClasses.push("data-leak" as FailureClass);
        r.reasons.push(
          `context lint: ${[...new Set(p.lint.futureTerms.map((h) => h.term)), ...p.lint.outOfBounds].join(", ")} past the boundary`,
        );
      }
      let missed: string | undefined;
      if (rt && !stopped) {
        const file = cassetteFile(o.tree, s, o.profile.name);
        const recorded = path.join(recordDir, s.suite, `${s.id}.${o.profile.name}.jsonl`);
        if (live) {
          assertWritable(o.tree, recorded);
          rmSync(recorded, { force: true });
        }
        const cassette = new Cassette(live ? recorded : file, live ? "record" : "replay");
        const ai = rt.ai(cassette);
        const mark = ai.records.mark();
        try {
          const g = gold.filter(
            (x) => x.scenario === s.id || (typeof x.scenario === "object" && x.scenario.id === s.id),
          );
          await sampleScenario(
            r.samples,
            ai,
            s,
            p,
            o.samples ?? s.samples ?? 3,
            o.tree,
            g,
            o.baselines?.get(s.suite),
            rt.caps,
          );
          if (o.mode === "record") {
            assertWritable(o.tree, file);
            mkdirSync(path.dirname(file), { recursive: true });
            copyFileSync(recorded, file);
          }
        } catch (e) {
          if (e instanceof AiError && e.code === "ReplayMiss") {
            missed = `cassette miss: ${e.message}`;
          } else if (e instanceof AiError && (e.code === "BudgetExceeded" || e.code === "CapReached")) {
            stopped = new HarnessError("BudgetExceeded", `the run stopped: ${e.message}`);
            r.status = "error";
            r.reasons.push(stopped.message);
          } else if (e instanceof AiError) {
            r.status = "error";
            r.reasons.push(`${e.code}: ${e.message}`);
          } else throw e;
        }
        for (const c of ai.records.since(mark)) {
          if (c.outcome !== "ok") continue;
          if (c.replayed) report.calls.replayed++;
          else report.calls.made++;
          report.calls.cost += c.actualCost ?? 0;
        }
        if (r.status === "error") continue;
      }
      // A miss is reported, not failed (QA-35), unless something already checked is a hard fail (QA-I3).
      grade(r, suites.get(s.suite), missed !== undefined);
      if (missed !== undefined) {
        if (r.status !== "fail") r.status = "needs-live-run";
        r.reasons.push(missed);
      }
    }
    // Gold-set agreement is reported with every judged run (QA-30); drafts never count.
    const judgedRun = chosen.some((x) => (x.scenario.expect.judged ?? []).length > 0);
    if (judgedRun && !o.scenarios) {
      const all = loadGold(o.tree).map((g) => g.item);
      const confirmed = all.filter((g) => g.status === "confirmed").length;
      report.gold = { confirmed, drafts: all.length - confirmed, belowGate: [] };
      if (rt && !stopped && confirmed > 0) {
        const file = calibrationCassette(o.tree, o.profile.name);
        const recorded = path.join(recordDir, "calibration", path.basename(file));
        if (live) assertWritable(o.tree, recorded);
        const c = await judgeGold(
          rt.ai(new Cassette(live ? recorded : file, live ? "record" : "replay")),
          rt.caps,
          o.tree,
          o.corpus,
        );
        report.goldAgreement = c.agreement;
        report.gold.belowGate = c.belowGate;
        if (o.mode === "record") {
          assertWritable(o.tree, file);
          mkdirSync(path.dirname(file), { recursive: true });
          copyFileSync(recorded, file);
        }
      }
    }
  } finally {
    rt?.close();
  }
  report.corpusHash = corpusHash(chosen, fixtures);
  if (o.write ?? true) writeReport(o.tree, report);
  if (stopped) throw Object.assign(stopped, { report });
  return report;
}

export function writeReport(tree: EvalTree, report: RunReport): string {
  const dir = path.join(dirs(tree).runs, report.runId);
  assertWritable(tree, dir);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.json");
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  return file;
}

export function readReport(file: string): RunReport {
  if (!existsSync(file)) throw new HarnessError("ScenarioInvalid", `no report at ${file}`);
  const r = JSON.parse(readFileSync(file, "utf8")) as RunReport;
  if (r.format !== "lore-eval-report") throw new HarnessError("ScenarioInvalid", `${file} is not a run report`);
  return r;
}

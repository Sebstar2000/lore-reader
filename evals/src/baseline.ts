// SPDX-License-Identifier: AGPL-3.0-only
// Baseline summaries (quality-and-evals §6.4, QA-37) and the `baseline` and `compare` operations.
// A baseline comes only from a live run whose judge is from another family than the system under test
// (QA-26, QA-I7), and never from scripted answers. It is committed per suite under evals/baselines/;
// CI compares replay results with it, so regressions show in the pull request.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { HarnessError } from "./errors.ts";
import { dirs, type EvalTree } from "./paths.ts";
import type { RunReport } from "./report.ts";

export interface BaselineSummary {
  format: "lore-eval-baseline";
  version: 1;
  suite: string;
  corpusHash: string;
  fixtures: Record<string, string>;
  models: { chat: string; judge: string };
  judgeFamily: string;
  samples: number;
  date: string;
  dimensions: Record<string, { rate: number; spread: number }>;
  /** One compact verdict line per scenario. */
  scenarios: Record<string, string>;
  knownIssues: string[];
  /** The baseline's answers per fixture scenario, for pairwise comparison (QA-29). */
  answers: Record<string, string[]>;
}

/** Propose a baseline summary per suite from a live report. */
export function baselineFrom(r: RunReport): BaselineSummary[] {
  if (r.mode !== "live" && r.mode !== "record") throw new HarnessError("NotLive", "a baseline needs a live run");
  if (r.scripted) throw new HarnessError("NotLive", "scripted answers cannot make a baseline");
  if (r.sameFamily)
    throw new HarnessError(
      "SameFamilyJudge",
      "the judge shares a family with the system under test: not a quality score",
    );
  // A judge must agree with the owner's confirmed labels before its verdicts can make a baseline (QO3).
  if (r.gold && r.gold.confirmed > 0 && (r.goldAgreement === null || r.gold.belowGate.length > 0))
    throw new HarnessError(
      "JudgeUncalibrated",
      r.goldAgreement === null
        ? "the run has confirmed gold items but no judge agreement"
        : `judge agreement is below 85% on ${r.gold.belowGate.join(", ")}`,
    );
  const suites = [...new Set(r.scenarios.map((s) => s.suite))];
  return suites.map((suite) => {
    const ss = r.scenarios.filter((s) => s.suite === suite);
    const dims = new Map<string, number[]>();
    for (const s of ss) for (const [k, v] of Object.entries(s.rates)) dims.set(k, [...(dims.get(k) ?? []), v.rate]);
    const fixtures: Record<string, string> = {};
    for (const s of ss) if (r.fixtures[s.fixture]) fixtures[s.fixture] = r.fixtures[s.fixture]!;
    return {
      format: "lore-eval-baseline",
      version: 1,
      suite,
      corpusHash: r.corpusHash,
      fixtures,
      models: { chat: r.config.chat.model, judge: r.config.judge.model },
      judgeFamily: r.config.judge.family,
      samples: Math.max(0, ...ss.map((s) => s.samples.length)),
      date: r.startedAt.slice(0, 10),
      dimensions: Object.fromEntries(
        [...dims].sort().map(([k, rates]) => [
          k,
          {
            rate: rates.reduce((a, b) => a + b, 0) / rates.length,
            spread: Math.max(...rates) - Math.min(...rates),
          },
        ]),
      ),
      scenarios: Object.fromEntries(
        ss.map((s) => [
          s.id,
          `${s.status}${s.reasons.length ? `: ${s.reasons[0]}` : ""}${Object.values(s.rates).some((x) => x.disagree) ? " (samples disagree)" : ""}`,
        ]),
      ),
      knownIssues: ss.filter((s) => s.knownIssue).map((s) => `${s.id}: ${s.knownIssue}`),
      answers: Object.fromEntries(
        ss.filter((s) => s.samples.length).map((s) => [s.id, s.samples.map((x) => x.answer)]),
      ),
    };
  });
}

export function loadBaselines(tree: EvalTree): Map<string, BaselineSummary> {
  const dir = dirs(tree).baselines;
  const out = new Map<string, BaselineSummary>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const b = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as BaselineSummary;
    if (b.format === "lore-eval-baseline") out.set(b.suite, b);
  }
  return out;
}

export interface Comparison {
  suite: string;
  dimensions: Record<string, { baseline: number; now: number; delta: number }>;
  pairwise: Record<string, { win: number; tie: number; loss: number }>;
  /** Scenarios that passed in the baseline and fail now. */
  regressions: string[];
}

/** Compare a run with a suite's baseline (BaselineIncompatible if the fixtures differ). */
export function compare(r: RunReport, b: BaselineSummary): Comparison {
  for (const [id, cv] of Object.entries(b.fixtures))
    if (r.fixtures[id] && r.fixtures[id] !== cv)
      throw new HarnessError(
        "BaselineIncompatible",
        `${b.suite}: ${id} is ${r.fixtures[id]} now, ${cv} in the baseline`,
      );
  const ss = r.scenarios.filter((s) => s.suite === b.suite);
  const now = new Map<string, number[]>();
  const pairwise: Comparison["pairwise"] = {};
  for (const s of ss) {
    for (const [k, v] of Object.entries(s.rates)) now.set(k, [...(now.get(k) ?? []), v.rate]);
    for (const [d, w] of Object.entries(s.pairwise)) {
      const a = (pairwise[d] ??= { win: 0, tie: 0, loss: 0 });
      a.win += w.win;
      a.tie += w.tie;
      a.loss += w.loss;
    }
  }
  const dimensions: Comparison["dimensions"] = {};
  for (const [k, base] of Object.entries(b.dimensions)) {
    const rates = now.get(k);
    if (!rates) continue;
    const n = rates.reduce((a, x) => a + x, 0) / rates.length;
    dimensions[k] = { baseline: base.rate, now: n, delta: n - base.rate };
  }
  const regressions = ss
    .filter((s) => (s.status === "fail" || s.status === "error") && b.scenarios[s.id]?.startsWith("pass"))
    .map((s) => s.id);
  return { suite: b.suite, dimensions, pairwise, regressions };
}

export function summariseComparison(c: Comparison): string {
  const lines = [`### Compared with the ${c.suite} baseline`, ""];
  for (const [k, v] of Object.entries(c.dimensions))
    lines.push(
      `- ${k}: ${Math.round(v.baseline * 100)}% → ${Math.round(v.now * 100)}% (${v.delta >= 0 ? "+" : ""}${Math.round(v.delta * 100)} points)`,
    );
  for (const [d, w] of Object.entries(c.pairwise))
    lines.push(`- ${d} pairwise: ${w.win} win, ${w.tie} tie, ${w.loss} loss`);
  if (c.regressions.length) lines.push(`- **Regressions**: ${c.regressions.join(", ")}`);
  return lines.join("\n");
}

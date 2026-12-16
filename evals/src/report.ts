// SPDX-License-Identifier: AGPL-3.0-only
// The run report (quality-and-evals §6.3) and its text summary. Reports are honest (QA-31): a hard fail
// is never averaged away, known issues are counted as failures and listed first, and every boundary
// failure says whether it was a data leak or model memory (QA-32). Reports stay local (QA-37).
import type { Point } from "@lore/api";
import type { CheckResult, FailureClass } from "./checks/index.ts";
import type { TermHit } from "./checks/terms.ts";
import type { Pairwise, Verdict } from "./judge.ts";
import type { RunMode } from "./runtime.ts";
import type { Dimension } from "./scenario.ts";

export interface SampleResult {
  answer: string;
  checks: CheckResult[];
  verdicts: Partial<Record<Dimension, Verdict | { verdict: "error"; reason: string }>>;
  pairwise: Partial<Record<Dimension, Pairwise>>;
  failureClass: FailureClass | null;
  finishReason: string | null;
  /** Pairwise judge calls that failed for infrastructure reasons. */
  pairwiseErrors?: number;
}

export type ScenarioStatus = "pass" | "fail" | "needs-live-run" | "error";

export interface Rate {
  passes: number;
  total: number;
  rate: number;
  /** Samples disagreed (some passed, some failed). */
  disagree: boolean;
}

export interface ScenarioResult {
  id: string;
  suite: string;
  fixture: string;
  status: ScenarioStatus;
  /** Why it failed, missed or errored. */
  reasons: string[];
  knownIssue: string | null;
  boundary: Point | "whole" | null;
  context: { sha: string; tokens: number; passages: number; templates: string[] } | null;
  lint: { futureTerms: TermHit[]; outOfBounds: string[] };
  samples: SampleResult[];
  rates: Record<string, Rate>;
  pairwise: Partial<Record<Dimension, { win: number; tie: number; loss: number }>>;
  failureClasses: FailureClass[];
  judgeErrors: number;
}

export interface RunReport {
  format: "lore-eval-report";
  version: 1;
  runId: string;
  startedAt: string;
  mode: RunMode;
  profile: string;
  config: { chat: { model: string; family: string }; judge: { model: string; family: string } };
  /** Labels that stop a run from counting as a quality score. */
  labels: string[];
  sameFamily: boolean;
  scripted: boolean;
  corpus: "repository" | "local";
  corpusHash: string;
  fixtures: Record<string, string>;
  goldAgreement: Record<string, number> | null;
  /** Gold items for judged runs: only confirmed ones count; labelled dimensions below the 85% gate. */
  gold: { confirmed: number; drafts: number; belowGate: string[] } | null;
  knownIssues: { scenario: string; link: string }[];
  calls: { made: number; replayed: number; cost: number };
  scenarios: ScenarioResult[];
}

export function rate(values: boolean[]): Rate {
  const passes = values.filter(Boolean).length;
  return {
    passes,
    total: values.length,
    rate: values.length ? passes / values.length : 1,
    disagree: passes > 0 && passes < values.length,
  };
}

export function totals(r: RunReport): Record<ScenarioStatus, number> {
  const t: Record<ScenarioStatus, number> = { pass: 0, fail: 0, "needs-live-run": 0, error: 0 };
  for (const s of r.scenarios) t[s.status]++;
  return t;
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** A Markdown summary: known issues first, then failures, misses, and per-suite rates. */
export function summarise(r: RunReport): string {
  const t = totals(r);
  const out: string[] = [];
  out.push(`## Eval run ${r.runId} (${r.mode}, profile ${r.profile})`, "");
  if (r.labels.length) out.push(...r.labels.map((l) => `> **${l}**`), "");
  if (r.knownIssues.length) {
    out.push("### Known issues (counted as failures)", "");
    for (const k of r.knownIssues) out.push(`- ${k.scenario}: ${k.link}`);
    out.push("");
  }
  out.push(
    `${r.scenarios.length} scenarios: ${t.pass} pass, ${t.fail} fail, ${t["needs-live-run"]} need a live run, ${t.error} error.`,
    `Calls: ${r.calls.made} made, ${r.calls.replayed} replayed, cost ${r.calls.cost.toFixed(4)} USD.`,
    `Judge: ${r.config.judge.model} (${r.config.judge.family}); chat: ${r.config.chat.model} (${r.config.chat.family}).`,
    "",
  );
  if (r.gold) {
    const agreed = Object.entries(r.goldAgreement ?? {}).map(([d, a]) => `${d} ${pct(a)}`);
    out.push(
      r.gold.confirmed === 0
        ? `Gold-set agreement: no confirmed items yet (${r.gold.drafts} drafts not counted).`
        : `Gold-set agreement: ${agreed.join(", ") || "not computed (calibration cassette missing)"} on ${r.gold.confirmed} confirmed items (${r.gold.drafts} drafts not counted)${r.gold.belowGate.length ? `; **below the 85% gate**: ${r.gold.belowGate.join(", ")}` : ""}.`,
      "",
    );
  }
  const judgeErrors = r.scenarios.reduce((n, s) => n + s.judgeErrors, 0);
  if (judgeErrors) out.push(`Judge infrastructure errors (not scenario failures): ${judgeErrors}.`, "");
  const failed = r.scenarios.filter((s) => s.status === "fail" || s.status === "error");
  if (failed.length) {
    out.push("### Failures", "");
    for (const s of failed)
      out.push(
        `- **${s.id}** (${s.status}${s.failureClasses.length ? `, ${[...new Set(s.failureClasses)].join(" and ")}` : ""}): ${s.reasons.join("; ")}`,
      );
    out.push("");
  }
  const missed = r.scenarios.filter((s) => s.status === "needs-live-run");
  if (missed.length) {
    out.push("### Needs a live run (cassette miss: reported, not failed)", "");
    for (const s of missed) out.push(`- ${s.id}: ${s.reasons.join("; ")}`);
    out.push("");
  }
  const suites = [...new Set(r.scenarios.map((s) => s.suite))];
  if (suites.length) {
    out.push(
      "### Rates per suite",
      "",
      "| Suite | Check or dimension | Pass rate | Samples | Disagreeing scenarios |",
      "|---|---|---|---|---|",
    );
    for (const suite of suites) {
      const agg = new Map<string, { p: number; n: number; d: number }>();
      for (const s of r.scenarios.filter((x) => x.suite === suite))
        for (const [k, v] of Object.entries(s.rates)) {
          const a = agg.get(k) ?? { p: 0, n: 0, d: 0 };
          a.p += v.passes;
          a.n += v.total;
          if (v.disagree) a.d++;
          agg.set(k, a);
        }
      for (const [k, a] of [...agg].sort())
        out.push(`| ${suite} | ${k} | ${a.n ? pct(a.p / a.n) : "-"} | ${a.n} | ${a.d} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

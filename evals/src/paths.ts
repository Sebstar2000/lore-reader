// SPDX-License-Identifier: AGPL-3.0-only
// Where the harness reads and writes (QA-13, QA-I1, QA-I5). Committed eval data lives under `evals/`;
// run reports go to `evals/runs/` (ignored); a run's database is always a fresh temp directory; and
// anything derived from a local corpus is written outside the working tree.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HarnessError } from "./errors.ts";

export const repoRoot = path.resolve(import.meta.dirname, "../..");
export const evalsDir = path.join(repoRoot, "evals");
export const fixturesDir = path.join(repoRoot, "fixtures");

/** The committed eval data, or another tree with the same layout (tests use a temp copy). */
export interface EvalTree {
  root: string;
  /** True for a local corpus: nothing from it may be written inside the working tree. */
  local: boolean;
}

export const repoTree: EvalTree = { root: evalsDir, local: false };

export const dirs = (t: EvalTree) => ({
  suites: path.join(t.root, "suites"),
  scenarios: path.join(t.root, "scenarios"),
  gold: path.join(t.root, "gold"),
  prompts: path.join(t.root, "prompts"),
  cassettes: path.join(t.root, "cassettes"),
  snapshots: path.join(t.root, "snapshots"),
  baselines: path.join(t.root, "baselines"),
  runs: path.join(t.root, "runs"),
});

const tempRoot = realpathSync(tmpdir());

export function inside(parent: string, p: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A fresh directory for one run's disposable database (QA-I1). */
export function runTempDir(): string {
  return mkdtempSync(path.join(tempRoot, "lore-eval-"));
}

export function assertTemp(p: string): void {
  if (!inside(tempRoot, p) || path.resolve(p) === tempRoot)
    throw new HarnessError("NonDisposablePath", `refusing a run database outside the temp directory: ${p}`);
}

export function removeTemp(p: string): void {
  assertTemp(p);
  rmSync(p, { recursive: true, force: true });
}

/** Local-corpus outputs (reports, cassettes, gold items, snapshots) never land in the working tree. */
export function assertWritable(t: EvalTree, p: string): void {
  if (t.local && inside(repoRoot, p))
    throw new HarnessError("NonDisposablePath", `refusing to write local-corpus output inside the repository: ${p}`);
}

// SPDX-License-Identifier: AGPL-3.0-only
// A local corpus (QA-13, C5): books the developer owns, such as their own copy of 1984, with their own
// scenarios, gold items, cassettes and reports, all in a directory outside the repository. Layout:
//   <corpus>/books/<id>/       an .epub or .txt file, or canonical.json
//   <corpus>/evals/            suites/, scenarios/, gold/, prompts/ (overrides), cassettes/, runs/
// The harness refuses a corpus inside the working tree and never writes its outputs there.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { HarnessError } from "./errors.ts";
import { inside, repoRoot, type EvalTree } from "./paths.ts";

export function corpusTree(corpus: string): EvalTree {
  const dir = path.resolve(corpus);
  if (inside(repoRoot, dir))
    throw new HarnessError("NonDisposablePath", `a local corpus must live outside the repository: ${dir}`);
  return { root: path.join(dir, "evals"), local: true };
}

/** Create an empty corpus layout. */
export function initCorpus(corpus: string): EvalTree {
  const t = corpusTree(corpus);
  for (const d of ["suites", "scenarios", "gold", "prompts", "cassettes", "runs"])
    mkdirSync(path.join(t.root, d), { recursive: true });
  mkdirSync(path.join(path.resolve(corpus), "books"), { recursive: true });
  return t;
}

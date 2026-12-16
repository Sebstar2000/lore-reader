// SPDX-License-Identifier: AGPL-3.0-only
// Context snapshots (QA-38): the trace of what each committed scenario would give the model, at zero
// cost. They are committed, so a change to a template, the recipe or a fixture shows in the pull
// request as a diff; the deterministic test fails until they are regenerated with
// `pnpm evals snapshot --update`. Local-corpus scenarios are never snapshotted into the repository.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertWritable, dirs, type EvalTree } from "./paths.ts";
import { prepare } from "./run.ts";
import { loadScenarios, type Scenario } from "./scenario.ts";

export interface ContextSnapshot {
  scenario: string;
  fixture: string;
  contentVersion: string;
  boundary: { seq: number; offset: number } | "whole";
  recipe: string;
  templates: string[];
  /** The budget calculation (BND-37), without timings. */
  budget: { kind: string; method: string; budget: number; used: number; tokenizer: string };
  /** Every item the engine placed, layer by layer (BND-42). */
  items: {
    layer: number;
    kind: string;
    ref: string;
    label?: number;
    from?: string;
    to?: string;
    tokens: number;
    sources?: string[];
  }[];
  droppedForBudget: number;
  lint: string[];
  degraded: string[];
  tokens: number;
  textSha: string;
}

const pt = (p: { seq: number; offset: number } | null | undefined): string | undefined =>
  p ? `${p.seq}:${p.offset}` : undefined;

export async function snapshotOf(s: Scenario, tree: EvalTree): Promise<ContextSnapshot> {
  const p = await prepare(s, tree);
  const t = p.ctx.assembly.trace;
  return {
    scenario: s.id,
    fixture: s.fixture.id,
    contentVersion: p.book.contentVersion,
    boundary: p.boundary.point ?? "whole",
    recipe: t.recipe,
    templates: t.templates,
    budget: {
      kind: t.budget.kind,
      method: t.budget.kindMethod,
      budget: t.budget.budget,
      used: t.budget.used,
      tokenizer: t.budget.tokenizer,
    },
    items: t.layers.flatMap((l) =>
      l.items.map((it) => {
        const from = pt(it.citations[0]?.start);
        const to = pt(it.citations.at(-1)?.end);
        return {
          layer: l.layer,
          kind: it.kind,
          ref: it.kind === "rules" ? p.ctx.persona.templates.map((x) => x.name).join("+") : it.id,
          ...(it.handle !== undefined ? { label: it.handle } : {}),
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
          tokens: it.tokens,
          ...(it.sources?.length ? { sources: it.sources } : {}),
        };
      }),
    ),
    droppedForBudget: t.droppedForBudget.length,
    lint: t.lint.map((x) => `${x.id} (${x.termId})`),
    degraded: t.degraded,
    tokens: p.ctx.tokens,
    textSha: p.ctx.textSha,
  };
}

export const snapshotFile = (tree: EvalTree, s: Scenario): string =>
  path.join(dirs(tree).snapshots, s.suite, `${s.id}.json`);
const serialise = (x: ContextSnapshot): string => JSON.stringify(x, null, 2) + "\n";

export interface SnapshotDiff {
  changed: string[];
  missing: string[];
  stale: string[];
}

/** Compare (or, with update, rewrite) every committed scenario's snapshot. */
export async function checkSnapshots(tree: EvalTree, update = false): Promise<SnapshotDiff> {
  const diff: SnapshotDiff = { changed: [], missing: [], stale: [] };
  if (tree.local) return diff;
  const expected = new Set<string>();
  for (const { scenario } of loadScenarios(tree)) {
    const file = snapshotFile(tree, scenario);
    expected.add(path.resolve(file));
    const now = serialise(await snapshotOf(scenario, tree));
    const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    if (before === now) continue;
    if (before === undefined) diff.missing.push(scenario.id);
    else diff.changed.push(scenario.id);
    if (update) {
      assertWritable(tree, file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, now);
    }
  }
  const root = dirs(tree).snapshots;
  if (existsSync(root))
    for (const f of readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"))) {
      const abs = path.resolve(root, f);
      if (expected.has(abs)) continue;
      diff.stale.push(f);
      if (update) rmSync(abs);
    }
  return diff;
}

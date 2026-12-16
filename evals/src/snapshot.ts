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
  templates: string[];
  items: { kind: string; ref: string; label?: number; from?: string; to?: string; tokens: number }[];
  tokens: number;
  textSha: string;
}

const pt = (p: { seq: number; offset: number } | undefined): string | undefined =>
  p ? `${p.seq}:${p.offset}` : undefined;

export function snapshotOf(s: Scenario, tree: EvalTree): ContextSnapshot {
  const p = prepare(s, tree);
  return {
    scenario: s.id,
    fixture: s.fixture.id,
    contentVersion: p.book.contentVersion,
    boundary: p.boundary.point ?? "whole",
    templates: p.ctx.persona.templates.map((t) => `${t.name}@${t.sha}`),
    items: p.ctx.trace.map((t) => {
      const from = pt(t.start);
      const to = pt(t.end);
      return {
        kind: t.kind,
        ref: t.ref,
        ...(t.label !== undefined ? { label: t.label } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        tokens: t.tokens,
      };
    }),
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
export function checkSnapshots(tree: EvalTree, update = false): SnapshotDiff {
  const diff: SnapshotDiff = { changed: [], missing: [], stale: [] };
  if (tree.local) return diff;
  const expected = new Set<string>();
  for (const { scenario } of loadScenarios(tree)) {
    const file = snapshotFile(tree, scenario);
    expected.add(path.resolve(file));
    const now = serialise(snapshotOf(scenario, tree));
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

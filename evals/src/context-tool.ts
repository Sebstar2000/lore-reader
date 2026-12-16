// SPDX-License-Identifier: AGPL-3.0-only
// The context trace tool (BND-43, QA-40) for scenarios: runs the real assembly engine offline for a
// scenario, optionally at another place, mode, voice or question, without calling the chat model. It
// prints the per-layer breakdown, can dump the full model input, and saves and diffs trace snapshots,
// which is how leak triage starts ("the data contained it" or "the model improvised").
//   pnpm evals context --scenario <id> [--question <text>] [--position <blockId[:offset]>]
//                      [--boundary-mode follow|furthest|whole|up-to-here] [--voice <identity>]
//                      [--dump] [--save <file>] [--diff <file>] [--corpus <dir>]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  breakdown,
  diffSnapshots,
  dumpInput,
  traceSnapshot,
  type TraceSnapshot,
} from "@lore/server/src/context/dryrun.ts";
import { HarnessError } from "./errors.ts";
import type { EvalTree } from "./paths.ts";
import { prepare } from "./run.ts";
import { loadScenarios, type Mode, type Scenario } from "./scenario.ts";

export interface ContextToolOptions {
  tree: EvalTree;
  corpus?: string;
  scenario: string;
  question?: string;
  position?: string;
  mode?: string;
  voice?: string;
  dump?: boolean;
  save?: string;
  diff?: string;
}

export async function contextTool(o: ContextToolOptions): Promise<{ out: string; changed: boolean }> {
  const found = loadScenarios(o.tree).find((x) => x.scenario.id === o.scenario);
  if (!found) throw new HarnessError("ScenarioInvalid", `no scenario "${o.scenario}"`);
  const s: Scenario = structuredClone(found.scenario);
  if (o.question) s.question = o.question;
  if (o.mode) {
    if (!["follow", "furthest", "whole", "up-to-here"].includes(o.mode))
      throw new HarnessError("ScenarioInvalid", `unknown boundary mode ${o.mode}`);
    s.mode = o.mode as Mode;
  }
  if (o.voice) s.voice = { ...s.voice, identity: o.voice };
  if (o.position) {
    const [blockId, offset] = o.position.split(":");
    s.reader = { ...s.reader, position: { blockId: blockId!, offset: Number(offset ?? 0) }, frontier: "same" };
  }
  const p = await prepare(s, o.tree, o.corpus);
  const a = p.ctx.assembly;
  const lines = [breakdown(a)];
  if (o.dump) lines.push("", dumpInput(a));
  const snap = traceSnapshot(a.trace);
  let changed = false;
  if (o.diff) {
    if (!existsSync(o.diff)) throw new HarnessError("ScenarioInvalid", `no snapshot at ${o.diff}`);
    const d = diffSnapshots(JSON.parse(readFileSync(o.diff, "utf8")) as TraceSnapshot, snap);
    changed = d.length > 0;
    lines.push("", d.length ? `changed since ${o.diff}:\n${d.join("\n")}` : `unchanged since ${o.diff}`);
  }
  if (o.save) {
    writeFileSync(o.save, JSON.stringify(snap, null, 2) + "\n");
    lines.push("", `saved ${o.save}`);
  }
  return { out: lines.join("\n"), changed };
}

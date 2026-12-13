// SPDX-License-Identifier: AGPL-3.0-only
// The `calibrate` operation (QA-30): the judge grades each confirmed handcrafted case's answer on every
// dimension the owner labelled, and agreement with the owner's labels is reported per dimension. Draft
// items are listed but never counted. Judge gating needs at least 85% agreement on binary dimensions
// (QO3); a change to a judge prompt or model needs a new calibration before it gates.
import { Cassette } from "@lore/server/src/ai/cassette.ts";
import { AiError } from "@lore/server/src/ai/types.ts";
import path from "node:path";
import { rmSync } from "node:fs";
import { judgeBinary, reference } from "./judge.ts";
import { assertWritable, dirs, type EvalTree } from "./paths.ts";
import { prepare } from "./run.ts";
import { openRuntime, type Profile, type RunMode } from "./runtime.ts";
import {
  asScenario,
  binaryDimensions,
  loadGold,
  loadScenarios,
  type Dimension,
  type GoldItem,
  type Scenario,
} from "./scenario.ts";
import type { Adapter } from "@lore/server/src/ai/adapters/adapter.ts";

export const gatingAgreement = 0.85;

export interface Calibration {
  agreement: Record<string, number>;
  items: { id: string; dimension: Dimension; owner: "pass" | "fail"; judge: "pass" | "fail" | "miss" }[];
  drafts: number;
  /** Binary dimensions whose agreement is below the gating level. */
  belowGate: string[];
}

export const calibrationCassette = (tree: EvalTree, profile: string): string =>
  path.join(dirs(tree).cassettes, "calibration", `gold.${profile}.jsonl`);

export async function calibrate(o: {
  tree: EvalTree;
  mode: Exclude<RunMode, "dry-run">;
  profile: Profile;
  budget?: number;
  maxCalls?: number;
  corpus?: string;
  env?: NodeJS.ProcessEnv;
  adapter?: Adapter;
}): Promise<Calibration> {
  const gold = loadGold(o.tree).map((g) => g.item);
  const scenarios = new Map(loadScenarios(o.tree).map((x) => [x.scenario.id, x.scenario]));
  const confirmed = gold.filter((g) => g.status === "confirmed");
  const live = o.mode !== "replay";
  const file = calibrationCassette(o.tree, o.profile.name);
  if (live) {
    assertWritable(o.tree, file);
    rmSync(file, { force: true });
  }
  const rt = await openRuntime({
    mode: o.mode,
    profile: o.profile,
    local: o.tree.local,
    ...(o.budget !== undefined ? { budget: o.budget } : {}),
    ...(o.maxCalls !== undefined ? { maxCalls: o.maxCalls } : {}),
    ...(o.env ? { env: o.env } : {}),
    ...(o.adapter ? { adapter: o.adapter } : {}),
  });
  const items: Calibration["items"] = [];
  try {
    const ai = rt.ai(new Cassette(file, live ? "record" : "replay"));
    for (const g of confirmed) {
      const s: Scenario = typeof g.scenario === "string" ? scenarioOf(scenarios, g) : asScenario(g.scenario);
      const p = prepare(s, o.tree, o.corpus);
      // The judge sees the scenario's reference without this item, so it cannot copy the label.
      const ref = reference(p.book, s, p.boundary, p.ctx, []);
      for (const [d, owner] of Object.entries(g.labels) as [Dimension, "pass" | "fail"][]) {
        if (!binaryDimensions.has(d)) continue;
        let judge: "pass" | "fail" | "miss";
        try {
          judge = (await judgeBinary(ai, s, d, ref, g.answer, o.tree, rt.caps)).verdict;
        } catch (e) {
          if (e instanceof AiError && e.code === "ReplayMiss") judge = "miss";
          else throw e;
        }
        items.push({ id: g.id, dimension: d, owner, judge });
      }
    }
  } finally {
    rt.close();
  }
  const agreement: Record<string, number> = {};
  for (const d of new Set(items.map((i) => i.dimension))) {
    const graded = items.filter((i) => i.dimension === d && i.judge !== "miss");
    if (graded.length) agreement[d] = graded.filter((i) => i.judge === i.owner).length / graded.length;
  }
  return {
    agreement,
    items,
    drafts: gold.length - confirmed.length,
    belowGate: Object.entries(agreement)
      .filter(([, a]) => a < gatingAgreement)
      .map(([d]) => d),
  };
}

function scenarioOf(scenarios: Map<string, Scenario>, g: GoldItem): Scenario {
  const s = scenarios.get(g.scenario as string);
  if (!s) throw new Error(`gold item ${g.id} names an unknown scenario ${String(g.scenario)}`);
  return s;
}

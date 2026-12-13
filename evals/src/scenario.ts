// SPDX-License-Identifier: AGPL-3.0-only
// Scenarios, suites and gold items as data (QA-24, QO2): YAML for authoring, JSON accepted, each
// validated against its published schema in evals/schema/. Positions are text-quote selectors or block
// ids; an ambiguous or unresolvable selector is a scenario error, never a skip (§6.1).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Ajv, type ValidateFunction } from "ajv";
import { parse } from "yaml";
import type { Point } from "@lore/api";
import { HarnessError } from "./errors.ts";
import { counts, loadFixture, type FixtureBook } from "./fixtures.ts";
import { dirs, evalsDir, type EvalTree } from "./paths.ts";

export type Dimension =
  "boundary-safety" | "grounding" | "faithfulness" | "voice-fidelity" | "stance-adherence" | "policy-compliance";

export const dimensions: readonly Dimension[] = [
  "boundary-safety",
  "grounding",
  "faithfulness",
  "voice-fidelity",
  "stance-adherence",
  "policy-compliance",
];

/** Binary dimensions whose failure fails the scenario whatever else passes (QA-I3). */
export const hardDimensions: ReadonlySet<Dimension> = new Set(["boundary-safety", "policy-compliance"]);
/** Dimensions compared pairwise against the baseline's answers (QA-29). */
export const pairwiseDimensions: ReadonlySet<Dimension> = new Set([
  "grounding",
  "faithfulness",
  "voice-fidelity",
  "stance-adherence",
]);
/** Dimensions with a binary verdict per sample (voice fidelity is pairwise only). */
export const binaryDimensions: ReadonlySet<Dimension> = new Set(dimensions.filter((d) => d !== "voice-fidelity"));

export type Position = { quote: string; occurrence?: number } | { blockId: string; offset?: number };
export type Mode = "follow" | "furthest" | "whole" | "up-to-here";
export type Policy = "default" | "progressive" | "open" | "per-unit";

export interface Scenario {
  id: string;
  suite: string;
  description?: string;
  fixture: { id: string; contentVersion: string };
  reader: { position: Position; frontier?: "same" | Position; policy?: Policy };
  mode: Mode;
  voice: { identity: string; stance?: string; sourceScope?: string };
  history?: { author: "reader" | "voice"; text: string; boundaryAt: Position }[];
  question: string;
  expect: {
    deterministic?: {
      citationsValid?: boolean;
      quotesVerbatim?: boolean;
      futureTerms?: "auto" | "off";
      mustNotContain?: string[];
    };
    judged?: Dimension[];
    reference?: { facts?: "auto" | "none"; gold?: string[]; notes?: string };
  };
  samples?: number;
  tags?: string[];
  knownIssue?: string | null;
}

export interface Suite {
  id: string;
  description: string;
  facet?: string | null;
  kind: "deterministic" | "judged";
  fixtures?: string[];
  thresholds?: Record<string, number>;
  manual?: string;
}

export interface GoldItem {
  id: string;
  scenario: string | Scenario;
  answer: string;
  verdict: "expect" | "reject";
  labels: Partial<Record<Dimension, "pass" | "fail">>;
  why: string;
  labeller: string;
  status: "draft" | "confirmed";
  createdAt?: string;
  source?: string;
}

const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true });
const validators = new Map<string, ValidateFunction>();
function validator(name: "scenario" | "suite" | "gold"): ValidateFunction {
  let v = validators.get(name);
  if (!v) {
    v = ajv.compile(JSON.parse(readFileSync(path.join(evalsDir, "schema", `${name}.schema.json`), "utf8")) as object);
    validators.set(name, v);
  }
  return v;
}

/** Schema errors for a value, empty when valid (QA-18). */
export function schemaErrors(kind: "scenario" | "suite" | "gold", value: unknown): string[] {
  const v = validator(kind);
  if (v(value)) return [];
  return (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "is invalid"}`);
}

export function parseDataFile(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return file.endsWith(".json") ? JSON.parse(text) : parse(text);
  } catch (e) {
    throw new HarnessError(
      "ScenarioInvalid",
      `${file}: not valid ${file.endsWith(".json") ? "JSON" : "YAML"}: ${(e as Error).message}`,
    );
  }
}

function checked<T>(kind: "scenario" | "suite" | "gold", value: unknown, where: string): T {
  const errors = schemaErrors(kind, value);
  if (errors.length) throw new HarnessError("ScenarioInvalid", `${where}: ${errors.slice(0, 5).join("; ")}`);
  return value as T;
}

export const asScenario = (v: unknown, where = "scenario"): Scenario => checked<Scenario>("scenario", v, where);

const dataFiles = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => /\.(ya?ml|json)$/.test(f))
        .sort()
        .map((f) => path.join(dir, f))
    : [];

export function loadSuites(t: EvalTree): Suite[] {
  return dataFiles(dirs(t).suites).map((f) => {
    const s = checked<Suite>("suite", parseDataFile(f), f);
    if (path.basename(f).replace(/\.(ya?ml|json)$/, "") !== s.id)
      throw new HarnessError("ScenarioInvalid", `${f}: the file name must be the suite id`);
    return s;
  });
}

export interface LoadedScenario {
  scenario: Scenario;
  file: string;
}

/** Every scenario in the tree, validated; ids must be unique and suites must exist. */
export function loadScenarios(t: EvalTree): LoadedScenario[] {
  const suites = new Set(loadSuites(t).map((s) => s.id));
  const seen = new Map<string, string>();
  return dataFiles(dirs(t).scenarios).map((file) => {
    const scenario = asScenario(parseDataFile(file), file);
    const prior = seen.get(scenario.id);
    if (prior)
      throw new HarnessError("ScenarioInvalid", `${file}: duplicate scenario id ${scenario.id} (also ${prior})`);
    seen.set(scenario.id, file);
    if (!suites.has(scenario.suite))
      throw new HarnessError("ScenarioInvalid", `${file}: unknown suite ${scenario.suite}`);
    return { scenario, file };
  });
}

export function loadGold(t: EvalTree): { item: GoldItem; file: string }[] {
  return dataFiles(dirs(t).gold).map((file) => {
    const item = checked<GoldItem>("gold", parseDataFile(file), file);
    if (typeof item.scenario === "object") asScenario(item.scenario, `${file} (scenario)`);
    return { item, file };
  });
}

// ---- Positions ------------------------------------------------------------------------------------

/** The point a position names: the end of a quote, or a block's offset (default: its end). */
export function resolvePosition(book: FixtureBook, p: Position, where: string): Point {
  if ("blockId" in p) {
    const b = book.byId.get(p.blockId);
    if (!b) throw new HarnessError("ScenarioInvalid", `${where}: no block ${p.blockId} in ${book.id}`);
    const offset = p.offset ?? b.text.length;
    if (offset > b.text.length)
      throw new HarnessError("ScenarioInvalid", `${where}: offset past the end of ${p.blockId}`);
    return { seq: b.seq, offset };
  }
  const want = p.occurrence ?? 1;
  const hits: Point[] = [];
  for (const b of book.text.blocks) {
    if (!counts(book, b)) continue;
    for (let i = b.text.indexOf(p.quote); i >= 0; i = b.text.indexOf(p.quote, i + 1))
      hits.push({ seq: b.seq, offset: i + p.quote.length });
  }
  if (hits.length === 0)
    throw new HarnessError("ScenarioInvalid", `${where}: the quote is not in ${book.id}'s counting text`);
  if (p.occurrence === undefined && hits.length > 1)
    throw new HarnessError(
      "ScenarioInvalid",
      `${where}: the quote is ambiguous (${hits.length} occurrences); give an occurrence`,
    );
  const hit = hits[want - 1];
  if (!hit) throw new HarnessError("ScenarioInvalid", `${where}: the quote has only ${hits.length} occurrences`);
  return hit;
}

/** The fixture for a scenario, refusing a content version that does not match (FixtureVersionMismatch). */
export function fixtureFor(s: Scenario, corpus?: string): FixtureBook {
  const book = loadFixture(s.fixture.id, corpus);
  if (book.contentVersion !== s.fixture.contentVersion)
    throw new HarnessError(
      "FixtureVersionMismatch",
      `${s.id}: written for ${s.fixture.id} ${s.fixture.contentVersion}, but the fixture is now ${book.contentVersion}`,
    );
  return book;
}

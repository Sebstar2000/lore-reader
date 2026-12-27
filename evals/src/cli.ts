// SPDX-License-Identifier: AGPL-3.0-only
// The eval harness command line (quality-and-evals §6.2). Run from the repository root:
//   pnpm evals run [--mode dry-run|replay|record|live] [--profile <name>] [--suite|--scenario|--tag|--fixture <x>]
//                  [--samples <n>] [--budget <usd> --max-calls <n>] [--corpus <dir>] [--summary <file>]
//   pnpm evals compare --report <report.json> [--baseline <file>]
//   pnpm evals calibrate [--mode replay|record|live] [--profile <name>] [--budget <usd> --max-calls <n>]
//   pnpm evals baseline --report <report.json> [--write]
//   pnpm evals snapshot [--update]
//   pnpm evals retrieval [--update]   whether answering passages reach the model; --update embeds new texts locally
//   pnpm evals context --scenario <id> [--question <q>] [--position <blockId[:offset]>] [--boundary-mode <m>]
//                      [--voice <identity>] [--dump] [--save <file>] [--diff <file>]
//   pnpm evals extraction --fixture <id> [--facet <f>] [--mode dry-run|record|replay] [--profile <name>]
//                         [--budget <usd> --max-calls <n>]
//   pnpm evals tune [--port <n>] [--corpus <dir>]
//   pnpm evals corpus-init <dir>
//   pnpm evals generate-synthetic --seed <n> --shape <name> --out <dir>
// The default mode is a dry run, which makes no model calls. Live modes need a budget, a call cap and
// the provider variables the profile names, and are refused in CI outside the manual live job.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { baselineFrom, compare, loadBaselines, summariseComparison, type BaselineSummary } from "./baseline.ts";
import { calibrate } from "./calibrate.ts";
import { corpusTree, initCorpus } from "./corpus.ts";
import { isHarnessError } from "./errors.ts";
import { assertWritable, dirs, repoTree, type EvalTree } from "./paths.ts";
import { summarise, totals, type RunReport } from "./report.ts";
import { readReport, run } from "./run.ts";
import { loadProfiles, type RunMode } from "./runtime.ts";
import { checkSnapshots } from "./snapshot.ts";
import { measureExtraction, summariseExtraction, type ExtractionMode } from "./extraction.ts";
import { contextTool } from "./context-tool.ts";
import { generateSyntheticBook, SHAPES, type ShapeName } from "./synthetic/generate.ts";
import { startTuner } from "./tune/server.ts";
import { readFileSync } from "node:fs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    mode: { type: "string" },
    profile: { type: "string" },
    suite: { type: "string" },
    scenario: { type: "string" },
    tag: { type: "string" },
    fixture: { type: "string" },
    facet: { type: "string" },
    samples: { type: "string" },
    budget: { type: "string" },
    "max-calls": { type: "string" },
    corpus: { type: "string" },
    summary: { type: "string" },
    report: { type: "string" },
    baseline: { type: "string" },
    write: { type: "boolean" },
    update: { type: "boolean" },
    port: { type: "string" },
    seed: { type: "string" },
    shape: { type: "string" },
    out: { type: "string" },
    question: { type: "string" },
    position: { type: "string" },
    "boundary-mode": { type: "string" },
    voice: { type: "string" },
    dump: { type: "boolean" },
    save: { type: "string" },
    diff: { type: "string" },
  },
});

const num = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v));
const tree = (): EvalTree => (values.corpus ? corpusTree(values.corpus) : repoTree);
const profile = (fallback: string) => {
  const name = values.profile ?? fallback;
  const p = loadProfiles().get(name);
  if (!p) throw new Error(`no binding profile "${name}"`);
  return p;
};
const emit = (text: string): void => {
  console.log(text);
  const file = values.summary ?? process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, text + "\n");
};

async function main(): Promise<number> {
  const cmd = positionals[0];
  switch (cmd) {
    case "run": {
      const mode = (values.mode ?? "dry-run") as RunMode;
      if (!["dry-run", "replay", "record", "live"].includes(mode)) throw new Error(`unknown mode ${mode}`);
      const t = tree();
      const baselines = loadBaselines(t);
      let report: RunReport;
      try {
        report = await run({
          tree: t,
          mode,
          profile: profile("scripted"),
          filter: {
            ...(values.suite ? { suite: values.suite } : {}),
            ...(values.scenario ? { scenario: values.scenario } : {}),
            ...(values.tag ? { tag: values.tag } : {}),
            ...(values.fixture ? { fixture: values.fixture } : {}),
          },
          ...(values.samples ? { samples: Number(values.samples) } : {}),
          ...(values.budget ? { budget: Number(values.budget) } : {}),
          ...(values["max-calls"] ? { maxCalls: Number(values["max-calls"]) } : {}),
          ...(values.corpus ? { corpus: path.resolve(values.corpus) } : {}),
          baselines,
        });
      } catch (e) {
        const partial = (e as { report?: RunReport }).report;
        if (partial) emit(summarise(partial));
        throw e;
      }
      emit(summarise(report));
      for (const b of baselines.values())
        if (report.scenarios.some((s) => s.suite === b.suite)) emit(summariseComparison(compare(report, b)));
      console.error(`report: ${path.join(dirs(t).runs, report.runId, "report.json")}`);
      const t2 = totals(report);
      // Misses are reported, not failed (QA-35); failures and errors fail the command.
      return t2.fail + t2.error > 0 ? 1 : 0;
    }
    case "compare": {
      if (!values.report) throw new Error("--report is required");
      const report = readReport(values.report);
      const baselines: BaselineSummary[] = values.baseline
        ? [JSON.parse(readFileSync(values.baseline, "utf8")) as BaselineSummary]
        : [...loadBaselines(tree()).values()];
      for (const b of baselines) emit(summariseComparison(compare(report, b)));
      return 0;
    }
    case "calibrate": {
      const mode = (values.mode ?? "replay") as "replay" | "record" | "live";
      const c = await calibrate({
        tree: tree(),
        mode,
        profile: profile("scripted"),
        ...(values.budget ? { budget: Number(values.budget) } : {}),
        ...(values["max-calls"] ? { maxCalls: Number(values["max-calls"]) } : {}),
        ...(values.corpus ? { corpus: path.resolve(values.corpus) } : {}),
      });
      emit(
        [
          "### Judge calibration against the gold set",
          "",
          ...Object.entries(c.agreement).map(([d, a]) => `- ${d}: ${Math.round(a * 100)}% agreement`),
          `- ${c.confirmed} confirmed items, ${c.items.length} labels graded, ${c.items.filter((i) => i.judge === "miss").length} cassette misses, ${c.drafts} draft items not counted`,
          c.belowGate.length ? `- **Below the 85% gate**: ${c.belowGate.join(", ")}` : "",
        ].join("\n"),
      );
      // QO3: a judge below 85% agreement on a labelled binary dimension cannot gate.
      return c.belowGate.length ? 1 : 0;
    }
    case "baseline": {
      if (!values.report) throw new Error("--report is required");
      const t = tree();
      for (const b of baselineFrom(readReport(values.report))) {
        const file = path.join(dirs(t).baselines, `${b.suite}.json`);
        if (values.write) {
          assertWritable(t, file);
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, JSON.stringify(b, null, 2) + "\n");
          console.log(`wrote ${file}`);
        } else console.log(JSON.stringify(b, null, 2));
      }
      return 0;
    }
    case "context": {
      if (!values.scenario) throw new Error("context needs --scenario <id>");
      const r = await contextTool({
        tree: tree(),
        ...(values.corpus ? { corpus: values.corpus } : {}),
        scenario: values.scenario,
        ...(values.question ? { question: values.question } : {}),
        ...(values.position ? { position: values.position } : {}),
        ...(values["boundary-mode"] ? { mode: values["boundary-mode"] } : {}),
        ...(values.voice ? { voice: values.voice } : {}),
        ...(values.dump ? { dump: true } : {}),
        ...(values.save ? { save: values.save } : {}),
        ...(values.diff ? { diff: values.diff } : {}),
      });
      console.log(r.out);
      return r.changed ? 1 : 0;
    }
    case "retrieval": {
      const { measureRetrieval, summariseRetrieval } = await import("./retrieval.ts");
      emit(summariseRetrieval(await measureRetrieval({ embed: values.update === true })));
      return 0;
    }
    case "snapshot": {
      const d = await checkSnapshots(repoTree, values.update === true);
      const any = d.changed.length + d.missing.length + d.stale.length;
      console.log(
        any
          ? `${values.update ? "updated" : "out of date"}: ${[...d.changed, ...d.missing.map((x) => `${x} (new)`), ...d.stale.map((x) => `${x} (stale)`)].join(", ")}`
          : "context snapshots are up to date",
      );
      return any && !values.update ? 1 : 0;
    }
    case "extraction": {
      if (!values.fixture) throw new Error("extraction needs --fixture <id>");
      const mode = (values.mode ?? "dry-run") as ExtractionMode;
      if (!["dry-run", "record", "replay"].includes(mode)) throw new Error(`no extraction mode ${mode}`);
      const r = await measureExtraction({
        fixture: values.fixture,
        ...(values.facet ? { facet: values.facet } : {}),
        mode,
        profile: profile("extraction-estimate"),
        ...(num(values.budget) !== undefined ? { budget: num(values.budget)! } : {}),
        ...(num(values["max-calls"]) !== undefined ? { maxCalls: num(values["max-calls"])! } : {}),
      });
      emit(summariseExtraction(r));
      return r.actual.state === "succeeded" ? 0 : 1;
    }
    case "tune": {
      const t = tree();
      const tuner = await startTuner({
        tree: t,
        ...(values.corpus ? { corpus: path.resolve(values.corpus) } : {}),
        port: num(values.port) ?? 4317,
      });
      console.log(`prompt-tuning environment: ${tuner.url}`);
      console.log("Live runs spend money: each one asks for a budget and a call cap. Press Ctrl+C to stop.");
      await new Promise(() => {});
      return 0;
    }
    case "corpus-init": {
      const dir = positionals[1];
      if (!dir) throw new Error("usage: corpus-init <dir>");
      const t = initCorpus(dir);
      console.log(
        `local corpus ready: put books in ${path.join(path.resolve(dir), "books")}/<id>/ and scenarios in ${dirs(t).scenarios}`,
      );
      return 0;
    }
    case "generate-synthetic": {
      const shape = values.shape as ShapeName | undefined;
      if (!values.seed || !shape || !(shape in SHAPES) || !values.out)
        throw new Error(
          `usage: generate-synthetic --seed <int> --shape <${Object.keys(SHAPES).join("|")}> --out <dir>`,
        );
      const book = generateSyntheticBook(Number(values.seed), SHAPES[shape]);
      mkdirSync(values.out, { recursive: true });
      writeFileSync(path.join(values.out, "canonical.json"), `${JSON.stringify(book.canonical, null, 2)}\n`);
      writeFileSync(path.join(values.out, "truth.json"), `${JSON.stringify(book.truth, null, 2)}\n`);
      console.log(`wrote ${book.canonical.blocks.length} blocks to ${values.out}`);
      return 0;
    }
    default:
      console.error(
        "usage: evals <run|compare|calibrate|baseline|snapshot|tune|corpus-init|generate-synthetic> [options]",
      );
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(isHarnessError(e) ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));
    process.exit(isHarnessError(e) ? 3 : 1);
  },
);

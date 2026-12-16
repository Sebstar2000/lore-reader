// SPDX-License-Identifier: AGPL-3.0-only
// The eval harness's programmatic entry points. The command line is src/cli.ts.
export const packageName = "@lore/evals";
export { run, prepare, type RunOptions } from "./run.ts";
export { calibrate } from "./calibrate.ts";
export { baselineFrom, compare, loadBaselines, type BaselineSummary } from "./baseline.ts";
export { checkSnapshots, snapshotOf } from "./snapshot.ts";
export { loadScenarios, loadSuites, loadGold, type Scenario, type Suite, type GoldItem } from "./scenario.ts";
export { loadFixture, type FixtureBook } from "./fixtures.ts";
export { deterministicChecks } from "./checks/index.ts";
export { screen, futureTerms, termIndex } from "./checks/terms.ts";
export { checkQuote, checkQuotes } from "./checks/quotes.ts";
export { startTuner } from "./tune/server.ts";
export { HarnessError } from "./errors.ts";

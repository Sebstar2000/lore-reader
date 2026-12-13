// SPDX-License-Identifier: AGPL-3.0-only
// Test harness (QA-3, QA-7). Every test that touches storage gets its own data directory in the system
// temp directory, migrated with the real migrations; the harness refuses any path outside it. Clocks and
// ids are injected: ids come from a seed that is printed when a test fails.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFailed } from "vitest";
import { startApp, type App, type AppOptions } from "../app.ts";
import { loadConfig, type Config } from "../config/load.ts";
import { fixedClock, seededIds, type Ids } from "../determinism.ts";
import { openInstance, type Instance } from "../instance.ts";
import { createLogger, type Logger, type ProblemSink } from "../log/logger.ts";

const tempRoot = realpathSync(tmpdir());

/** Throws unless `p` is inside the system temp directory. */
export function assertTemp(p: string): void {
  const resolved = path.resolve(p);
  if (!resolved.startsWith(tempRoot + path.sep)) {
    throw new Error(`test harness: refusing data path outside the temp directory: ${resolved}`);
  }
}

export function tempDir(prefix = "lore-test-"): string {
  const dir = mkdtempSync(path.join(tempRoot, prefix));
  assertTemp(dir);
  return dir;
}

export function removeTemp(dir: string): void {
  assertTemp(dir);
  rmSync(dir, { recursive: true, force: true });
}

/** A seed from TEST_SEED or a fresh one; printed if the current test fails. */
export function testSeed(): number {
  const fromEnv = process.env["TEST_SEED"];
  const seed = fromEnv !== undefined ? Number(fromEnv) : Math.floor(Math.random() * 2 ** 31);
  try {
    onTestFailed(() => {
      console.error(`test failed with TEST_SEED=${seed}`);
    });
  } catch {
    // Outside a test.
  }
  return seed;
}

export function testConfig(dataDir: string, env: Record<string, string> = {}): Config {
  assertTemp(dataDir);
  const { config, problems } = loadConfig({
    LORE_PUBLIC_URL: "http://localhost:3000",
    LORE_PATHS__DATA: dataDir,
    LORE_SERVER__HOST: "127.0.0.1",
    LORE_SERVER__PORT: "0",
    ...env,
  });
  if (!config) throw new Error(problems.map((p) => p.message).join("; "));
  assertTemp(config.paths.data);
  assertTemp(config.paths.backups);
  return config;
}

export interface CapturedLog {
  log: Logger;
  lines: string[];
  sink: { current: ProblemSink | undefined };
}

export function captureLog(): CapturedLog {
  const lines: string[] = [];
  const sink: CapturedLog["sink"] = { current: undefined };
  const log = createLogger({
    level: "debug",
    clock: fixedClock("2026-01-01T00:00:00Z"),
    write: (l) => lines.push(l),
    sink: () => sink.current,
  });
  return { log, lines, sink };
}

export interface TestEnv {
  dir: string;
  config: Config;
  clock: ReturnType<typeof fixedClock>;
  ids: Ids;
  logs: CapturedLog;
  cleanup(): void;
}

export function testEnv(env: Record<string, string> = {}, start = "2026-03-02T10:00:00Z"): TestEnv {
  const dir = tempDir();
  return {
    dir,
    config: testConfig(dir, env),
    clock: fixedClock(start),
    ids: seededIds(testSeed()),
    logs: captureLog(),
    cleanup: () => removeTemp(dir),
  };
}

export function openTestInstance(
  t: TestEnv,
  extra: Partial<Parameters<typeof openInstance>[0]> = {},
): Promise<Instance> {
  return openInstance({
    config: t.config,
    clock: t.clock,
    ids: t.ids,
    log: t.logs.log,
    attachSink: (s) => (t.logs.sink.current = s),
    ...extra,
  });
}

export function startTestApp(t: TestEnv, extra: Partial<AppOptions> = {}): Promise<App> {
  return startApp({
    config: t.config,
    clock: t.clock,
    ids: t.ids,
    log: t.logs.log,
    attachSink: (s) => (t.logs.sink.current = s),
    scheduler: false,
    mountinfo: "",
    ...extra,
  });
}

/** Every table's schema and rows, in a stable order: two databases with equal dumps hold equal data. */
export function dumpDatabase(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return dump(db);
  } finally {
    db.close();
  }
}

export function dump(db: DatabaseSync): string {
  const out: string[] = [];
  const objects = db
    .prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`)
    .all() as { type: string; name: string; sql: string | null }[];
  for (const o of objects) {
    out.push(`${o.type} ${o.name}: ${o.sql ?? ""}`);
    if (o.type === "table") {
      for (const row of db.prepare(`SELECT * FROM "${o.name}" ORDER BY rowid`).all()) out.push(JSON.stringify(row));
    }
  }
  return out.join("\n");
}

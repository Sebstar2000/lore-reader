// SPDX-License-Identifier: AGPL-3.0-only
// Test harness (QA-3, QA-7). Every test that touches storage gets its own data directory in the system
// temp directory, migrated with the real migrations; the harness refuses any path outside it. Clocks and
// ids are injected: ids come from a seed that is printed when a test fails.
import { existsSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFailed } from "vitest";
import { startApp, type App, type AppOptions } from "../app.ts";
import { loadConfig, type Config } from "../config/load.ts";
import type { Accounts } from "../accounts/service.ts";
import { insertUser, type Role } from "../accounts/users.ts";
import { hashPassword } from "../auth/passwords.ts";
import { transaction } from "../db/database.ts";
import { fixedClock, seededIds, type Clock, type Ids } from "../determinism.ts";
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
    // Books stay readable unless a test asks for the searchable tier, so imports elsewhere do not
    // start the embedding model.
    LORE_INGESTION__AUTO_TIER: "readable",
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

/** The test instance's public origin, which unsafe requests must send as `Origin` (SRV-27). */
export const testOrigin = "http://localhost:3000";

/** A password that passes the policy, used for every seeded test user. */
export const testPassword = "correct horse battery staple";

let testHash: Promise<string> | undefined;

/** Create a user directly (tests). Returns the user id. */
export async function seedUser(
  db: DatabaseSync,
  t: { clock: Clock; ids: Ids },
  username: string,
  role: Role = "member",
  email?: string,
): Promise<string> {
  const hash = await (testHash ??= hashPassword(testPassword));
  return transaction(db, () =>
    insertUser(db, t, { username, email: email ?? null, role, passwordHash: hash, createdBy: null }),
  );
}

/** Mark first-run setup complete by seeding an admin called `admin`. */
export async function completeTestSetup(db: DatabaseSync, t: { clock: Clock; ids: Ids }): Promise<string> {
  const id = await seedUser(db, t, "admin", "admin");
  db.prepare(`UPDATE setup_state SET completed_at = ?, token_hash = NULL`).run(t.clock.now().toISOString());
  return id;
}

/**
 * Send one request exactly as written (fetch tidies addresses and refuses odd methods). Resolves with the raw
 * answer, or "" when the server just closed the connection.
 */
export function rawRequest(port: number, start: string, headers: string[] = [], body = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "";
    const socket = connect(port, "127.0.0.1", () =>
      socket.write([start, "Host: localhost", "Connection: close", ...headers, "", body].join("\r\n"), "latin1"),
    );
    socket.on("data", (d) => (out += d.toString("latin1")));
    socket.on("close", () => resolve(out));
    socket.on("error", reject);
  });
}

/** Headers for requests as the given user: a fresh cookie session plus the instance's Origin. */
/** Ask for a file many times and leave at once each time, before, while and after the server opens it. */
export async function askAndLeave(port: number, target: string, headers: string[] = [], times = 120): Promise<void> {
  for (let i = 0; i < times; i++)
    await new Promise<void>((resolve) => {
      const s = connect(port, "127.0.0.1", () => {
        s.write([`GET ${target} HTTP/1.1`, "Host: x", ...headers, "", ""].join("\r\n"));
        setTimeout(() => s.destroy(), i % 4);
      });
      s.on("error", () => undefined);
      s.on("close", () => resolve());
    });
}

/** Whether this system can say which files the process has open (`openFiles`). */
export const listsOpenFiles = existsSync("/proc/self/fd");

/** The files under `dir` that this process has open. */
export function openFiles(dir: string): string[] {
  return readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const file = readlinkSync(`/proc/self/fd/${fd}`);
      return file.startsWith(realpathSync(dir)) ? [file] : [];
    } catch {
      return []; // Closed since it was listed.
    }
  });
}

export function cookieFor(app: App, userId: string): Record<string, string> {
  const { token } = app.accounts.sessions.create(userId, "cookie");
  return { cookie: `${app.accounts.sessions.cookieName}=${token}`, origin: testOrigin };
}

/**
 * Start a test app. By default first-run setup is complete (an admin called `admin` exists); pass
 * `{ setup: "pending" }` to test setup itself.
 */
export function startTestApp(
  t: TestEnv,
  extra: Partial<AppOptions> & { setup?: "complete" | "pending" } = {},
): Promise<App> {
  const { setup = "complete", beforeServe, ...rest } = extra;
  return startApp({
    config: t.config,
    clock: t.clock,
    ids: t.ids,
    log: t.logs.log,
    attachSink: (s) => (t.logs.sink.current = s),
    scheduler: false,
    mountinfo: "",
    webDir: null,
    ...rest,
    beforeServe: async (instance: Instance, accounts: Accounts) => {
      if (setup === "complete" && !accounts.setupComplete()) await completeTestSetup(instance.db, t);
      await beforeServe?.(instance, accounts);
    },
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

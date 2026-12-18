// SPDX-License-Identifier: AGPL-3.0-only
// Opening an instance: validate config, take the database lock, back up and migrate, wire services.
// Used by the server and by every CLI command, so they share one boot path.
import type { DatabaseSync } from "node:sqlite";
import { BackupService } from "./backups/service.ts";
import { type Config, type ConfigProblem, formatProblem } from "./config/load.ts";
import { validateConfig, validateInstanceKey } from "./config/validate.ts";
import { openDatabase, tableExists } from "./db/database.ts";
import { migrate, type Migration, type MigrateResult } from "./db/migrations.ts";
import { migrations as allMigrations } from "./db/migrations/index.ts";
import type { Clock, Ids } from "./determinism.ts";
import { ErrorStore } from "./log/error-store.ts";
import type { Logger, ProblemSink } from "./log/logger.ts";
import { loadOrCreateInstanceKey, markForReentry, readInstanceKey, SecretStore } from "./secrets/store.ts";
import { Settings } from "./settings.ts";
import { libraryDataFiles } from "./library/files.ts";
import { serverVersion } from "./version.ts";

export class BootError extends Error {
  readonly problems: ConfigProblem[];

  constructor(problems: ConfigProblem[]) {
    super(problems.map(formatProblem).join("\n"));
    this.problems = problems;
    this.name = "BootError";
  }
}

export interface Instance {
  config: Config;
  db: DatabaseSync;
  settings: Settings;
  backups: BackupService;
  errors: ErrorStore;
  secrets: SecretStore;
  /** Secrets marked for re-entry while opening (only when `restoring`). */
  secretsMarkedForReentry: number;
  /** This open generated a new instance key file (first run, or a restore without the key). */
  instanceKeyCreated: boolean;
  migration: MigrateResult;
  schemaVersion: number;
  instanceId: string;
  close(): void;
}

export interface OpenInstanceOptions {
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  /** Override for tests (QA-3: tests use the real migrations unless they test the runner itself). */
  migrations?: readonly Migration[];
  /** Connects the logger's warnings and errors to the error store once it exists. */
  attachSink?: (sink: ProblemSink) => void;
  /** Opening a just-restored database: secrets under another instance key are marked for re-entry (SRV-51). */
  restoring?: boolean;
}

export async function openInstance(opts: OpenInstanceOptions): Promise<Instance> {
  const { config, clock, ids, log } = opts;
  const problems = validateConfig(config);
  if (problems.length > 0) throw new BootError(problems);

  const { db, created } = openDatabase(config.paths.database);
  let settings: Settings | undefined;
  let schema = 0;
  let instanceId: string | null = null;
  try {
    const backups = new BackupService({
      db,
      config,
      clock,
      ids,
      log,
      settings: () => settings,
      appVersion: serverVersion,
      schemaVersion: () => schema,
      instanceId: () => instanceId,
      dataFiles: (copy) => (tableExists(copy, "content_versions") ? libraryDataFiles(copy) : []),
    });
    await backups.cleanPartials();
    if (tableExists(db, "instance")) {
      instanceId = (db.prepare(`SELECT id FROM instance`).get() as { id: string } | undefined)?.id ?? null;
    }
    const list = opts.migrations ?? allMigrations;
    const migration = await migrate(db, {
      migrations: list,
      ctx: { clock, ids },
      appVersion: serverVersion,
      fresh: created,
      backup: (from) => {
        schema = from;
        return backups.backupNow("pre-migration", `before migrating schema ${from} to ${list.length}`);
      },
    });
    schema = migration.to;
    for (const m of migration.applied) {
      if (m.releaseNote) log.warn(`migration ${m.version} (${m.name}): ${m.releaseNote}`, { code: "migration.note" });
    }
    if (migration.applied.length > 0) {
      log.info("database migrated", {
        from: migration.from,
        to: migration.to,
        ...(migration.backupId ? { backupId: migration.backupId } : {}),
      });
    }
    instanceId = (db.prepare(`SELECT id FROM instance`).get() as { id: string }).id;
    settings = new Settings(db, clock);
    const errors = new ErrorStore(db, clock);
    opts.attachSink?.((level, msg, fields) => errors.record(level, msg, fields));

    // The instance key (SRV-71): generated at first run; must be present while usable secrets exist.
    const keyFile = config.paths.instanceKeyFile;
    const marked = opts.restoring ? markForReentry(db, readInstanceKey(keyFile)) : 0;
    if (marked > 0) log.warn(`${marked} stored secrets must be entered again`, { code: "secrets.needs-reentry" });
    const key = loadOrCreateInstanceKey(db, keyFile);
    if (!key) {
      const keyProblems = validateInstanceKey(config, true);
      throw new BootError(keyProblems);
    }
    const secrets = new SecretStore(db, key, clock, ids);

    const id = instanceId;
    const s = settings;
    return {
      config,
      db,
      settings: s,
      backups,
      errors,
      secrets,
      secretsMarkedForReentry: marked,
      instanceKeyCreated: key.created === true,
      migration,
      schemaVersion: schema,
      instanceId: id,
      close: () => {
        backups.stopScheduler();
        if (db.isOpen) db.close();
      },
    };
  } catch (e) {
    if (db.isOpen) db.close();
    throw e;
  }
}

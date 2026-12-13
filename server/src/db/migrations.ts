// SPDX-License-Identifier: AGPL-3.0-only
// Forward-only, numbered migrations (SRV-29, SRV-30, SRV-I5).
//
// On boot with an older schema the server takes a pre-migration backup, then applies every pending
// migration inside one transaction (a savepoint each), so a failure anywhere leaves the database
// exactly as it was, which is the backup's state. With a newer schema it refuses to start.
// Migrations get only the database and the injected clock and ids: no network, no providers (SRV-31).
import type { DatabaseSync } from "node:sqlite";
import type { Clock, Ids } from "../determinism.ts";

export interface MigrationContext {
  clock: Clock;
  ids: Ids;
}

export interface Migration {
  version: number;
  name: string;
  up(db: DatabaseSync, ctx: MigrationContext): void;
  /** For release notes (SRV-32): set when the migration may take long or needs admin action. */
  releaseNote?: string;
}

export class SchemaTooNewError extends Error {
  readonly found: number;
  readonly supported: number;

  constructor(found: number, supported: number) {
    super(
      `the database schema version ${found} is newer than this server supports (${supported}). ` +
        `Run the version that wrote it, or restore a backup taken by this version (see "lore restore").`,
    );
    this.name = "SchemaTooNewError";
    this.found = found;
    this.supported = supported;
  }
}

export class MigrationFailedError extends Error {
  readonly migration: Migration;
  readonly backupId: string | undefined;

  constructor(migration: Migration, backupId: string | undefined, cause: unknown) {
    super(
      `migration ${migration.version} (${migration.name}) failed: ${(cause as Error).message}. ` +
        `The database was left unchanged` +
        (backupId ? `, which is the state of backup ${backupId}.` : "."),
      { cause },
    );
    this.name = "MigrationFailedError";
    this.migration = migration;
    this.backupId = backupId;
  }
}

export function checkMigrationList(migrations: readonly Migration[]): void {
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`migration ${m.name} has version ${m.version}, expected ${i + 1}`);
    if (!/^[a-z0-9-]+$/.test(m.name)) throw new Error(`migration name "${m.name}" must be kebab-case`);
  });
}

function ensureLedger(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    app_version TEXT NOT NULL
  ) STRICT`);
}

export function schemaVersion(db: DatabaseSync): number {
  ensureLedger(db);
  const row = db.prepare(`SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations`).get() as { v: number };
  return row.v;
}

export interface MigrateOptions {
  migrations: readonly Migration[];
  ctx: MigrationContext;
  appVersion: string;
  /** Called before any migration runs on an existing database; must return the backup id or throw. */
  backup: (fromVersion: number) => Promise<string>;
  /** The database had no schema before this boot, so there is nothing to back up. */
  fresh: boolean;
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: Migration[];
  backupId: string | undefined;
}

export async function migrate(db: DatabaseSync, opts: MigrateOptions): Promise<MigrateResult> {
  checkMigrationList(opts.migrations);
  const latest = opts.migrations.length;
  const from = schemaVersion(db);
  if (from > latest) throw new SchemaTooNewError(from, latest);
  const pending = opts.migrations.slice(from);
  if (pending.length === 0) return { from, to: from, applied: [], backupId: undefined };

  // A backup precedes every migration of existing data (RL6). If it fails, nothing runs.
  const backupId = opts.fresh && from === 0 ? undefined : await opts.backup(from);

  const record = db.prepare(
    `INSERT INTO schema_migrations (version, name, applied_at, app_version) VALUES (?, ?, ?, ?)`,
  );
  db.exec("BEGIN IMMEDIATE");
  let current: Migration | undefined;
  try {
    for (const m of pending) {
      current = m;
      db.exec(`SAVEPOINT m${m.version}`);
      m.up(db, opts.ctx);
      record.run(m.version, m.name, opts.ctx.clock.now().toISOString(), opts.appVersion);
      db.exec(`RELEASE m${m.version}`);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw new MigrationFailedError(current!, backupId, e);
  }
  return { from, to: latest, applied: pending, backupId };
}

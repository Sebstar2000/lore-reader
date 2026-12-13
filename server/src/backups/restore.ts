// SPDX-License-Identifier: AGPL-3.0-only
// Restore (SRV-51): one command, run with the server stopped.
//  1. Find the backup and verify every hash in its manifest, and the database's integrity.
//  2. Refuse a backup whose schema is newer than this server.
//  3. Take the database lock (fails while the server runs) and back up the current state.
//  4. Replace the database and config file with the backup's.
//  5. Open the instance normally, which migrates if the backup is older (with its own backup first).
//  6. If stored secrets exist and the instance key is absent or different, mark them for re-entry.
import { existsSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Config } from "../config/load.ts";
import { checkpoint, DatabaseLockedError, openDatabase, tableExists } from "../db/database.ts";
import type { Migration } from "../db/migrations.ts";
import { migrations as allMigrations } from "../db/migrations/index.ts";
import type { Clock, Ids } from "../determinism.ts";
import { openInstance } from "../instance.ts";
import type { Logger } from "../log/logger.ts";
import { databaseFileName, readManifest, sha256File, type BackupManifest, BackupService } from "./service.ts";
import { serverVersion } from "../version.ts";

export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestoreError";
  }
}

export interface RestoreOptions {
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  /** A backup id in the backup directory, or a path to a backup directory. */
  backup: string;
  migrations?: readonly Migration[];
}

export interface RestoreResult {
  restored: BackupManifest;
  /** The backup of the state that was replaced, if there was one. */
  safetyBackupId: string | undefined;
  /** Where an unreadable current database was moved, if it was. */
  movedAside: string | undefined;
  schemaVersion: number;
  secretsNeedReentry: boolean;
}

export function resolveBackupDir(config: Config, ref: string): string {
  if (ref.includes("/") || ref.includes(path.sep)) return path.resolve(ref);
  return path.join(config.paths.backups, ref);
}

/** Verify a backup's files against its manifest and check the database's integrity. */
export async function verifyBackup(dir: string, supportedSchema: number): Promise<BackupManifest> {
  if (!existsSync(dir)) throw new RestoreError(`no backup at ${dir}`);
  let manifest: BackupManifest;
  try {
    manifest = await readManifest(dir);
  } catch (e) {
    throw new RestoreError(`cannot read the manifest in ${dir}: ${(e as Error).message}`);
  }
  if (manifest.schemaVersion > supportedSchema) {
    throw new RestoreError(
      `backup ${manifest.id} has schema version ${manifest.schemaVersion}, newer than this server supports (${supportedSchema}); restore it with version ${manifest.appVersion} or later`,
    );
  }
  for (const f of manifest.files) {
    const abs = path.join(dir, f.path);
    if (!existsSync(abs)) throw new RestoreError(`backup ${manifest.id} is missing ${f.path}`);
    if ((await sha256File(abs)) !== f.sha256)
      throw new RestoreError(`backup ${manifest.id}: ${f.path} fails its hash check`);
  }
  const db = new DatabaseSync(path.join(dir, databaseFileName), { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    if (rows.length !== 1 || rows[0]!.integrity_check !== "ok") {
      throw new RestoreError(`backup ${manifest.id}: the database fails its integrity check`);
    }
  } finally {
    db.close();
  }
  return manifest;
}

export async function restore(opts: RestoreOptions): Promise<RestoreResult> {
  const { config, clock, ids, log } = opts;
  const migrationList = opts.migrations ?? allMigrations;
  const dir = resolveBackupDir(config, opts.backup);
  const manifest = await verifyBackup(dir, migrationList.length);
  for (const f of manifest.dataFiles) {
    const abs = path.join(config.paths.data, f.path);
    if (!existsSync(abs))
      throw new RestoreError(`data file ${f.path}, which backup ${manifest.id} relies on, is missing`);
    if ((await sha256File(abs)) !== f.sha256) throw new RestoreError(`data file ${f.path} fails its hash check`);
  }

  // Take the lock and back up what is there now. openDatabase throws if the server is running. A current
  // database that will not open, or fails its quick check, is the usual reason to restore: it is moved
  // aside (kept, never deleted) and the restore goes on.
  const target = config.paths.database;
  let safetyBackupId: string | undefined;
  let corrupt = false;
  if (existsSync(target)) {
    let opened: DatabaseSync | undefined;
    try {
      opened = openDatabase(target).db;
    } catch (e) {
      if (e instanceof DatabaseLockedError) throw e;
      corrupt = true;
      log.error("the current database does not open; moving it aside", {
        code: "restore.corrupt-database",
        error: (e as Error).message,
      });
    }
    if (opened) {
      const db = opened;
      try {
        let healthy = false;
        try {
          const rows = db.prepare("PRAGMA quick_check").all() as { quick_check: string }[];
          healthy = rows.length === 1 && rows[0]!.quick_check === "ok";
        } catch {
          healthy = false;
        }
        if (!healthy) {
          corrupt = true;
          log.error("the current database fails its integrity check; moving it aside", {
            code: "restore.corrupt-database",
          });
        } else {
          const schema = tableExists(db, "schema_migrations")
            ? (db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number }).v
            : 0;
          const instanceId = tableExists(db, "instance")
            ? ((db.prepare("SELECT id FROM instance").get() as { id: string } | undefined)?.id ?? null)
            : null;
          const backups = new BackupService({
            db,
            config,
            clock,
            ids,
            log,
            settings: () => undefined,
            appVersion: serverVersion,
            schemaVersion: () => schema,
            instanceId: () => instanceId,
          });
          // If this backup fails, nothing is replaced (RL6).
          safetyBackupId = await backups.backupNow("pre-destructive", `before restoring ${manifest.id}`);
          checkpoint(db);
        }
      } finally {
        db.close();
      }
    }
  }

  // Swap the database in: copy the backup beside it, rename the current files aside, rename the copy in.
  const stamp = clock
    .now()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const aside = `${target}.${corrupt ? "corrupt" : "replaced"}-${stamp}`;
  const staging = target + ".restoring";
  await copyFile(path.join(dir, databaseFileName), staging);
  const moved: string[] = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(target + suffix)) {
      await rename(target + suffix, aside + suffix);
      moved.push(aside + suffix);
    }
  }
  await rename(staging, target);
  if (corrupt) {
    log.warn("the unreadable database was kept for inspection", { path: aside });
  } else {
    // The replaced state is in the safety backup.
    for (const f of moved) await rm(f, { force: true });
  }
  if (manifest.files.some((f) => f.path === "config/lore.toml")) {
    await mkdir(path.dirname(config.paths.configFile), { recursive: true });
    await copyFile(path.join(dir, "config", "lore.toml"), config.paths.configFile);
  }

  // Open normally: migrates if the backup is older, taking a pre-migration backup first.
  const instance = await openInstance({ config, clock, ids, log, migrations: migrationList });
  let secretsNeedReentry: boolean;
  try {
    secretsNeedReentry = markSecretsIfKeyDiffers(instance.db);
  } finally {
    instance.close();
  }
  log.info("restore complete", {
    backupId: manifest.id,
    ...(safetyBackupId ? { safetyBackupId } : {}),
    schemaVersion: instance.schemaVersion,
    secretsNeedReentry,
  });
  return {
    restored: manifest,
    safetyBackupId,
    movedAside: corrupt ? aside : undefined,
    schemaVersion: instance.schemaVersion,
    secretsNeedReentry,
  };
}

/**
 * Stored secrets are encrypted under the instance key, which backups never contain (SRV-O2 a). The secret
 * store (M02) records the key id with each secret; when the key file is absent or has another id, every
 * secret is marked for re-entry and everything else keeps working. Until the store exists, there is
 * nothing to mark.
 */
function markSecretsIfKeyDiffers(db: DatabaseSync): boolean {
  if (!tableExists(db, "secrets")) return false;
  throw new Error("restore: the secret store exists but secret re-entry marking is not implemented");
}

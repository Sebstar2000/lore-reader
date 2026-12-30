// SPDX-License-Identifier: AGPL-3.0-only
// Restore (SRV-51): one command, run with the server stopped.
//  1. Find the backup and verify every hash in its manifest, and the database's integrity.
//  2. Refuse a backup whose schema is newer than this server.
//  3. Take the database lock (fails while the server runs) and back up the current state.
//  4. Copy the backup's database beside the current one, and there sign everyone out and cancel open invites
//     and reset links: the backup brings back accounts as they were, so a session, link or device that was
//     ended since then must not come back to life with them.
//  5. Replace the database and config file. A restore cut short anywhere leaves the old database or the
//     prepared one in place, never one with old sign-ins.
//  6. Open the instance normally, which migrates if the backup is older (with its own backup first).
//  7. If stored secrets exist and the instance key is absent or different, mark them for re-entry.
import { existsSync } from "node:fs";
import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Config } from "../config/load.ts";
import { checkpoint, DatabaseLockedError, openDatabase, tableExists, transaction } from "../db/database.ts";
import type { Migration } from "../db/migrations.ts";
import { migrations as allMigrations } from "../db/migrations/index.ts";
import type { Clock, Ids } from "../determinism.ts";
import { openInstance } from "../instance.ts";
import { libraryDataFiles } from "../library/files.ts";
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
  /** No instance key was present, so a new one was generated: the admin keeps a copy of it. */
  instanceKeyCreated: boolean;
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
  // Without its hash there, a damaged or swapped database would pass as verified.
  if (!manifest.files.some((f) => f.path === databaseFileName))
    throw new RestoreError(`backup ${manifest.id} does not list its database`);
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

/** End every session and cancel every open invite and reset link in a database that is not in use yet. */
function withdrawSignIns(file: string, now: string): void {
  const db = new DatabaseSync(file);
  try {
    transaction(db, () => {
      if (tableExists(db, "sessions")) db.exec(`DELETE FROM sessions`);
      if (tableExists(db, "invites"))
        db.prepare(`UPDATE invites SET revoked_at = ? WHERE used_at IS NULL AND revoked_at IS NULL`).run(now);
    });
  } finally {
    db.close();
  }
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
            // Naming its book files keeps them from the garbage pass while this backup is retained. A file
            // that is already gone may be why someone restores, so it is reported and does not stop them.
            dataFiles: (copy) => {
              const names = tableExists(copy, "content_versions") ? libraryDataFiles(copy) : [];
              const missing = names.filter((f) => !existsSync(path.join(config.paths.data, f)));
              if (missing.length > 0)
                log.warn(`${missing.length} book files were already missing before this restore`, {
                  code: "restore.missing-files",
                  files: missing.slice(0, 20),
                });
              return names.filter((f) => !missing.includes(f));
            },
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

  // Prepare the backup's database beside the current one, then swap it in.
  const stamp = clock
    .now()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const aside = `${target}.corrupt-${stamp}`;
  const staging = target + ".restoring";
  for (const suffix of ["", "-wal", "-shm"]) await rm(staging + suffix, { force: true });
  await copyFile(path.join(dir, databaseFileName), staging);
  withdrawSignIns(staging, clock.now().toISOString());
  if (corrupt) {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(target + suffix)) await rename(target + suffix, aside + suffix);
    }
    log.warn("the unreadable database was kept for inspection", { path: aside });
  } else {
    // The replaced state is in the safety backup, and its write-ahead log was emptied above. One left beside
    // the new database would be read as part of it.
    for (const suffix of ["-wal", "-shm"]) await rm(target + suffix, { force: true });
  }
  // One step, so the instance is never without a database when the current one was sound.
  await rename(staging, target);
  if (manifest.files.some((f) => f.path === "config/lore.toml")) {
    await mkdir(path.dirname(config.paths.configFile), { recursive: true });
    await copyFile(path.join(dir, "config", "lore.toml"), config.paths.configFile);
  }

  // Open normally: migrates if the backup is older, taking a pre-migration backup first.
  // Secrets encrypted under another instance key (or with the key absent) are marked for re-entry (SRV-51).
  const instance = await openInstance({ config, clock, ids, log, migrations: migrationList, restoring: true });
  const secretsNeedReentry = instance.secretsMarkedForReentry > 0;
  const instanceKeyCreated = instance.instanceKeyCreated;
  instance.close();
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
    instanceKeyCreated,
  };
}

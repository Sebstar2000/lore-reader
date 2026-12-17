// SPDX-License-Identifier: AGPL-3.0-only
// Backups (SRV-48 to SRV-50, RL6, decisions SRV-O1 and SRV-O2 as adopted in D25).
//
// A backup is a directory under the backup location:
//   <id>/lore.db          consistent snapshot from SQLite's online backup API, taken while serving
//   <id>/config/lore.toml the instance config file, when there is one
//   <id>/manifest.json    format, versions, and the SHA-256 of every file it contains or relies on
// The instance key is never included (SRV-O2 a). Book and audio files are written once per content
// version and referenced by hash in `dataFiles` (SRV-O1 b); none exist before import (M04).
// The manifests are the record of backups, so a restore never forgets backups taken after it.
import { createHash, type Hash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite";
import type { Config } from "../config/load.ts";
import type { Clock, Ids } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import type { Settings } from "../settings.ts";

export const backupKinds = ["scheduled", "manual", "pre-migration", "pre-destructive"] as const;
export type BackupKind = (typeof backupKinds)[number];

export interface FileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  format: "lore-backup";
  formatVersion: "1.0.0";
  id: string;
  kind: BackupKind;
  reason: string;
  startedAt: string;
  finishedAt: string;
  appVersion: string;
  schemaVersion: number;
  instanceId: string | null;
  pinned: boolean;
  /** Files inside the backup directory. */
  files: FileEntry[];
  /** Data files under the data directory that the database refers to (content-addressed, SRV-O1 b). */
  dataFiles: FileEntry[];
}

export const databaseFileName = "lore.db";

const backupIdPattern = /^\d{8}T\d{6}Z-[a-z-]+-[0-9a-f]+$/;
export function isBackupId(id: string): boolean {
  return backupIdPattern.test(id);
}

/** The order backups are listed and paged in: newest first by start time, then by id. */
export function backupSortKey(m: BackupManifest): string {
  return `${m.startedAt}|${m.id}`;
}

/**
 * Every complete backup in `dir`, newest first. Reads only the directory: no database, no lock, so it
 * works while the server runs and never migrates anything. A directory whose name is not a backup id, or
 * whose manifest names a different id, is skipped.
 */
export async function listBackupDir(dir: string): Promise<BackupManifest[]> {
  if (!existsSync(dir)) return [];
  const out: BackupManifest[] = [];
  for (const name of await readdir(dir)) {
    if (!isBackupId(name)) continue;
    try {
      const m = await readManifest(path.join(dir, name));
      if (m.id === name) out.push(m);
    } catch {
      // Not a readable backup.
    }
  }
  return out.sort((a, b) => (backupSortKey(a) < backupSortKey(b) ? 1 : -1));
}
export const manifestFileName = "manifest.json";

export async function sha256File(file: string): Promise<string> {
  const hash: Hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function fileEntry(root: string, rel: string): Promise<FileEntry> {
  const abs = path.join(root, rel);
  return { path: rel, size: (await stat(abs)).size, sha256: await sha256File(abs) };
}

export async function readManifest(dir: string): Promise<BackupManifest> {
  const m = JSON.parse(await readFile(path.join(dir, manifestFileName), "utf8")) as BackupManifest;
  if (m.format !== "lore-backup" || !/^1\./.test(m.formatVersion)) {
    throw new Error(`${dir} is not a Lore backup this version can read`);
  }
  return m;
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = file + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n");
  await rename(tmp, file);
}

export class BackupFailedError extends Error {
  constructor(reason: string, cause: unknown) {
    super(`backup (${reason}) failed: ${(cause as Error).message}`, { cause });
    this.name = "BackupFailedError";
  }
}

export interface BackupServiceDeps {
  db: DatabaseSync;
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  settings: () => Settings | undefined;
  appVersion: string;
  schemaVersion: () => number;
  instanceId: () => string | null;
  /**
   * Data files (relative to the data directory) a database refers to. Called on the finished backup copy,
   * opened read-only, so the manifest lists exactly the files that snapshot names, never the live set.
   */
  dataFiles?: (db: DatabaseSync) => string[];
}

export interface BackupStatus {
  lastSuccess: { id: string; at: string } | null;
  lastFailure: { reason: string; at: string; message: string } | null;
}

export class BackupService {
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  readonly status: BackupStatus = { lastSuccess: null, lastFailure: null };

  private readonly deps: BackupServiceDeps;

  constructor(deps: BackupServiceDeps) {
    this.deps = deps;
  }

  get dir(): string {
    return this.deps.config.paths.backups;
  }

  /**
   * Take a consistent backup and return its id (the `backupNow(reason)` contract). Callers about to run
   * a bulk or destructive operation must await this and must not start if it throws (SRV-50).
   * Backups run one at a time.
   */
  backupNow(kind: BackupKind, reason: string): Promise<string> {
    return this.exclusive(() => this.take(kind, reason));
  }

  /**
   * Run work that must not interleave with a backup, such as removing book files (library/gc.ts): it waits
   * for a running backup to publish its manifest, and no backup starts until it ends. Otherwise a file the
   * snapshot names could be removed between the snapshot and the manifest that keeps it.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async take(kind: BackupKind, reason: string): Promise<string> {
    const { db, config, clock, ids, log } = this.deps;
    const started = clock.now();
    const stamp = started
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "Z");
    const id = `${stamp}-${kind}-${ids.hex(3)}`;
    const partial = path.join(this.dir, id + ".partial");
    const final = path.join(this.dir, id);
    try {
      await mkdir(partial, { recursive: true });
      await sqliteBackup(db, path.join(partial, databaseFileName));
      const files: FileEntry[] = [await fileEntry(partial, databaseFileName)];
      if (existsSync(config.paths.configFile)) {
        await mkdir(path.join(partial, "config"), { recursive: true });
        await copyFile(config.paths.configFile, path.join(partial, "config", "lore.toml"));
        files.push(await fileEntry(partial, "config/lore.toml"));
      }
      // The file list comes from the snapshot just taken, not the live database: a cover replaced or a book
      // deleted meanwhile must not make the manifest disagree with the database it describes.
      let names: string[] = [];
      if (this.deps.dataFiles) {
        const copy = new DatabaseSync(path.join(partial, databaseFileName), { readOnly: true });
        try {
          names = this.deps.dataFiles(copy);
        } finally {
          copy.close();
        }
      }
      const dataFiles: FileEntry[] = [];
      for (const rel of names) dataFiles.push(await fileEntry(config.paths.data, rel));
      const manifest: BackupManifest = {
        format: "lore-backup",
        formatVersion: "1.0.0",
        id,
        kind,
        reason,
        startedAt: started.toISOString(),
        finishedAt: clock.now().toISOString(),
        appVersion: this.deps.appVersion,
        schemaVersion: this.deps.schemaVersion(),
        instanceId: this.deps.instanceId(),
        pinned: false,
        files,
        dataFiles,
      };
      await writeJsonAtomic(path.join(partial, manifestFileName), manifest);
      await rename(partial, final);
      this.status.lastSuccess = { id, at: manifest.finishedAt };
      log.info("backup complete", { backupId: id, kind, sizeBytes: files.reduce((n, f) => n + f.size, 0) });
      return id;
    } catch (e) {
      await rm(partial, { recursive: true, force: true }).catch(() => undefined);
      this.status.lastFailure = { reason, at: clock.now().toISOString(), message: (e as Error).message };
      log.error("backup failed", { code: "backup.failed", kind, reason, error: (e as Error).message });
      throw new BackupFailedError(reason, e);
    }
  }

  /** Every complete backup, newest first. */
  list(): Promise<BackupManifest[]> {
    return listBackupDir(this.dir);
  }

  async get(id: string): Promise<BackupManifest | undefined> {
    if (!isBackupId(id)) return undefined;
    const dir = path.join(this.dir, id);
    return existsSync(dir) ? readManifest(dir) : undefined;
  }

  async pin(id: string, pinned: boolean): Promise<BackupManifest | undefined> {
    const m = await this.get(id);
    if (!m) return undefined;
    const next = { ...m, pinned };
    await writeJsonAtomic(path.join(this.dir, id, manifestFileName), next);
    return next;
  }

  /** Remove leftovers of interrupted backups. */
  async cleanPartials(): Promise<void> {
    if (!existsSync(this.dir)) return;
    for (const name of await readdir(this.dir)) {
      if (name.endsWith(".partial")) await rm(path.join(this.dir, name), { recursive: true, force: true });
    }
  }

  /** Apply retention (SRV-48) and return the ids removed. Pinned backups are always kept. */
  async applyRetention(): Promise<string[]> {
    const all = await this.list();
    const keep = retainedIds(all, this.retentionPolicy(), this.deps.clock.now());
    const removed: string[] = [];
    for (const m of all) {
      if (keep.has(m.id) || !isBackupId(m.id)) continue;
      await rm(path.join(this.dir, m.id), { recursive: true, force: true });
      removed.push(m.id);
    }
    if (removed.length > 0) this.deps.log.info("backups removed by retention", { count: removed.length });
    return removed;
  }

  retentionPolicy(): RetentionPolicy {
    const s = this.deps.settings();
    return {
      keepDaily: s?.get("backups.keepDaily") ?? 7,
      keepWeekly: s?.get("backups.keepWeekly") ?? 4,
      keepOtherDays: s?.get("backups.keepOtherDays") ?? 30,
      keepOtherNewest: s?.get("backups.keepOtherNewest") ?? 3,
    };
  }

  /** The next scheduled backup time after the newest scheduled backup. */
  async nextScheduled(): Promise<Date> {
    const at = this.deps.settings()?.get("backups.dailyAt") ?? "03:00";
    const last = (await this.list()).find((m) => m.kind === "scheduled");
    return nextSlot(at, this.deps.clock.now(), last ? new Date(last.startedAt) : undefined);
  }

  /** Run the scheduled backup if it is due. Returns the new backup id, if one was taken. */
  async tick(): Promise<string | undefined> {
    const due = await this.nextScheduled();
    if (this.deps.clock.now() < due) return undefined;
    try {
      const id = await this.backupNow("scheduled", "daily schedule");
      await this.applyRetention();
      return id;
    } catch {
      return undefined; // Logged and recorded in status; retried at the next tick.
    }
  }

  startScheduler(intervalMs = 60_000): void {
    this.stopScheduler();
    this.timer = setInterval(() => {
      // A scheduled backup that outlasts the interval is not started again.
      if (this.ticking) return;
      this.ticking = true;
      void this.tick().finally(() => {
        this.ticking = false;
      });
    }, intervalMs);
    this.timer.unref();
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Wait for any running backup. */
  async idle(): Promise<void> {
    await this.queue;
  }
}

export interface RetentionPolicy {
  keepDaily: number;
  keepWeekly: number;
  keepOtherDays: number;
  keepOtherNewest: number;
}

/**
 * Which backups to keep. Scheduled: the newest of each of the last `keepDaily` days that have one, and
 * the newest of each of the last `keepWeekly` ISO weeks that have one. Other kinds: anything younger than
 * `keepOtherDays`, plus the newest `keepOtherNewest` of each kind. Pinned: always.
 */
export function retainedIds(all: BackupManifest[], p: RetentionPolicy, now: Date): Set<string> {
  const keep = new Set<string>();
  const newestFirst = [...all].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  for (const m of newestFirst) if (m.pinned) keep.add(m.id);

  const scheduled = newestFirst.filter((m) => m.kind === "scheduled");
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const m of scheduled) {
    const day = m.startedAt.slice(0, 10);
    if (!days.has(day) && days.size < p.keepDaily) {
      days.add(day);
      keep.add(m.id);
    }
    const week = isoWeek(new Date(m.startedAt));
    if (!weeks.has(week) && weeks.size < p.keepWeekly) {
      weeks.add(week);
      keep.add(m.id);
    }
  }

  const cutoff = now.getTime() - p.keepOtherDays * 86_400_000;
  for (const kind of backupKinds) {
    if (kind === "scheduled") continue;
    const ofKind = newestFirst.filter((m) => m.kind === kind);
    ofKind.forEach((m, i) => {
      if (i < p.keepOtherNewest || new Date(m.startedAt).getTime() >= cutoff) keep.add(m.id);
    });
  }
  return keep;
}

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Today's slot (HH:MM UTC), or tomorrow's when a scheduled backup already ran at or after today's slot. */
export function nextSlot(at: string, now: Date, last: Date | undefined): Date {
  const [h, m] = at.split(":").map(Number) as [number, number];
  const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m));
  return last && last >= slot ? new Date(slot.getTime() + 86_400_000) : slot;
}

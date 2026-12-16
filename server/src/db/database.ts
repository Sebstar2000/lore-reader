// SPDX-License-Identifier: AGPL-3.0-only
// The one database connection (SRV-79, SRV-I4). The server opens SQLite in WAL mode with an exclusive
// lock that it holds until it exits, so a second process on the same database refuses to start (SRV-6).
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export class DatabaseLockedError extends Error {
  constructor(file: string) {
    super(
      `another process is using the database ${file}; Lore allows one server process per data directory. Stop the other process first.`,
    );
    this.name = "DatabaseLockedError";
  }
}

export interface OpenDatabase {
  db: DatabaseSync;
  /** The file did not exist before this open. */
  created: boolean;
}

export function openDatabase(file: string): OpenDatabase {
  const created = !existsSync(file);
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    db.exec(`PRAGMA locking_mode = EXCLUSIVE;`);
    db.exec(`PRAGMA journal_mode = WAL;`);
    // Take the exclusive lock now rather than at the first write, so a second process fails at boot.
    db.exec(`BEGIN IMMEDIATE; COMMIT;`);
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;`);
  } catch (e) {
    db.close();
    if (/locked|busy/i.test((e as Error).message)) throw new DatabaseLockedError(file);
    throw e;
  }
  return { db, created };
}

let savepoints = 0;

/**
 * Run `fn` in one transaction; roll back on any error. Called inside an open transaction it runs in a
 * savepoint, so an error undoes only its own writes and the outer transaction decides the rest.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) {
    const sp = `sp_${++savepoints}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;
}

/** Flush the WAL into the main file (graceful shutdown, SRV-5). */
export function checkpoint(db: DatabaseSync): void {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}

// SPDX-License-Identifier: AGPL-3.0-only
// Deferred deletion of book files (SRV-O1 b, RL6). Backups hold the database and refer to data files by
// path and hash, so a file may be removed only once neither the database nor any retained backup names
// it. Deleting a book or replacing a cover therefore removes database rows only; this pass removes the
// files later, when backup retention has let go of them.
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { listBackupDir } from "../backups/service.ts";
import { libraryDataFiles } from "./files.ts";

/** Files younger than this are never removed: an import or cover upload may be about to commit them. */
const GRACE_MS = 60 * 60 * 1000;

export async function collectBookFiles(opts: {
  db: DatabaseSync;
  dataDir: string;
  backupsDir: string;
  now: Date;
}): Promise<{ removed: string[] }> {
  const keep = new Set(libraryDataFiles(opts.db));
  for (const m of await listBackupDir(opts.backupsDir)) for (const f of m.dataFiles) keep.add(f.path);
  const root = path.join(opts.dataDir, "books");
  const removed: string[] = [];
  const walk = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let empty = true;
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const old = opts.now.getTime() - (await stat(abs)).mtimeMs > GRACE_MS;
      if (e.isDirectory()) {
        if ((await walk(abs)) && old) await rm(abs, { recursive: true, force: true });
        else empty = false;
        continue;
      }
      const rel = path.relative(opts.dataDir, abs).split(path.sep).join("/");
      if (!keep.has(rel) && old) {
        await rm(abs, { force: true });
        removed.push(rel);
      } else empty = false;
    }
    return empty;
  };
  await walk(root);
  return { removed };
}

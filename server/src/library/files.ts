// SPDX-License-Identifier: AGPL-3.0-only
// The library's data files, for backups (SRV-O1 b).
import type { DatabaseSync } from "node:sqlite";

/** Data files the database refers to, for backups (SRV-O1 b): sources and assets, relative to data. */
export function libraryDataFiles(db: DatabaseSync): string[] {
  const sources = db.prepare(`SELECT source_file AS f FROM content_versions WHERE status <> 'pruned'`).all() as {
    f: string;
  }[];
  const assets = db.prepare(`SELECT file AS f FROM assets`).all() as { f: string }[];
  // Covers (M05); a backup taken before that migration has no cover table yet.
  const hasCovers = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_covers'`).get();
  const covers = hasCovers ? (db.prepare(`SELECT file AS f FROM book_covers`).all() as { f: string }[]) : [];
  return [...new Set([...sources, ...assets, ...covers].map((r) => r.f))].sort();
}

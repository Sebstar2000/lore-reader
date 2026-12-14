// SPDX-License-Identifier: AGPL-3.0-only
// Public-domain importers (M20, LIB §4.9): fetch jobs, the provenance of imported books (LIB-55), and the
// catalogue entries a source turned out to exclude (works marked as copyrighted, LIB-57).
//
// The catalogue itself is a regenerable cache kept as a file under <data>/importers/<source>/, not in the
// database, so refreshing it is not a bulk database operation and backups stay small (RL6).
//
// NUMBERING: version 5 is only for the M05 stack, where the runner needs contiguous versions after M05's
// 0004. When this lands on main (after M10's 0005-ai and the migration that takes 6), rename this file to
// 0007-importers.ts, set `version: 7` and update migrations/index.ts. 7 stays in step with M08's sync
// migration landing as 0009. Do that only once the base already has versions 5 and 6.
import type { Migration } from "../migrations.ts";

export const m0005: Migration = {
  version: 5,
  name: "importers",
  up(db) {
    db.exec(`
      -- A fetch from a source, which becomes an ordinary import once the file is in (LIB §6.6).
      CREATE TABLE importer_jobs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        source_book_id TEXT NOT NULL,
        requested_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        visibility TEXT NOT NULL CHECK (visibility IN ('library', 'private')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'fetching', 'imported', 'failed')),
        import_id TEXT,
        error_code TEXT,
        error_message TEXT,
        -- The book that already holds this file, when the fetch ended as a duplicate.
        existing_book_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX importer_jobs_requested_by ON importer_jobs (requested_by, created_at);
      CREATE INDEX importer_jobs_status ON importer_jobs (status, created_at);

      -- Where an imported book came from and what was done to it (LIB-55). The rights label itself is on
      -- the book (LIB-34, LIB-56).
      CREATE TABLE book_sources (
        book_id TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
        source TEXT NOT NULL,
        source_book_id TEXT NOT NULL,
        source_url TEXT NOT NULL,
        edition TEXT NOT NULL,
        retrieved_at TEXT NOT NULL,
        treatment TEXT NOT NULL CHECK (treatment IN ('stripped', 'unchanged')),
        removed TEXT NOT NULL DEFAULT '[]',
        imported_by TEXT
      ) STRICT;

      -- Catalogue entries a fetch found the source excludes (copyrighted works distributed by permission).
      CREATE TABLE importer_exclusions (
        source TEXT NOT NULL,
        source_book_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        found_at TEXT NOT NULL,
        PRIMARY KEY (source, source_book_id)
      ) STRICT;
    `);
  },
};

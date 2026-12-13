// SPDX-License-Identifier: AGPL-3.0-only
// Import and canonical text (M04): the rest of the book record, content versions, canonical text,
// assets, remap tables and import records (library-and-import §7).
//
// Canonical text lives in the database, addressed only through the library's Canonical Text API.
// Source files and assets are files under <data>/books/<bookId>/, written once and never changed, so
// backups refer to them by hash (SRV-O1 b).
import type { Migration } from "../migrations.ts";

export const m0003: Migration = {
  version: 3,
  name: "library",
  up(db) {
    db.exec(`
      ALTER TABLE books ADD COLUMN title TEXT;
      ALTER TABLE books ADD COLUMN language TEXT;
      -- Standard identifiers as found (LIB-28a), a JSON array of { scheme, value }.
      ALTER TABLE books ADD COLUMN identifiers TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE books ADD COLUMN current_content_version TEXT;
      ALTER TABLE books ADD COLUMN status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'deleted'));

      -- A content version (data model §1): immutable once confirmed (LIB-I4).
      CREATE TABLE content_versions (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        previous_id TEXT,
        converter_id TEXT NOT NULL,
        converter_version TEXT NOT NULL,
        normalisation_version INTEGER NOT NULL,
        source_format TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        -- Strongest standard identifier plus the source file hash; section ids derive from it (LD1).
        source_identity TEXT NOT NULL,
        -- The original file, relative to the data directory (LIB-7).
        source_file TEXT NOT NULL,
        choices TEXT NOT NULL,
        stats TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('current', 'retained', 'pruned')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (book_id, id)
      ) STRICT;
      CREATE INDEX content_versions_source ON content_versions (source_hash);

      CREATE TABLE sections (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('front', 'body', 'part', 'back', 'notes')),
        counts INTEGER NOT NULL CHECK (counts IN (0, 1)),
        title TEXT,
        level INTEGER,
        source_ref TEXT NOT NULL,
        first_seq INTEGER NOT NULL,
        last_seq INTEGER NOT NULL,
        PRIMARY KEY (book_id, content_version, id),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE UNIQUE INDEX sections_ordinal ON sections (book_id, content_version, ordinal);

      -- seq is unique and dense within a content version (LIB-I3).
      CREATE TABLE blocks (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        seq INTEGER NOT NULL,
        id TEXT NOT NULL,
        section_id TEXT NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        marks TEXT NOT NULL,
        attrs TEXT NOT NULL,
        unit_id TEXT,
        PRIMARY KEY (book_id, content_version, seq),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE UNIQUE INDEX blocks_id ON blocks (book_id, content_version, id);

      CREATE TABLE units (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        label TEXT,
        ordinal INTEGER NOT NULL,
        start_seq INTEGER NOT NULL,
        end_seq INTEGER NOT NULL,
        confidence REAL,
        PRIMARY KEY (book_id, content_version, id),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;

      -- Assets by content hash, shared by a book's content versions.
      CREATE TABLE assets (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        width INTEGER,
        height INTEGER,
        role TEXT NOT NULL,
        source_ref TEXT NOT NULL,
        file TEXT NOT NULL,
        PRIMARY KEY (book_id, id)
      ) STRICT;

      -- Remap tables are kept permanently (LIB-46).
      CREATE TABLE remap_tables (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        from_version TEXT NOT NULL,
        to_version TEXT NOT NULL,
        blocks TEXT NOT NULL,
        sections TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (book_id, from_version, to_version)
      ) STRICT;

      -- Import records (LIB §6.1). The staged file and conversion live under <data>/imports/<id>/.
      CREATE TABLE imports (
        id TEXT PRIMARY KEY,
        requested_by TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('upload', 'reconvert')),
        target_book_id TEXT REFERENCES books (id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        format TEXT NOT NULL CHECK (format IN ('epub', 'txt')),
        source_hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN
          ('received', 'converting', 'awaiting-confirmation', 'confirmed', 'failed', 'cancelled', 'expired')),
        error_code TEXT,
        error_message TEXT,
        report TEXT,
        report_revision INTEGER NOT NULL DEFAULT 0,
        choices TEXT NOT NULL,
        options TEXT NOT NULL,
        result_book_id TEXT,
        result_content_version TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX imports_requested_by ON imports (requested_by);
      CREATE INDEX imports_status ON imports (status, expires_at);
      -- One import conversion per book at a time (RL4).
      CREATE UNIQUE INDEX imports_one_per_book ON imports (target_book_id)
        WHERE target_book_id IS NOT NULL AND status IN ('received', 'converting');
    `);
  },
};

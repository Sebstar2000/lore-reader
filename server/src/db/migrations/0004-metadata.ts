// SPDX-License-Identifier: AGPL-3.0-only
// Metadata, profiles and the library (M05): the rest of the book record (LIB §7), library-level
// contributors, covers, book profiles, the per-book search text, and notices to users (SRV-42).
//
// Covers are not part of canonical text (LIB-33): they live in their own table and files, so changing
// one never makes a content version.
import type { Migration } from "../migrations.ts";

export const m0004: Migration = {
  version: 4,
  name: "metadata",
  up(db) {
    db.exec(`
      ALTER TABLE books ADD COLUMN subtitle TEXT;
      ALTER TABLE books ADD COLUMN sort_title TEXT;
      ALTER TABLE books ADD COLUMN description TEXT;
      ALTER TABLE books ADD COLUMN publisher TEXT;
      -- Original publication and edition dates are kept apart (LIB-29): ISO 8601 dates or years.
      ALTER TABLE books ADD COLUMN original_published TEXT;
      ALTER TABLE books ADD COLUMN edition_date TEXT;
      ALTER TABLE books ADD COLUMN edition_note TEXT;
      ALTER TABLE books ADD COLUMN subjects TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE books ADD COLUMN series_name TEXT;
      ALTER TABLE books ADD COLUMN series_index REAL;
      -- Light work link between editions and translations (LIB-28a); nothing depends on it in Release 1.
      ALTER TABLE books ADD COLUMN work_id TEXT;
      -- Rights label (LIB-34, C3).
      ALTER TABLE books ADD COLUMN rights_label TEXT NOT NULL DEFAULT 'user-supplied'
        CHECK (rights_label IN ('user-supplied', 'public-domain'));
      ALTER TABLE books ADD COLUMN rights_source TEXT;
      ALTER TABLE books ADD COLUMN rights_source_id TEXT;
      ALTER TABLE books ADD COLUMN rights_note TEXT;
      -- Provenance per metadata field (LIB-31): { field: { kind, userId?, at } }.
      ALTER TABLE books ADD COLUMN provenance TEXT NOT NULL DEFAULT '{}';
      -- The current cover (LIB-32): from the source, uploaded, or generated (no stored file).
      ALTER TABLE books ADD COLUMN cover_kind TEXT NOT NULL DEFAULT 'generated'
        CHECK (cover_kind IN ('source', 'upload', 'generated'));
      ALTER TABLE books ADD COLUMN cover_id TEXT;
      ALTER TABLE books ADD COLUMN updated_at TEXT;
      -- Revision for compare-and-swap on metadata edits.
      ALTER TABLE books ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE books ADD COLUMN deleted_at TEXT;
      -- Case- and diacritic-folded text the library search matches (LIB-62), rebuilt on every change.
      ALTER TABLE books ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
      CREATE INDEX books_status ON books (status);

      -- Contributors are library records shared across books, matched by normalised name (LIB-30).
      CREATE TABLE contributors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        alt_names TEXT NOT NULL DEFAULT '[]',
        identifiers TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE book_contributors (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        contributor_id TEXT NOT NULL REFERENCES contributors (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('author', 'translator', 'editor', 'illustrator', 'contributor')),
        ordinal INTEGER NOT NULL,
        PRIMARY KEY (book_id, contributor_id, role)
      ) STRICT;
      CREATE INDEX book_contributors_contributor ON book_contributors (contributor_id);

      -- Stored cover images in standard sizes (LIB-32). Files are content-addressed and written once.
      CREATE TABLE book_covers (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        cover_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('source', 'upload')),
        size TEXT NOT NULL CHECK (size IN ('small', 'medium', 'large')),
        media_type TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        file TEXT NOT NULL,
        PRIMARY KEY (book_id, cover_id, size)
      ) STRICT;

      -- The book's profile (data model §3): the resolved facet set is stored, so changing a preset later
      -- never silently changes existing books.
      CREATE TABLE book_profiles (
        book_id TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
        profile_id TEXT,
        facets TEXT NOT NULL,
        policy TEXT NOT NULL CHECK (policy IN ('progressive', 'per-unit', 'open')),
        confidence REAL NOT NULL,
        signals TEXT NOT NULL,
        confirmed_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- Notices to a user about their things (SRV-42: an admin deleted your private book). Never user content.
      CREATE TABLE user_notices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        dismissed_at TEXT
      ) STRICT;
      CREATE INDEX user_notices_user ON user_notices (user_id, dismissed_at);
    `);
    // Books imported at M04 keep their title in the search text; their profile is "none, progressive".
    const books = db.prepare(`SELECT id, title, created_at FROM books`).all() as {
      id: string;
      title: string | null;
      created_at: string;
    }[];
    for (const b of books) {
      db.prepare(`UPDATE books SET search_text = ?, updated_at = ? WHERE id = ?`).run(
        foldForSearch(b.title ?? ""),
        b.created_at,
        b.id,
      );
      db.prepare(
        `INSERT INTO book_profiles (book_id, profile_id, facets, policy, confidence, signals, updated_at)
         VALUES (?, NULL, '["prose"]', 'progressive', 0, '[]', ?)`,
      ).run(b.id, b.created_at);
    }
  },
};

/** Case- and diacritic-insensitive form for search (LIB-62). Kept here so the migration never changes. */
function foldForSearch(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

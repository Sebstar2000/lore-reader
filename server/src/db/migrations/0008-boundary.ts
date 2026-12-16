// SPDX-License-Identifier: AGPL-3.0-only
// The boundary's data (M12; boundary-and-context §7, ingestion §6.5): the term index per book and content
// version, the per-book admin exemption list, and reveal pairs.
//
// Term index rows are derived from canonical text and rebuilt from it, so a new content version simply
// gets new rows; a pruned version loses its own. `first_*` is the end of the term's first occurrence in
// counting text (null when it never occurs there), `out_*` the first occurrence outside every unit, for
// the per-unit policy (BND-25). Exemptions belong to the book, not a version, so they survive re-imports.
// Reveal pairs are written by facets (M16 onwards) and read only inside the boundary module (BND-29a).
import type { Migration } from "../migrations.ts";

export const m0008: Migration = {
  version: 8,
  name: "boundary",
  up(db) {
    db.exec(`
      CREATE TABLE term_index_builds (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        builder_version INTEGER NOT NULL,
        built_at TEXT NOT NULL,
        terms INTEGER NOT NULL,
        PRIMARY KEY (book_id, content_version),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE term_index (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        term_id TEXT NOT NULL,
        term TEXT NOT NULL,
        normalised TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('name', 'alias', 'rare', 'facet')),
        source TEXT NOT NULL,
        entity_id TEXT,
        first_seq INTEGER,
        first_offset INTEGER,
        out_seq INTEGER,
        out_offset INTEGER,
        units TEXT NOT NULL DEFAULT '[]',
        frequency INTEGER NOT NULL,
        common INTEGER NOT NULL CHECK (common IN (0, 1)),
        PRIMARY KEY (book_id, content_version, term_id),
        FOREIGN KEY (book_id, content_version) REFERENCES term_index_builds (book_id, content_version) ON DELETE CASCADE
      ) STRICT;

      -- Terms contributed by ingestion (M15: registry names and aliases, facet terms), kept so a rebuild of
      -- the index for the same version keeps them.
      CREATE TABLE term_contributions (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        term TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('name', 'alias', 'rare', 'facet')),
        source TEXT NOT NULL,
        entity_id TEXT,
        PRIMARY KEY (book_id, content_version, source, term),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;

      -- Admin exemptions (BND-26), by normalised form.
      CREATE TABLE term_exemptions (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        normalised TEXT NOT NULL,
        added_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (book_id, normalised)
      ) STRICT;

      -- Reveal pairs (BND-29a): members are {"entityId": ...} or {"role": ...}; links and role_words are JSON
      -- arrays of phrases the facet supplies; established_* is the point R where the text makes the connection.
      CREATE TABLE reveal_pairs (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        id TEXT NOT NULL,
        facet TEXT NOT NULL,
        member_a TEXT NOT NULL,
        member_b TEXT NOT NULL,
        links TEXT NOT NULL DEFAULT '[]',
        role_words TEXT NOT NULL DEFAULT '[]',
        established_seq INTEGER NOT NULL,
        established_offset INTEGER NOT NULL,
        PRIMARY KEY (book_id, content_version, id),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;
    `);
  },
};

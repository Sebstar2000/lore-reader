// SPDX-License-Identifier: AGPL-3.0-only
// Content and voice policy (M22, SRV-43 to SRV-46): the library's and each book's policy, the real-person
// classification an admin gave a contributor or a book's entity (S2, D22), and the stance and unit focus
// each turn was made with (PHIL-8, philosophy-and-essays §4.1 part 5).
//
// Classifications are the admin's decisions, kept apart from extracted knowledge: an entity id is stable
// across runs, so a new extraction never forgets one. A row without a decision is absent, and the policy
// service supplies the default.
import type { Migration } from "../migrations.ts";

export const m0015: Migration = {
  version: 15,
  name: "content-policy",
  up(db) {
    db.exec(`
      CREATE TABLE content_policies (
        -- 'library', or the id of the book in book_id.
        scope TEXT PRIMARY KEY,
        book_id TEXT UNIQUE REFERENCES books (id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        CHECK ((scope = 'library') = (book_id IS NULL)),
        CHECK (book_id IS NULL OR scope = book_id)
      ) STRICT;

      CREATE TABLE contributor_classifications (
        contributor_id TEXT PRIMARY KEY REFERENCES contributors (id) ON DELETE CASCADE,
        real_person TEXT NOT NULL CHECK (real_person IN ('none', 'historical', 'living-public', 'living-private')),
        policy_role TEXT CHECK (policy_role IN ('victim', 'accused', 'convicted', 'perpetrator')),
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE entity_classifications (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL,
        real_person TEXT NOT NULL CHECK (real_person IN ('none', 'historical', 'living-public', 'living-private')),
        policy_role TEXT CHECK (policy_role IN ('victim', 'accused', 'convicted', 'perpetrator')),
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, entity_id)
      ) STRICT;

      -- The classification of a protected author whose byline an edit replaced: it holds for the book until
      -- an admin classifies the new contributor.
      CREATE TABLE book_author_holds (
        book_id TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
        real_person TEXT NOT NULL,
        policy_role TEXT,
        held_at TEXT NOT NULL
      ) STRICT;

      -- The stance a reply was made in, and the one a reader turn asked for; null on turns before M22.
      ALTER TABLE turns ADD COLUMN stance TEXT;
      -- The unit the reader asked about ("ask about this essay"): { bookId, unitId, only }, or null.
      ALTER TABLE turns ADD COLUMN unit_focus TEXT;
    `);
  },
};

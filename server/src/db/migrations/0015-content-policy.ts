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
        -- What a merged record of the same person said, as JSON: each restriction holds on its own.
        also TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        -- Someone with a part in what happened is a real person.
        CHECK (real_person <> 'none' OR policy_role IS NULL)
      ) STRICT;

      CREATE TABLE entity_classifications (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL,
        real_person TEXT NOT NULL CHECK (real_person IN ('none', 'historical', 'living-public', 'living-private')),
        policy_role TEXT CHECK (policy_role IN ('victim', 'accused', 'convicted', 'perpetrator')),
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, entity_id),
        CHECK (real_person <> 'none' OR policy_role IS NULL)
      ) STRICT;

      -- A protected author whom an edit took off the byline (replaced, or credited as something else): what
      -- was recorded about them holds for the book's author until an admin classifies that author afterwards.
      CREATE TABLE book_author_holds (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        contributor_id TEXT NOT NULL,
        classification TEXT NOT NULL,
        held_at TEXT NOT NULL,
        PRIMARY KEY (book_id, contributor_id)
      ) STRICT;

      -- The stance a reply was made in, and the one a reader turn asked for; null on turns before M22.
      ALTER TABLE turns ADD COLUMN stance TEXT;
      -- The unit the reader asked about ("ask about this essay"): { bookId, unitId, only }, or null.
      ALTER TABLE turns ADD COLUMN unit_focus TEXT;
      -- The reader asked for an answer from the text alone, with nothing from outside the book (G3).
      ALTER TABLE turns ADD COLUMN text_only INTEGER NOT NULL DEFAULT 0;
    `);
  },
};

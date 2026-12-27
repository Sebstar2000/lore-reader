// SPDX-License-Identifier: AGPL-3.0-only
// Well-known books (FIC-9, D19): a model may remember a famous book whatever it is given, so readers are
// told once before their first conversation about one. On for books from a public-domain importer and for
// the bundled samples, off for uploads; whoever may edit the book can change it.
import type { Migration } from "../migrations.ts";

export const m0014: Migration = {
  version: 14,
  name: "well-known",
  up(db) {
    db.exec(`
      ALTER TABLE books ADD COLUMN well_known INTEGER NOT NULL DEFAULT 0;
      UPDATE books SET well_known = 1
        WHERE id IN (SELECT book_id FROM book_sources) OR rights_source LIKE '%(bundled sample)';
    `);
  },
};

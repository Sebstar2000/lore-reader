// SPDX-License-Identifier: AGPL-3.0-only
// "Explain this" (M19, CONV-47): each reader has one conversation per book that holds the words and phrases
// they asked about, and each such question says that it is one, so asking again asks the same thing.
import type { Migration } from "../migrations.ts";

export const m0017: Migration = {
  version: 17,
  name: "explain",
  up(db) {
    db.exec(`
      -- 'chat', or 'explain' for the book's explanations.
      ALTER TABLE conversations ADD COLUMN purpose TEXT NOT NULL DEFAULT 'chat';
      -- On a reader turn: it asked what its selection means, in words the server wrote.
      ALTER TABLE turns ADD COLUMN explain INTEGER NOT NULL DEFAULT 0;
    `);
  },
};

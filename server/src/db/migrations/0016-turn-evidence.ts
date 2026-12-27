// SPDX-License-Identifier: AGPL-3.0-only
// What a character's reply rested on, as ids and places (B10). What a character may know can shrink after the
// reply was made, so the reply is checked against it before it goes back to a model. Replies made before this
// have none, and are left out of a character's later context because they cannot be checked.
import type { Migration } from "../migrations.ts";

export const m0016: Migration = {
  version: 16,
  name: "turn-evidence",
  up(db) {
    db.exec(`ALTER TABLE turns ADD COLUMN evidence TEXT;`);
  },
};

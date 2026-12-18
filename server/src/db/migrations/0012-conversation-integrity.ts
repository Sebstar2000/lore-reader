// SPDX-License-Identifier: AGPL-3.0-only
// Conversation integrity (M14 review): the database holds the rules the engine relies on, so a race or a
// bug cannot break them. One sequence number per turn in a conversation, one turn streaming per
// conversation (CONV-11), one selected reply per reader turn and one variant number per reply (CONV-13),
// and a reply always names a reader turn of the same conversation; deleting a reader turn takes its
// replies. `voice_notices` records which voices' simulation note a reader has seen (CONV-34).
import type { Migration } from "../migrations.ts";

export const m0012: Migration = {
  version: 12,
  name: "conversation-integrity",
  up(db) {
    db.exec(`
      -- Rows written before these rules: a turn left streaming by a stop ends failed (CONV-46), and
      -- numbers are made unique in the order the turns were made.
      UPDATE turns SET status = 'failed' WHERE status = 'streaming';
      UPDATE turns SET seq = 1 + (SELECT COUNT(*) FROM turns t2 WHERE t2.conversation_id = turns.conversation_id
        AND (t2.seq < turns.seq OR (t2.seq = turns.seq AND t2.id < turns.id)));
      UPDATE turns SET variant_index = (SELECT COUNT(*) FROM turns t2 WHERE t2.reply_to = turns.reply_to
        AND t2.id < turns.id) WHERE reply_to IS NOT NULL;
      UPDATE turns SET selected = 0 WHERE reply_to IS NOT NULL AND selected = 1 AND id <> (SELECT MAX(t2.id)
        FROM turns t2 WHERE t2.reply_to = turns.reply_to AND t2.selected = 1);
      DELETE FROM turns WHERE reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns r WHERE r.id = turns.reply_to
        AND r.conversation_id = turns.conversation_id AND r.author = 'reader');

      CREATE UNIQUE INDEX turns_seq ON turns (conversation_id, seq);
      CREATE UNIQUE INDEX turns_one_streaming ON turns (conversation_id) WHERE status = 'streaming';
      CREATE UNIQUE INDEX turns_one_selected ON turns (reply_to) WHERE reply_to IS NOT NULL AND selected = 1;
      CREATE UNIQUE INDEX turns_variant ON turns (reply_to, variant_index) WHERE reply_to IS NOT NULL;
      CREATE INDEX turns_reply_to ON turns (reply_to) WHERE reply_to IS NOT NULL;

      CREATE TRIGGER turns_reply_to_reader BEFORE INSERT ON turns
        WHEN NEW.reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns r WHERE r.id = NEW.reply_to
          AND r.conversation_id = NEW.conversation_id AND r.author = 'reader')
      BEGIN
        SELECT RAISE(ABORT, 'a reply must name a reader turn of the same conversation');
      END;
      CREATE TRIGGER turns_replies_go_with_reader AFTER DELETE ON turns
        WHEN OLD.author = 'reader'
      BEGIN
        DELETE FROM turns WHERE reply_to = OLD.id;
      END;

      CREATE TABLE voice_notices (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        voice_id TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        PRIMARY KEY (user_id, voice_id)
      ) STRICT;
    `);
  },
};

// SPDX-License-Identifier: AGPL-3.0-only
// Conversations and turns (M14; conversation §7, data model §8). Dedicated tables rather than sync
// records: turns are server-created (SYNC-10), have an in-progress state, variants and a history read
// per turn. `boundary_at` is the turn's BoundaryStamp list as JSON (BND-33), stored verbatim so the
// stamp can grow fields without a schema change. `turn_events` keeps a turn's released stream events for
// resuming after a disconnect (CONV-16) and is purged soon after the turn ends. `conversation_rate_hits`
// makes the per-user rate limit survive restarts (CONV-43).
import type { Migration } from "../migrations.ts";

export const m0011: Migration = {
  version: 11,
  name: "conversations",
  up(db) {
    db.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        participants TEXT NOT NULL,
        scope TEXT NOT NULL,
        boundary_mode TEXT NOT NULL,
        unstarted_members TEXT NOT NULL DEFAULT 'signpost',
        title TEXT NOT NULL DEFAULT '',
        title_custom INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_activity_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;
      CREATE INDEX conversations_owner ON conversations (owner_user_id, last_activity_at);

      CREATE TABLE conversation_books (
        conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        book_id TEXT NOT NULL,
        PRIMARY KEY (conversation_id, book_id)
      ) STRICT;
      CREATE INDEX conversation_books_book ON conversation_books (book_id);

      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        client_turn_id TEXT,
        author TEXT NOT NULL,
        participant_id TEXT,
        reply_to TEXT,
        variant_index INTEGER NOT NULL DEFAULT 0,
        selected INTEGER NOT NULL DEFAULT 1,
        text TEXT NOT NULL DEFAULT '',
        selection TEXT,
        boundary_at TEXT NOT NULL,
        boundary_mode TEXT NOT NULL,
        boundary_labels TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL,
        citations TEXT NOT NULL DEFAULT '[]',
        labels TEXT NOT NULL DEFAULT '[]',
        check_events TEXT NOT NULL DEFAULT '[]',
        safety_events TEXT NOT NULL DEFAULT '[]',
        template_version TEXT,
        context_trace_id TEXT,
        usage TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        completed_at TEXT
      ) STRICT;
      CREATE INDEX turns_conversation ON turns (conversation_id, seq);
      CREATE UNIQUE INDEX turns_client_id ON turns (conversation_id, client_turn_id) WHERE client_turn_id IS NOT NULL;
      CREATE INDEX turns_status ON turns (status) WHERE status = 'streaming';

      CREATE TABLE turn_events (
        turn_id TEXT NOT NULL REFERENCES turns (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        event TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (turn_id, seq)
      ) STRICT;

      CREATE TABLE conversation_rate_hits (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX conversation_rate_hits_user ON conversation_rate_hits (user_id, at);
    `);
  },
};

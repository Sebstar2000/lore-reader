// SPDX-License-Identifier: AGPL-3.0-only
// Context traces (M13; boundary-and-context §4.7, §7, BND-42 to BND-44). One row per assembly that was
// kept: a real turn (linked by conversation from M14) or an offline run someone chose to keep. `meta` is
// the trace without text (ids, stamps, citations, scores, tokens, flags, the budget and lint hits), which
// admins may see for any turn (P2); `full_text` is the model input itself, kept only when the owner or a
// development instance enables tracing, and only its owner may read it. Every row expires; a deleted
// book or user takes its traces with it.
import type { Migration } from "../migrations.ts";

export const m0010: Migration = {
  version: 10,
  name: "context",
  up(db) {
    db.exec(`
      CREATE TABLE context_traces (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        turn_id TEXT,
        recipe TEXT NOT NULL,
        input_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        meta TEXT NOT NULL,
        full_text TEXT
      ) STRICT;
      CREATE INDEX context_traces_owner ON context_traces (owner_user_id, created_at);
      CREATE INDEX context_traces_turn ON context_traces (turn_id);
      CREATE INDEX context_traces_expiry ON context_traces (expires_at);

      CREATE TABLE context_trace_books (
        trace_id TEXT NOT NULL REFERENCES context_traces (id) ON DELETE CASCADE,
        book_id TEXT NOT NULL,
        PRIMARY KEY (trace_id, book_id)
      ) STRICT;
      CREATE INDEX context_trace_books_book ON context_trace_books (book_id);
    `);
  },
};

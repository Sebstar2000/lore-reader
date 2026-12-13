// SPDX-License-Identifier: AGPL-3.0-only
// Sync, reading state, passes and the activity log (M08; sync-and-offline §7.3, data model §6, §11,
// SRV-39a).
//
// Every synced record type lives in one table behind one engine (SYNC-1). The owner is part of the key
// (SYNC-I1); ids are also unique per type across owners, so a create that reuses another owner's id is
// refused (SYNC-3). `scope_key` makes a record one per owner and scope (preferences per user or book, the
// reading state per book).
//
// Final numbering (central plan): this migration becomes 0009 when the stack lands on main.
import type { Migration } from "../migrations.ts";

export const activityNotice =
  "Admins of this instance can see an activity log: which books were added, when you read and for how long, and how far. It never shows your notes, highlights, conversations or the text of private books.";

export const m0005: Migration = {
  version: 5,
  name: "sync",
  up(db) {
    db.exec(`
      -- One strictly increasing change number per user (SYNC-2, SD1). Tombstones up to purged_through
      -- were removed after the retention period; older cursors get cursor-expired (SO1).
      CREATE TABLE sync_counters (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        last_change INTEGER NOT NULL DEFAULT 0,
        purged_through INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      CREATE TABLE sync_records (
        owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        id TEXT NOT NULL,
        -- The book a record belongs to, for filtered pulls (SYNC-11) and book-level counts (LIB-38).
        book_id TEXT,
        scope_key TEXT,
        revision INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        -- JSON body; NULL on a tombstone (SYNC-7).
        body TEXT,
        -- Server-side bookkeeping: the revision that last changed each field, and text history (§7.2).
        meta TEXT NOT NULL DEFAULT '{}',
        change_number INTEGER NOT NULL,
        last_mutation_id TEXT,
        changed_by_device TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        PRIMARY KEY (owner_id, type, id)
      ) STRICT;
      CREATE UNIQUE INDEX sync_records_type_id ON sync_records (type, id);
      CREATE INDEX sync_records_feed ON sync_records (owner_id, change_number);
      CREATE INDEX sync_records_book ON sync_records (book_id, owner_id);
      CREATE UNIQUE INDEX sync_records_scope ON sync_records (owner_id, type, scope_key)
        WHERE scope_key IS NOT NULL AND deleted = 0;

      -- Reading reports already applied, so a resent report is harmless (SYNC-21). Kept for a bounded window.
      CREATE TABLE processed_reports (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        report_id TEXT NOT NULL,
        processed_at TEXT NOT NULL,
        PRIMARY KEY (user_id, report_id)
      ) STRICT;
      CREATE INDEX processed_reports_at ON processed_reports (processed_at);

      -- Reading sessions (SYNC-25b), server-written from reading spans. A session grows while the reader
      -- keeps reading on one device and closes after a pause; it is never rewritten otherwise. Points are
      -- in the content version the session was read in.
      CREATE TABLE reading_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        book_id TEXT NOT NULL,
        pass_id TEXT NOT NULL,
        device TEXT,
        session_ref TEXT,
        medium TEXT NOT NULL CHECK (medium IN ('reading', 'listening')),
        content_version TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        from_seq INTEGER NOT NULL,
        from_offset INTEGER NOT NULL,
        to_seq INTEGER NOT NULL,
        to_offset INTEGER NOT NULL,
        from_percent REAL NOT NULL,
        to_percent REAL NOT NULL,
        -- 0 when the activity log was switched off: such sessions never appear in it (SRV-39a).
        logged INTEGER NOT NULL DEFAULT 1 CHECK (logged IN (0, 1))
      ) STRICT;
      CREATE INDEX reading_sessions_user_book ON reading_sessions (user_id, book_id, ended_at);
      CREATE INDEX reading_sessions_ended ON reading_sessions (ended_at);
    `);
    // Users are told that admins can see the activity log (SRV-39a), at first sign-in. The ids sort before
    // every later notice's (uuid7), so newer notices list first.
    const users = db.prepare(`SELECT id FROM users`).all() as { id: string }[];
    const insert = db.prepare(
      `INSERT INTO user_notices (id, user_id, kind, message, created_at) VALUES (?, ?, 'activity-log', ?, ?)`,
    );
    const at = new Date(0).toISOString();
    for (const u of users) insert.run(`0-activity-${u.id}`, u.id, activityNotice, at);
  },
};

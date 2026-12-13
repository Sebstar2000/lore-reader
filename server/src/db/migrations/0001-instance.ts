// SPDX-License-Identifier: AGPL-3.0-only
// The instance record, runtime settings, the diagnostics error store and idempotency records.
// Users, credentials, sessions and shelves arrive with accounts (M02).
import { uuid7 } from "../../determinism.ts";
import type { Migration } from "../migrations.ts";

export const m0001: Migration = {
  version: 1,
  name: "instance",
  up(db, { clock, ids }) {
    db.exec(`
      CREATE TABLE instance (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        singleton INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1)
      ) STRICT;

      -- Options admins change at runtime (SRV-11). Values are JSON; revision supports compare-and-swap.
      CREATE TABLE instance_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- Recent warnings and errors for diagnostics (SRV-67). Redacted messages only.
      CREATE TABLE error_events (
        id INTEGER PRIMARY KEY,
        first_at TEXT NOT NULL,
        last_at TEXT NOT NULL,
        level TEXT NOT NULL CHECK (level IN ('warn', 'error')),
        code TEXT,
        route TEXT,
        request_id TEXT,
        message TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE INDEX error_events_last_at ON error_events (last_at);

      -- Idempotency-Key records, kept 24 hours (SRV-62).
      CREATE TABLE idempotency_records (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        route TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status INTEGER NOT NULL,
        response TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      ) STRICT;
      CREATE INDEX idempotency_records_expires_at ON idempotency_records (expires_at);
    `);
    const now = clock.now();
    db.prepare(`INSERT INTO instance (id, created_at) VALUES (?, ?)`).run(uuid7(ids, now), now.toISOString());
  },
};

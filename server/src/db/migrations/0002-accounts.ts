// SPDX-License-Identifier: AGPL-3.0-only
// Accounts, sessions, invites, first-run setup, shelves and the secret store (M02).
//
// The schema holds `supervised` users, guardians and shelf memberships from this first users migration
// (SRV-33, D20), so turning supervised accounts on later (M27) is not a migration of every book read.
// Books get only the columns the access rule needs; import (M04) adds the rest.
import { uuid7 } from "../../determinism.ts";
import type { Migration } from "../migrations.ts";

export const m0002: Migration = {
  version: 2,
  name: "accounts",
  up(db, { clock, ids }) {
    db.exec(`
      -- Users (data model §10). Ids are stable; username and email are attributes, never foreign keys.
      -- *_key columns hold the case-folded form that uniqueness and sign-in match on (SRV-18, SRV-20).
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        email TEXT,
        email_key TEXT UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'supervised')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        -- Optional provider restriction, a JSON array of provider ids (AI-37); NULL means no restriction.
        allowed_providers TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      ) STRICT;

      -- Guardians of supervised users (D20). Used from the supervised-accounts milestone (M27).
      CREATE TABLE user_guardians (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        guardian_user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, guardian_user_id)
      ) STRICT;

      -- Sign-in methods (SRV-20). Passkeys (M28) and OIDC (after R1) add their columns when they arrive.
      CREATE TABLE credentials (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('passkey', 'password', 'oidc')),
        -- password: the encoded hash, naming its algorithm and parameters (SRV-O3).
        password_hash TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        CHECK (kind <> 'password' OR password_hash IS NOT NULL)
      ) STRICT;
      CREATE UNIQUE INDEX credentials_one_password ON credentials (user_id) WHERE kind = 'password';

      -- Sessions (SRV-22): only the token's hash is stored.
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('cookie', 'device')),
        token_hash TEXT NOT NULL UNIQUE,
        device_name TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        idle_expires_at TEXT NOT NULL,
        absolute_expires_at TEXT NOT NULL,
        revoked_at TEXT
      ) STRICT;
      CREATE INDEX sessions_user ON sessions (user_id);

      -- Invites and reset links (SRV-18, SRV-26): single use, expiring, revocable, hash only.
      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT CHECK (role IN ('admin', 'member', 'supervised')),
        target_user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
        created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        revoked_at TEXT,
        CHECK ((kind = 'invite' AND role IS NOT NULL) OR (kind = 'reset' AND target_user_id IS NOT NULL))
      ) STRICT;

      -- First-run setup (SRV-15, SRV-16).
      CREATE TABLE setup_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        token_hash TEXT,
        completed_at TEXT
      ) STRICT;
      INSERT INTO setup_state (singleton) VALUES (1);

      -- Persisted sign-in failure counters (SRV-21): survive restarts, unlike request rate limits.
      CREATE TABLE sign_in_throttle (
        key TEXT PRIMARY KEY,
        window_started_at TEXT NOT NULL,
        failures INTEGER NOT NULL
      ) STRICT;

      -- Shelves (data model §3, D20). One library shelf; one personal shelf per user; shared shelves by admins.
      CREATE TABLE shelves (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('library', 'personal', 'shared')),
        name TEXT NOT NULL,
        owner_user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
        created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        CHECK ((kind = 'personal') = (owner_user_id IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX shelves_one_library ON shelves (kind) WHERE kind = 'library';
      CREATE UNIQUE INDEX shelves_one_personal ON shelves (owner_user_id) WHERE kind = 'personal';

      CREATE TABLE shelf_memberships (
        shelf_id TEXT NOT NULL REFERENCES shelves (id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        granted_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        granted_at TEXT NOT NULL,
        PRIMARY KEY (shelf_id, user_id)
      ) STRICT;
      CREATE INDEX shelf_memberships_user ON shelf_memberships (user_id);

      -- Books: only what the access rule needs (SRV-37). M04 adds the rest of the record.
      -- owner_user_id is who added the book; cleared when they delete their account (SRV-55).
      CREATE TABLE books (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX books_owner ON books (owner_user_id);

      CREATE TABLE book_shelves (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        shelf_id TEXT NOT NULL REFERENCES shelves (id) ON DELETE CASCADE,
        added_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (book_id, shelf_id)
      ) STRICT;
      CREATE INDEX book_shelves_shelf ON book_shelves (shelf_id);

      -- The secret store (SRV-71, P5): authenticated encryption under the instance key, which is never here.
      CREATE TABLE secrets (
        id TEXT PRIMARY KEY,
        purpose TEXT NOT NULL UNIQUE,
        ciphertext BLOB NOT NULL,
        nonce BLOB NOT NULL,
        key_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        rotated_at TEXT,
        needs_reentry INTEGER NOT NULL DEFAULT 0 CHECK (needs_reentry IN (0, 1))
      ) STRICT;

      -- What admins changed (SRV-11 audit log). Settings before and after only; never user content.
      CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        admin_user_id TEXT,
        action TEXT NOT NULL,
        target_ids TEXT NOT NULL,
        before TEXT,
        after TEXT
      ) STRICT;
      CREATE INDEX audit_events_at ON audit_events (at);
    `);
    const now = clock.now();
    db.prepare(`INSERT INTO shelves (id, kind, name, created_at) VALUES (?, 'library', 'Library', ?)`).run(
      uuid7(ids, now),
      now.toISOString(),
    );
  },
};

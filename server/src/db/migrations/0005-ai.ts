// SPDX-License-Identifier: AGPL-3.0-only
// The provider layer and the searchable tier (M10): providers, model catalogue, role bindings, the
// instance budget with reservations, call records, passages and their vectors (ai-providers §7,
// ingestion ING-38 to ING-40, data model §10).
//
// Money is stored as integer micro-units of the one instance currency (1 unit = 1,000,000), so sums and
// reservations are exact. Secrets are not here: a provider names its secret in the secret store (P5).
import type { Migration } from "../migrations.ts";

export const m0005: Migration = {
  version: 5,
  name: "ai",
  up(db) {
    db.exec(`
      CREATE TABLE ai_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        adapter TEXT NOT NULL CHECK (adapter IN ('openai-compatible')),
        base_url TEXT NOT NULL,
        -- Send the request option that asks the provider not to store the request (AI-34).
        no_store INTEGER NOT NULL DEFAULT 0 CHECK (no_store IN (0, 1)),
        data_ack_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        data_ack_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- The model catalogue (AI-13). A seed entry (source 'seed') applies to any provider of its adapter
      -- serving that model name; admins edit seeds and add their own.
      CREATE TABLE ai_models (
        id TEXT PRIMARY KEY,
        adapter TEXT NOT NULL CHECK (adapter IN ('openai-compatible', 'in-process')),
        model TEXT NOT NULL,
        family TEXT,
        entry TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('seed', 'admin')),
        as_of TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX ai_models_name ON ai_models (adapter, model);

      -- One binding per role in Release 1 (AI-17), with optional explicit fallbacks (AI-31).
      CREATE TABLE ai_bindings (
        role TEXT PRIMARY KEY CHECK (role IN ('chat', 'extract', 'embed', 'judge', 'tts', 'align')),
        provider_id TEXT REFERENCES ai_providers (id) ON DELETE CASCADE,
        model_id TEXT NOT NULL REFERENCES ai_models (id),
        settings TEXT NOT NULL DEFAULT '{}',
        fallbacks TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      -- Budgets (AI-17): Release 1 has one instance budget per calendar month (UTC) with a hard stop.
      CREATE TABLE budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('instance', 'user')),
        user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
        period TEXT NOT NULL CHECK (period IN ('month')),
        unit TEXT NOT NULL CHECK (unit IN ('cost', 'tokens')),
        currency TEXT NOT NULL,
        limit_micros INTEGER NOT NULL CHECK (limit_micros >= 0),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        period_start TEXT NOT NULL,
        spent_micros INTEGER NOT NULL DEFAULT 0,
        reserved_micros INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE budget_reservations (
        id TEXT PRIMARY KEY,
        budget_id TEXT NOT NULL REFERENCES budgets (id) ON DELETE CASCADE,
        amount_micros INTEGER NOT NULL,
        owner TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        settled_micros INTEGER,
        settled_at TEXT,
        -- Set when the hold was released unsettled; a late settle still counts the spend.
        expired_at TEXT
      ) STRICT;
      CREATE INDEX budget_reservations_open ON budget_reservations (budget_id) WHERE settled_at IS NULL;

      -- Call records (AI-24, section 7): metadata only, never prompt or response content (AI-I5).
      CREATE TABLE call_records (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        role TEXT NOT NULL,
        binding_role TEXT,
        provider_id TEXT,
        adapter TEXT,
        model TEXT,
        purpose TEXT NOT NULL,
        purpose_ref TEXT,
        payer_user_id TEXT,
        book_id TEXT,
        input_tokens INTEGER,
        cached_tokens INTEGER,
        output_tokens INTEGER,
        tokens_exact INTEGER NOT NULL DEFAULT 0,
        estimated_micros INTEGER,
        actual_micros INTEGER,
        first_token_ms INTEGER,
        latency_ms INTEGER,
        outcome TEXT NOT NULL,
        finish_reason TEXT,
        retry_of TEXT,
        fallback_from TEXT,
        replayed INTEGER NOT NULL DEFAULT 0,
        request_hash TEXT
      ) STRICT;
      CREATE INDEX call_records_at ON call_records (at);

      -- Daily totals that outlive pruned records (AI-25).
      CREATE TABLE call_aggregates (
        day TEXT NOT NULL,
        role TEXT NOT NULL,
        model TEXT NOT NULL,
        purpose TEXT NOT NULL,
        payer_user_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cost_micros INTEGER NOT NULL,
        PRIMARY KEY (day, role, model, purpose, payer_user_id, outcome)
      ) STRICT;

      -- Characters per token observed per model, to calibrate token estimates (AI-15).
      CREATE TABLE token_calibration (
        model_id TEXT PRIMARY KEY,
        chars INTEGER NOT NULL,
        tokens INTEGER NOT NULL
      ) STRICT;

      -- Embedding spaces (AI-11): adapter:model@revision, with dimensions and normalisation.
      CREATE TABLE embedding_spaces (
        id TEXT PRIMARY KEY,
        adapter TEXT NOT NULL,
        model TEXT NOT NULL,
        revision TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        normalisation TEXT NOT NULL
      ) STRICT;

      -- Passages (data model §5, ING-38): contiguous block runs inside one section.
      CREATE TABLE passages (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        id TEXT NOT NULL,
        section_id TEXT NOT NULL,
        start_seq INTEGER NOT NULL,
        end_seq INTEGER NOT NULL,
        start_block_id TEXT NOT NULL,
        end_block_id TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        PRIMARY KEY (book_id, content_version, id),
        FOREIGN KEY (book_id, content_version) REFERENCES content_versions (book_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX passages_seq ON passages (book_id, content_version, start_seq);
      CREATE INDEX passages_text ON passages (text_hash);

      -- One vector per passage per embedding space; float32, little-endian.
      CREATE TABLE passage_vectors (
        book_id TEXT NOT NULL,
        content_version TEXT NOT NULL,
        space_id TEXT NOT NULL REFERENCES embedding_spaces (id),
        passage_id TEXT NOT NULL,
        vector BLOB NOT NULL,
        PRIMARY KEY (book_id, content_version, space_id, passage_id),
        FOREIGN KEY (book_id, content_version, passage_id) REFERENCES passages (book_id, content_version, id) ON DELETE CASCADE
      ) STRICT;

      -- Embeddings cached by (space, embedded-text hash) (ING-40), so re-imports and identical passages
      -- are not embedded twice.
      CREATE TABLE embedding_cache (
        space_id TEXT NOT NULL REFERENCES embedding_spaces (id),
        text_hash TEXT NOT NULL,
        vector BLOB NOT NULL,
        PRIMARY KEY (space_id, text_hash)
      ) STRICT;

      -- Capability status per book and facet (ingestion §6.4). M10 writes the 'passages' row; facets
      -- join at M15. 'active_space' and 'active_version' name the vector set searches use, which
      -- changes only when a complete new set exists (AI-12).
      CREATE TABLE facet_status (
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        facet TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'ready', 'failed', 'stale')),
        reason TEXT,
        content_version TEXT,
        space_id TEXT,
        active_version TEXT,
        active_space TEXT,
        ready_through INTEGER,
        stale_reasons TEXT NOT NULL DEFAULT '[]',
        -- The admin who approved a run that costs money; that run is charged to them (ING-14).
        approved_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, facet)
      ) STRICT;
    `);
  },
};

// SPDX-License-Identifier: AGPL-3.0-only
// The ingestion framework (M15; ingestion §7, data model §5 and §10): jobs, their steps and the step
// result cache, extraction runs, book knowledge (entities, aliases, same-as links, facts, snapshots),
// the registry's events and admin decisions, ingestion events, and the per-book tier override.
//
// Jobs: at most one non-terminal job per (book, kind, facet), enforced here (ING-2, RL4). A lease is a
// holder, the hash of its token, a fencing generation and an expiry (ING-4). `facet` is '' for kinds
// without one (passages, terms).
//
// Steps: every step of a job is listed when it is planned, with the steps it waits for. A completed step's
// validated result is cached in `step_results` under its inputs hash and kept across runs, so a resumed or
// repeated run makes no provider call for it (ING-3, ING-I6). `prefix_key` names the text before the
// step's horizon (and the facet, pass, prompt and model), so an estimate can count cached steps (ING-12).
//
// Knowledge: rows belong to an extraction run. Stamps and citations are stored as locators (block id and
// offset), never as points, so knowledge whose blocks are unchanged carries forward to a new content
// version (data model §2, ING-44). Exactly one run per book and facet is active for serving (ING-D3).
import type { Migration } from "../migrations.ts";

export const m0009: Migration = {
  version: 9,
  name: "ingestion",
  up(db) {
    db.exec(`
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        facet TEXT NOT NULL DEFAULT '',
        content_version TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('estimated', 'queued', 'running', 'succeeded', 'failed', 'cancelled')),
        options TEXT NOT NULL DEFAULT '{}',
        estimate TEXT,
        actual TEXT NOT NULL DEFAULT '{"calls":0,"tokensIn":0,"tokensOut":0,"micros":0}',
        pinned_bindings TEXT NOT NULL DEFAULT '{}',
        approved_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        approved_at TEXT,
        auto_approved INTEGER NOT NULL DEFAULT 0 CHECK (auto_approved IN (0, 1)),
        ceiling_micros INTEGER,
        lease_holder TEXT,
        lease_token_hash TEXT,
        lease_generation INTEGER NOT NULL DEFAULT 0,
        lease_expires_at TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        run_id TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX jobs_one_open ON jobs (book_id, kind, facet)
        WHERE state IN ('estimated', 'queued', 'running');
      CREATE INDEX jobs_state ON jobs (state, created_at);

      CREATE TABLE job_steps (
        job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
        step_key TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        deps TEXT NOT NULL DEFAULT '[]',
        prefix_key TEXT,
        model_step INTEGER NOT NULL DEFAULT 0 CHECK (model_step IN (0, 1)),
        inputs_hash TEXT,
        state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        cached INTEGER NOT NULL DEFAULT 0 CHECK (cached IN (0, 1)),
        calls INTEGER NOT NULL DEFAULT 0,
        cost_micros INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (job_id, step_key)
      ) STRICT;
      CREATE INDEX job_steps_prefix ON job_steps (prefix_key) WHERE state = 'done';

      CREATE TABLE step_results (
        inputs_hash TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        result TEXT NOT NULL,
        model TEXT,
        facet_version TEXT,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX step_results_book ON step_results (book_id);

      CREATE TABLE extraction_runs (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        facet TEXT NOT NULL,
        content_version TEXT NOT NULL,
        facet_version TEXT NOT NULL,
        extraction_version INTEGER NOT NULL,
        bindings TEXT NOT NULL DEFAULT '{}',
        state TEXT NOT NULL CHECK (state IN ('building', 'complete', 'failed', 'cancelled', 'superseded')),
        active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
        ready_through_seq INTEGER,
        job_id TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        superseded_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX extraction_runs_active ON extraction_runs (book_id, facet) WHERE active = 1;
      CREATE INDEX extraction_runs_book ON extraction_runs (book_id, facet, state);

      CREATE TABLE entities (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        payload TEXT,
        first_block TEXT NOT NULL,
        first_offset INTEGER NOT NULL,
        present_block TEXT,
        present_offset INTEGER,
        unit_first TEXT NOT NULL DEFAULT '{}',
        citations TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (run_id, id)
      ) STRICT;

      CREATE TABLE aliases (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL,
        text TEXT NOT NULL,
        learned_block TEXT NOT NULL,
        learned_offset INTEGER NOT NULL,
        unit_learned TEXT NOT NULL DEFAULT '{}',
        citations TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (run_id, entity_id, text)
      ) STRICT;

      -- A late reveal (ING-31): two entities shown to be the same at a point, never merged.
      CREATE TABLE same_as_links (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        entity_a TEXT NOT NULL,
        entity_b TEXT NOT NULL,
        learned_block TEXT NOT NULL,
        learned_offset INTEGER NOT NULL,
        citations TEXT NOT NULL,
        PRIMARY KEY (run_id, entity_a, entity_b)
      ) STRICT;

      CREATE TABLE facts (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        section_id TEXT NOT NULL,
        facet TEXT NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        entities TEXT NOT NULL DEFAULT '[]',
        learned_block TEXT NOT NULL,
        learned_offset INTEGER NOT NULL,
        citations TEXT NOT NULL,
        all_citations INTEGER NOT NULL DEFAULT 0 CHECK (all_citations IN (0, 1)),
        scope TEXT NOT NULL CHECK (scope IN ('bounded', 'hindsight')),
        provenance TEXT NOT NULL CHECK (provenance IN ('text', 'outside')),
        story_time TEXT,
        known_by TEXT,
        common INTEGER NOT NULL DEFAULT 0 CHECK (common IN (0, 1)),
        verified INTEGER CHECK (verified IN (0, 1)),
        PRIMARY KEY (run_id, id)
      ) STRICT;
      CREATE INDEX facts_section ON facts (run_id, section_id);

      CREATE TABLE snapshots (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        step_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        as_of_block TEXT NOT NULL,
        as_of_offset INTEGER NOT NULL,
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('book', 'unit')),
        unit_id TEXT,
        text TEXT NOT NULL,
        citations TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (run_id, id)
      ) STRICT;
      CREATE INDEX snapshots_step ON snapshots (run_id, step_key);

      -- How the registry was built (ING-29): creates, aliases, merges, same-as links and proposals.
      CREATE TABLE registry_events (
        run_id TEXT NOT NULL REFERENCES extraction_runs (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('create', 'alias', 'merge', 'split', 'same-as', 'proposal')),
        entities TEXT NOT NULL,
        evidence TEXT NOT NULL DEFAULT '{}',
        decided_by TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      ) STRICT;

      -- An admin's registry decisions (ING-29), kept per book and facet so they survive re-extraction;
      -- reverting one is recorded, never a delete.
      CREATE TABLE registry_decisions (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        facet TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('merge', 'separate')),
        subject TEXT NOT NULL,
        decided_by TEXT REFERENCES users (id) ON DELETE SET NULL,
        decided_at TEXT NOT NULL,
        reverted_at TEXT,
        reverted_by TEXT REFERENCES users (id) ON DELETE SET NULL
      ) STRICT;
      CREATE INDEX registry_decisions_book ON registry_decisions (book_id, facet);

      -- Rejections, lint hits and verification results, per run and step (ING-20, ING-26, ING-34).
      CREATE TABLE ingestion_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
        job_id TEXT,
        run_id TEXT,
        step_key TEXT,
        item TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('rejected', 'lint-hit', 'verified', 'unverified')),
        rule TEXT NOT NULL,
        detail TEXT,
        at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX ingestion_events_job ON ingestion_events (job_id);
      CREATE INDEX ingestion_events_book ON ingestion_events (book_id);

      -- Per-book override of the highest tier reached automatically (ING-11).
      CREATE TABLE book_ingestion (
        book_id TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
        auto_tier TEXT CHECK (auto_tier IN ('readable', 'searchable', 'full')),
        updated_at TEXT NOT NULL
      ) STRICT;
    `);
  },
};

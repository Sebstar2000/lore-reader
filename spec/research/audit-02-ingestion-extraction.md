# Audit 02: Ingestion and extraction

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does

Ingestion is a local-machine, offline-from-the-server pipeline with one canonical entry point (ADR-043): `npm run ingest:book` runs three steps. The steps are source preparation (EPUB, MOBI, PDF or TXT converted to a book manifest plus per-chapter text files), a Python enrichment step, and the layered TypeScript pipeline (`ingest-book-pipeline.ts`, layers 2 to 5).

- **BookNLP sidecar (ADR-015).** A one-shot Python CLI that runs at ingest time only, with no Python at serve time. It emits JSON for characters, coreference clusters, attributed quotes and event verbs. Its chapter token ranges were originally estimated from word counts. A later schema added exact chapter token ranges.
- **Enrichment (`enrich.py`).** Writes a per-book enrichment file. ADR-022 planned a heavy local ML stack (emotion classifier, dependency parsing, sentiment curves, topic clustering). ADR-043 deleted it because the runtime never used its output and it did not beat the simple path on chat grounding.
- **Layer 2, per-chapter LLM extraction.**
  - Input: chapter text, an "evidence packet" built from the BookNLP slice and enrichment, and the list of characters known so far.
  - Output: one structured JSON object per chapter, enforced by a response schema and validated by zod.
  - Contents: scenes as paragraph spans, characters, relationships with sentiment, beliefs with confidence and a correctness flag, per-character state (emotions, desires, intentions, knowledge summary), events with participants, locations, objects, a chapter summary and themes.
  - Robustness: a normalizer fills defaults and drops invalid items, and there is a repair-by-text retry fallback.
  - Cache: artifacts are keyed by content hash and schema version, written to files and a cache table.
  - Concurrency: chapters run in batches (default 5), and a batch sees only the characters known from earlier batches.
- **Materialization.** Each chapter is written idempotently into relational knowledge-graph tables (ADR-009): characters, locations, objects, relationships, beliefs, character states, events, scenes, scene-character links. Scenes get validated, contiguous paragraph spans (scene chunker, ADR-013).
- **Layer 3, post-processing.** Computes theme frequency curves, relationship arcs, belief evolution and event chains.
- **Layer 4, synthesis.** Writes arc summaries, a whole-book summary and character arc narratives.
- **Layer 5, embeddings.** Builds metadata-enriched scene strings and embeds them (ADR-014).
- **Book-level steps.** Quote and coref materialization (BookNLP quotes mapped to characters) and deterministic entity reconciliation.
- **Job tracking.** An `ingest_jobs` table with a unique partial index allows at most one running job per book. Each layer opens its own job row, and signal handlers mark the row cancelled. Python workers use a mirrored tracker, and the admin UI supervises and streams progress.
- **Cost controls.** `LORE_LLM_MAX_CALLS` hard-throws when exceeded, there is record/replay of calls, and there is a Gemini batch client (50% cost) that appears unused by the main path.
- **Delivery.** Books move to other environments only as `.lorebook` packages (ADR-024): book files plus book-scoped rows from a portable table list, with a sibling audio tar. Ingestion is laptop-only, and the hosted beta and the private server receive packages.

## What worked well

- **One canonical path.** Collapsing two parallel pipelines (ADR-043) removed drift and fabricated heuristic data.
- **Idempotent per-chapter materialization.** Chapter-scoped delete-then-insert allows re-extracting any chapter. Orphan pruning handles a shrunken chapter count.
- **Hash-plus-schema-version caching.** Cheap resume and cheap re-materialization without new LLM calls.
- **Structured output with a zod schema, normalizer and repair retry.** Malformed output was largely survivable.
- **Per-layer job rows** with a database-enforced single-runner rule, and the worker finalizing its own outcome. This survived supervisor restarts.
- **Hard LLM call budget that throws.** A silent degrade would corrupt downstream data, so the throw was the right call. Record/replay made tests free.
- **Precision-first reconciliation.** Deterministic name and alias clustering, because BookNLP's book-level coreference clusters proved too noisy and fused distinct people.
- **Ingestion alignment gate and summary-spoiler lint.** Both use source text as ground truth, which caught a real indexing bug.
- **Packages for transfer.** Separate databases per environment with explicit export and import were simple and safe.

## What was painful or fragile

- **Chapter indexing drift.** A junk table-of-contents blob became chapter 1. Scene rows were numbered 1 to 19 while the manifest and summaries were 1 to 18. The same off-by-one fooled both a human investigation and an LLM judge. Position stamps are only as good as the chapter list from the parser.
- **Facts are stamped at chapter granularity only.** Relationships, beliefs, states and events carry a chapter number, not a paragraph or scene position. Within-chapter spoilers cannot be bounded.
- **`first_chapter` was unreliable.** It lagged true first appearance because it is set by whichever extraction first saw a name. Reconciliation later lowers it to the earliest scene. Runtime availability sometimes used it and sometimes used hand-authored appearance data.
- **Source of hindsight leaks:**
  - One whole-book `description` field per character, generated from the full extraction, was injected into identity prompts at every chapter.
  - Chapter summaries were written by a model that recognised a famous book and added later events even though the prompt said not to.
  - Layer 3 and 4 outputs (arc type, overall delta, belief status, whole-book and arc summaries, character arc narratives) were computed over the whole book and stored as single rows. Whole-book belief text is still one row per book and can encode foreknowledge.
  - Arc and belief labels were only fixed later by recomputing at serve time.
  - The synthesis prompt even asks for "spoiler-rich" accuracy.
- **Prompt-only guards are weak.** The "no foreknowledge" instruction was too weak to beat the model's recall of a famous book. A post-hoc lint was needed, and a residual class of vocabulary bleed remains.
- **Cross-chapter coupling.** A batch of chapters in parallel sees stale known-character lists, so naming drifts, which the reconciliation pass later patches.
- **Quote and token alignment.** Quote-to-chapter mapping depends on estimated token ranges. The exact-range schema only partially landed, and the reconciler still estimates.
- **Documentation rot.** ADR-022's ML stack stayed documented after removal. Layer numbers 0 to 5 are inconsistent in docs, with layers 0 and 1 meaning BookNLP and enrichment in some places and being unsupported in the CLI.
- **Heavy local setup.** A multi-gigabyte model download and a Python virtual environment, with a laptop-class GPU assumption.
- **Dead code.** Unused batch client, local-extractor mode, and stage definitions for removed converters.

## Invariants that must hold

1. Every extracted fact carries the chapter (ideally scene/paragraph) in which the reader learns it, and nothing derived from later chapters is stored in a row that is served as bounded.
2. A single chapter index is shared by the manifest, scenes, summaries, facts and reader progress. A gate asserts this before a book is promoted.
3. A chapter is extracted from its own text only. Summaries and descriptions are chapter-local, and any whole-book artefact is explicitly marked unbounded (cf. summary scope values).
4. Extraction is idempotent and resumable: content hash plus schema version decide whether to redo a chapter.
5. At most one running job per book, enforced in the database. Terminal status is written by the worker.
6. The LLM call budget is a hard cap that throws, never a silent degrade.
7. Entity merges are conservative: when unsure, do not merge. A character's first appearance may only move earlier, never later.
8. Source text is ground truth for spoiler checks, not extracted metadata.
9. Packages are the only book transfer mechanism, and the package table list must include every book-scoped table.

## Keep

- Single canonical ingest command with per-stage job tracking and a DB-level single-runner rule.
- Structured output enforced by a schema, plus normalizer and repair retry.
- Content-hash and schema-version artifact cache, and idempotent chapter-scoped materialization.
- Relational knowledge graph in SQLite with a chapter number on every edge.
- Scene chunking with validated contiguous spans, and metadata-enriched embeddings.
- Hard LLM call cap and record/replay for tests.
- Conservative deterministic entity reconciliation.
- Alignment gate and source-text summary lint as pre-promotion checks.
- Package-based transfer with explicit portable table list.
- BookNLP as an optional one-shot ingest-time signal (quotes and coreference as corroboration, not ground truth).

## Drop

- The heavy local ML enrichers, the V1/V2 split and the local-extractor mode.
- Whole-book `description`, whole-book arc type and delta, and belief status as stored columns that are served.
- Whole-book and arc-full summaries generated with "spoiler-rich" prompts, unless clearly isolated in an unbounded tier.
- The unused batch client unless a real batch run is planned.
- Estimated chapter token ranges.
- Layer-number vocabulary with unsupported layers 0 and 1.

## Rethink

- **Position stamping.** Stamp every fact with a (chapter, paragraph or scene) position, and have the extractor cite the span where it is first established. Bounded reads then become a simple comparison. Add a deterministic verifier that each cited span exists and supports the fact.
- **Hindsight by construction.** Derive descriptions, arcs and belief status at read time from position-stamped events and states, or generate them incrementally (chapter N sees only summaries up to N-1 plus its own text), never from the full book. Keep a separate, clearly unbounded tier for explore-style features.
- **Famous-text recall.** Treat leakage from model memory as a measured risk: lint every generated string against source text up to its position (names, rare terms), and re-extract on failure. Consider an automated check as a gate rather than a manual script.
- **Sequential vs parallel extraction.** Parallel batches trade known-character consistency for speed. A pre-pass that builds a canonical character list from BookNLP plus the whole text (names only) could keep both.
- **Chapter model.** Detect and reject junk front matter at preparation, and separate reader sections from story chapters in one canonical manifest.
- **Where it runs.** Decide explicitly whether ingestion stays laptop-only. If the rebuild keeps a package workflow, version the package schema and validate it on import.
- **Cost.** Add a per-book spend estimate before a run, plus token-based, not only call-count, caps.
- **BookNLP value.** Measure whether its output beats a plain LLM pass for quote attribution before keeping a Python dependency.

## Key sources consulted (file paths only)

- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/RUNTIME-PATH.md
- /home/user/lore/docs/decisions/ADR-009-sqlite-knowledge-graph.md
- /home/user/lore/docs/decisions/ADR-010-booknlp-gemini-hybrid-extraction.md
- /home/user/lore/docs/decisions/ADR-011-bdi-character-state-snapshots.md
- /home/user/lore/docs/decisions/ADR-013-scene-based-chunking.md
- /home/user/lore/docs/decisions/ADR-014-gemini-embeddings-metadata-enrichment.md
- /home/user/lore/docs/decisions/ADR-015-booknlp-python-sidecar.md
- /home/user/lore/docs/decisions/ADR-022-full-local-ml-stack.md
- /home/user/lore/docs/decisions/ADR-024-split-runtime-dbs-lorebook-packages.md
- /home/user/lore/docs/decisions/ADR-043-single-canonical-ingest-path.md
- /home/user/lore/docs/specs/booknlp-output-utilization.md
- /home/user/lore/docs/architecture/context-assembly.md
- /home/user/lore/docs/log/2026-06-18-spoiler-leak-fixes.md
- /home/user/lore/docs/log/2026-10-27-wi-087-spoiler-label-bounds.md
- /home/user/lore/docs/work/WI-087.md
- /home/user/lore/scripts/ingest-book.sh
- /home/user/lore/scripts/ingest-book-pipeline.ts
- /home/user/lore/scripts/check-ingestion-alignment.ts
- /home/user/lore/scripts/lint-summary-spoilers.ts
- /home/user/lore/scripts/booknlp/README.md
- /home/user/lore/scripts/lib/book-package.ts
- /home/user/lore/scripts/migrations/013-summary-scope.sql
- /home/user/lore/scripts/migrations/021-ingest-jobs-single-running.sql
- /home/user/lore/src/lib/server/ingestion/schema.ts
- /home/user/lore/src/lib/server/ingestion/unified-extractor.ts
- /home/user/lore/src/lib/server/ingestion/synthesis.ts
- /home/user/lore/src/lib/server/ingestion/materialize-layer2.ts
- /home/user/lore/src/lib/server/ingestion/persistence.ts
- /home/user/lore/src/lib/server/ingestion/reconcile-entities.ts
- /home/user/lore/src/lib/server/ingestion/materialize-quotes.ts
- /home/user/lore/src/lib/server/ingestion/embeddings.ts
- /home/user/lore/src/lib/server/llm/budget.ts
- /home/user/lore/src/lib/server/gemini-batch.ts
- /home/user/lore/src/lib/server/admin/stage-registry.ts

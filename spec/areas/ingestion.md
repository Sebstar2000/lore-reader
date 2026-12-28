# Ingestion

Area spec. It turns canonical text into book knowledge: passages and embeddings, entities and aliases, facts, snapshots and the data behind the future-terms set. It owns the job and lease protocol that every heavy background task uses, and the extraction framework that facets plug into. It does not define any facet's schemas; those live in the genre profiles in [../genres/](../genres/).

## 1. Purpose and scope

**In scope**

- The job queue and lease protocol: enqueue, estimate, approve, lease, heartbeat, step results, complete, fail and cancel. Used by the in-process runner and by the optional worker.
- Capability tiers (`readable`, `searchable`, `full`) and per-facet status.
- Cost estimates before every run, and budget checks through the provider layer.
- The extraction framework: `local` and `progressive` passes (decision [D14](../decisions/D14-progressive-generation.md)), input assembly, validation, hindsight lint and materialisation.
- Passage building and embeddings.
- The entity registry, aliases and conservative merging.
- Deterministic quotation detection with speakers assigned by a model and then verified.
- The term index that feeds the future-terms set.
- Staleness and re-extraction; cross-book identity suggestions.
- Support for local models, and small instances that stop at `searchable`.

**Out of scope**

- Import, conversion and structure detection, owned by [library-and-import](library-and-import.md). Structure facets run at import.
- Facet schemas, prompts and cost figures, which live in the genre profiles.
- Bounded reads for reader-facing purposes, owned by [boundary-and-context](boundary-and-context.md).
- Narration steps, owned by [audio](audio.md); audio jobs use the protocol defined here.

## 2. Dependencies

**Foundation:** [data-model](../foundation/data-model.md) sections 2, 3, 5, 7 and 10; [invariants](../foundation/invariants.md); [glossary](../foundation/glossary.md); [facet contract](../genres/README.md).

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| **Job and lease protocol** (section 6.1) | audio, worker mode, [server-and-admin](server-and-admin.md) (admin job pages) |
| **Cost estimate** for a planned run (section 6.2) | web app, admin, audio |
| **Extraction framework** (section 6.3): pass execution, input assembly, validation, lint, materialisation | facets |
| **Capability and facet status** per book (section 6.4) | every AI feature, web app, Apple apps |
| **Term index** per book and content version (section 6.5) | boundary-and-context (future-terms set, B11) |
| **Identity suggestions** for collections | library-and-import (collections UI), boundary-and-context |

**Contracts this area uses**

| Contract | Owner | Need from it |
|---|---|---|
| Canonical text API: sections, blocks, units, points, content-version events | [library-and-import](library-and-import.md) | An event when a book is imported or its content version changes; per-section word counts |
| Facet contract: passes, schemas, cost models, dependencies, terms | [genres/README](../genres/README.md) | Declarations only; the framework schedules passes |
| Provider layer: `structured`, `embed`, `judge`; budgets, caps, pricing, context length, concurrency, record/replay | [ai-providers](ai-providers.md) | A pre-run budget check against an estimate; per-call refusal (RL3); a per-lease spending cap that can be enforced on a worker |
| Bounded data layer | [boundary-and-context](boundary-and-context.md) | A non-reader read at an explicit point and for an explicit extraction run, so step inputs reuse the same filter (ING-24) |
| Worker tokens, instance config, backups | [server-and-admin](server-and-admin.md) | Token issue, scoping and revocation; a backup before bulk deletes (RL6) |
| Eval harness | [quality-and-evals](quality-and-evals.md) | Framework suites and the measurement of model-memory leaks |

## 3. User stories

1. As an **admin**, I see what processing a book will cost and how long it will take before it starts, and I can approve it, cancel it or set a ceiling.
2. As a **reader**, I can read a book at once, search it soon after, and see clearly which AI features are still waiting and why.
3. As an **admin of a small instance** with no AI keys, I get search from the bundled embedding model and nothing tries to call a provider.
4. As an **admin with a GPU desktop**, I run a worker there so extraction and narration use local models, while the server stays the only writer.
5. As a **contributor writing a facet**, I declare passes, schemas and a cost model, and I get ordering, resume, validation, lint and storage for free.
6. As an **admin who upgraded a facet or changed a model**, I see which books are stale, what re-extraction would cost, and old data keeps serving until new data is ready.

## 4. Requirements

### Jobs and leases

- **ING-1** MUST: every heavy background task (embedding, extraction, term indexing, narration, alignment) is a Job ([data model §10](../foundation/data-model.md#10-users-library-and-jobs)) run through the protocol in section 6.1. No ingestion code calls a provider outside a leased job step.
- **ING-2** MUST: at most one non-terminal job per (book, kind, facet), enforced by a database constraint (RL4). Enqueueing a duplicate returns the existing job.
- **ING-3** MUST: a job is a list of steps, each with an inputs hash. The hash covers facet id and version, pass id, prompt version, model id and settings, and the exact input bundle. A completed step's result is cached under its hash. Resume and re-runs skip any step whose hash is cached, with no provider call.
- **ING-4** MUST: leases expire unless renewed by heartbeat. Each lease carries a fencing generation. The server rejects step results, completion or failure from a lease that is not current.
- **ING-5** MUST: cancel is cooperative and prompt. The next heartbeat or step upload returns `cancelled`. Completed steps stay cached.
- **ING-6** MUST: transient provider errors are retried inside a step with backoff. A step that fails a configured number of attempts fails the job with a coded, readable reason. The facet status becomes `failed`, and completed steps are kept.
- **ING-7** MUST: the in-process runner and the worker use the same protocol and the same runner code. The in-process runner can be switched off by config.
- **ING-8** MUST: a worker authenticates with a worker token issued by an admin. It leases only jobs whose pinned bindings (ING-12) it can serve. It fetches server-assembled input bundles, never the database, and uploads step results. The server validates and materialises them. The server is the only writer.
- **ING-9** SHOULD: a worker can be restricted by the admin to certain job kinds and to library books only, excluding private books (P2).

### Tiers and status

- **ING-10** MUST: a book's tier is derived. `readable` needs only canonical text. `searchable` needs current passages embedded with the current `embed` binding. `full` needs every enabled knowledge facet `ready` for the current content version. Each facet, and passages, has a status of `pending`, `running`, `ready`, `failed` or `stale`, with a reason and a `readyThrough` point (section 6.4).
- **ING-11** MUST: the instance has a setting for the highest tier reached automatically (`readable`, `searchable` or `full`), with per-book overrides. With no `extract` binding, passes that need a model stay `pending` with the reason "no extraction provider" and nothing that needs a model is enqueued; deterministic passes (for example scansion and rhyme in `poetics`, quotation detection, the term index) still run. R1 holds throughout.

### Cost and budgets

- **ING-12** MUST: every run starts as a plan with a cost estimate (RL3). Approval pins the plan to a binding set: provider and model per role. The estimate comes from each pass's cost model in the facet declaration, scaled by the words in the sections the run covers, priced through the provider layer, and reduced by cached steps. It is shown as a low-to-high range of calls, input and output tokens, money and expected duration.
- **ING-13** MUST: before a run starts, the provider layer checks the high estimate against every applicable budget. If it does not fit, the run is refused with a visible message. During the run, each call is still checked (RL3). A lease carries a spending cap that the worker's provider layer enforces. Worker calls report their costs, and those costs count against the instance's budgets.
- **ING-14** MUST: a run needs explicit approval unless its high estimate is at or below the admin's auto-approve threshold. The default threshold is zero money, so runs on the bundled embedding model or free local models start automatically. Auto-approved estimates are still recorded and shown.
- **ING-15** SHOULD: actual cost is recorded next to the estimate for each run, and the admin page shows the error between them, so facet cost models can be recalibrated.

### Extraction framework

- **ING-16** MUST: passes are declared `local` or `progressive` ([facet contract §3](../genres/README.md#3-extraction)). `local` steps run per section, or per window inside a section, and may run in parallel. `progressive` steps run strictly in reading order. Each `progressive` step sees only the previous snapshot or snapshots, plus the text after the previous `asOf` up to its own `asOf` (D14). The step boundary follows the facet's declared granularity: section end, unit end or every N blocks.
- **ING-17** MUST: every step has an **input horizon**, the latest point its input may cover. The framework, not facet code, assembles the input bundle. Every item in it has a stamp at or before the horizon: blocks, registry entries and aliases (by `learnedAt`), snapshots (by `asOf`), and facts from dependency facets (by `learnedAt`). For a `local` step, the horizon is the end of its section. For a `progressive` step, it is the step's `asOf`.
- **ING-18** MUST: the input text gives each block a short handle. The model cites a handle plus an exact substring. Code resolves the citation to a range. A citation that does not resolve is invalid. Models never produce locators or points.
- **ING-19** MUST: output scope is set by the framework from the pass declaration, never by the model. Passes in R1 produce only `bounded` data. A pass whose horizon is the end of the book (a hindsight pass) MAY be supported after R1. Its outputs are stamped `hindsight`, and they are never inputs to bounded passes (B4).
- **ING-20** MUST: structured output is validated against the facet's JSON schema. A normaliser and one repair retry are allowed. Items still invalid are rejected with a recorded reason, never silently repaired. If more than a configured share of a step's items is rejected, the step fails.
- **ING-21** MUST: facet dependencies are honoured. A facet that depends on another facet's output waits until that facet is `ready`, or SHOULD start a step once the dependency's `readyThrough` passes that step's horizon.
- **ING-22** MUST: step size adapts to the bound model's context length, reported by the provider layer. Oversized sections are split into ordered windows with a small overlap. Concurrency per binding respects the provider's limit.
- **ING-23** MUST: by default, knowledge passes cover counting sections. A facet may opt in to apparatus. A fact cited only in apparatus gets its point from the rounding-down rule ([data model §2](../foundation/data-model.md#2-canonical-text), B6).
- **ING-24** SHOULD: input assembly reads through the bounded data layer, using an internal boundary at the input horizon and the run being built. That keeps one filter implementation (see section 2).

### Validation (G6)

- **ING-25** MUST: every fact is checked before it is stored. Failures are rejected with a reason.

| Check | Rule |
|---|---|
| Schema | The payload matches the facet schema for its type |
| Citations exist | At least one citation. Each resolves in the run's content version and lies in the step's input text, or among the citations of an input item |
| `learnedAt` | At or after the end of the earliest supporting citation (or of the last citation the facet's rule requires). At or before the input horizon |
| Entities | Every referenced entity, and every `knownBy` entity, has `firstSeen` at or before the fact's `learnedAt` |
| Terms | The payload's text has no term from the term index whose first occurrence is after the fact's own `learnedAt`. A term's presence elsewhere in the step's input (for a `local` step, the rest of the section) is **not** an exemption (same rule as ING-34; review A3) |
| `storyTime` | Valid EDTF, if present |
| Support | Citations support the fact. This is checked by a verification call (`judge` or `extract` role) for the fact types the facet marks for verification, once per window (D28). The verifier rejects a payload that states anything the text does not support, and quotes the text each supported fact rests on; the fact's `learnedAt` moves to the end of the latest quote, so a fact cannot carry hindsight from later in its own section |

- **ING-26** MUST: support verification results are recorded per fact. Unsupported facts are rejected. The verification rate and the rejection rate are reported per run.

### Entity registry and aliases

- **ING-27** MUST: each book has an entity registry, namespaced by facet kind. Mentions are resolved per step to one of three outcomes: an existing entity, a new entity, or ambiguous. Ambiguous mentions create nothing until they are resolved.
- **ING-28** MUST: the registry is built in reading order by a cheap `progressive` registry pass (names, aliases and first points), before any `local` passes of the facets that use it (decision ING-D2). `local` steps receive the registry view as of their horizon.
- **ING-29** MUST: deterministic merging only joins names that normalise to the same full name, with titles and honorifics handled by language-specific rules. It never auto-merges on a bare surname or a bare given name. Uncertain merges become proposals that a model check or an admin resolves. When unsure, do not merge. Every merge and split is recorded and can be reversed.
- **ING-30** MUST: `firstSeen`, `firstPresent` and each alias's `learnedAt` may only move earlier. Every update takes the minimum.
- **ING-31** MUST: a late reveal is never a destructive merge. When the text shows at point R that two known entities are the same, a **same-as link** is stored, stamped `learnedAt` = R, with citations. Where a facet serves identity reveals, people the text names together are also asked about directly, apart from the registry pass; when it is not clear that the text up to the quoted words shows it alone, the link is stamped later, never earlier. Before R the entities stay separate in bounded reads. A destructive merge is allowed only for duplicates created by extraction when no reveal is involved.

### Quotations

- **ING-32** MUST: quotation spans come from a deterministic detector over blocks. The detector uses the book language's conventions (D07): straight and curly quotes, guillemets, dash dialogue, nesting, and quotes running over several paragraphs. Script blocks take the speaker from block attributes. Quotes are verbatim by construction.
- **ING-33** MUST: a model assigns speakers from the registry view, with the whole section in view. Each assignment is then verified: the speaker exists by that point; the speaker is plausible given who is present; and it does not conflict with the turn-taking pattern. Conflicting or low-confidence quotes are asked once more, then stored without a speaker. Quotations are stored as facts of a framework-provided type in the using facet's namespace (for example `narrative.quotation`). Their `learnedAt` is the point where the text establishes the speaker.

### Hindsight lint, terms and model memory

- **ING-34** MUST: every generated text field (snapshots, summaries, descriptions, and the free text in facts) is linted against source text. Lint finds any term from the term index whose first point is after the item's own `asOf` or `learnedAt`, whether or not the term is elsewhere in the step's input. A `local` step sees its whole section, so without this a fact stamped at paragraph 3 could name what paragraph 40 reveals (review A3). On a hit, the step is regenerated once with the hit named. If the hit persists, the item is rejected, and the boundary layer falls back to the previous snapshot. Every hit is logged.
- **ING-35** MUST: a deterministic term index is built per book and content version at the `readable` tier, with no AI. It holds proper names and rare terms (low frequency in the book and in a per-language reference list), each with its first point. At the `full` tier, the registry's names and aliases are added, along with the terms facets declare ([facet contract §4](../genres/README.md#4-boundary)).
- **ING-36** MUST: model memory of famous books is treated as a measured risk. Prompts supply only the text and tell the model to use only that text, as defence in depth. The lint is the control. Lint hit rates are reported per run and per model binding. A binding whose hit rate on the eval fixtures exceeds the facet's threshold is flagged for that facet.
- **ING-37** MAY (after R1): name masking, which replaces proper names with registry handles in step input, to reduce recall from memory. It is adopted only if evals show it lowers lint hits without hurting quality.

### Passages and embeddings

- **ING-38** MUST: passages are built deterministically as contiguous block runs inside one section. They are sized to the embedding model's input limit (built at M10 by characters, so passages do not depend on the model: at most 1,800, aiming for 600 to 1,200, about 400 tokens at most for a 512-token model; only counting sections give passages, B6). They never split a verse line, a speech or a short unit, and they prefer separator and scene breaks. A passage's id derives from its first and last block ids.
- **ING-39** MUST: the text that gets embedded may add metadata (section and unit titles). It never adds knowledge stamped after the passage's `endSeq`.
- **ING-40** MUST: the default `embed` binding is a small bundled in-process model (bge-small-en-v1.5 or gte-small class, MIT, licence: verify), recorded with model id and revision on every vector. Vectors are stored as float32 blobs in SQLite and searched in process, by exact cosine similarity over one book's passages (changed at M10 from sqlite-vec: a book has hundreds to a few thousand passages, which a scan covers in milliseconds with no native extension; sqlite-vec stays the option if collections need more). Embeddings are cached by (embedding space, embedded-text hash). Changing the `embed` binding marks passages `stale`.

### Materialisation and staleness

- **ING-41** MUST: each execution of a facet's passes for a content version, with pinned bindings and facet version, is an **extraction run**. Materialisation is idempotent per (run, section) and per (run, snapshot key). It is a transactional delete-then-insert from cached step results, so it can be repeated with no model calls.
- **ING-42** MUST: on a book's first run, data becomes servable progressively up to `readyThrough`. On later runs, the previous active run keeps serving, marked `stale`, until the new run completes. Then the active run switches atomically. Old run data is removed afterwards as a bulk operation under RL6.
- **ING-43** MUST: a facet becomes `stale` when any of these change: the facet's version, where the facet marks the change as needing re-extraction; the model bound to a role it uses; or the content version. Stale facets are never re-run automatically above the auto-approve threshold. The admin sees the affected books and the estimated cost to refresh them.
- **ING-44** MUST: knowledge is served in a content version only if every stamp and citation it carries resolves there (data model §2: stamps are locators). After a content-version change, knowledge whose blocks are all unchanged is carried forward without re-extraction; knowledge citing or stamped at a changed or removed block is dropped and its sections re-run; progressive passes re-run from the first changed section onward ([library-and-import](library-and-import.md) §6.4). A structure-only change (LIB-41) re-runs nothing but unit, apparatus and counting assignments, except passes that read blocks moving into or out of counting text. The run for the new version reuses cached steps wherever inputs are unchanged. Nothing with an unresolved stamp is served. User data is remapped by library-and-import and never touched here (P3).

### Cross-book identity

- **ING-45** MUST: when two books are in a collection and both have registries, the framework suggests identity links using each facet's matching rule (normalised names, alias overlap, kind, embedding similarity of registry descriptions), with a confidence. Links above the facet's high threshold are confirmed automatically. Others are queued for the owner or an admin. Entities are linked, never merged, across books. Suggestions are not reader-facing reads; serving stays bounded per member (B7).

## 5. Invariants

**Foundation invariants this area enforces:** B4 (main test owner), G6 (main test owner), RL4 (main test owner), RL2 and RL3 (every call goes through the provider layer with estimates first), RL1 (ingestion is never needed to read), P3 (never touches user data), C4 (book text goes only to configured bindings and workers), and it supplies the data for B11.

**Area invariants**

| Id | Invariant |
|---|---|
| ING-I1 | **Input horizon.** No step input contains a block, registry entry, alias, snapshot or fact stamped after the step's input horizon. |
| ING-I2 | **Framework-assembled input.** Facet code receives input bundles. It never queries stored knowledge itself. |
| ING-I3 | **Single writer.** Only the server writes book knowledge. Workers and runners submit step results through a current lease. |
| ING-I4 | **Monotonic first points.** `firstSeen`, `firstPresent` and alias `learnedAt` never move later. |
| ING-I5 | **No reveal by merge.** Identities revealed late are same-as links stamped at the reveal, never merges. |
| ING-I6 | **Idempotence.** Re-materialising a run from cached results yields identical knowledge. Re-running with all steps cached makes no provider call. |
| ING-I7 | **Scope from declaration.** The scope of stored data (`bounded` or `hindsight`) comes from the pass declaration, never from model output. |

## 6. Interfaces and contracts

### 6.1 Job and lease protocol

| Operation | Input | Output | Errors and semantics |
|---|---|---|---|
| `plan` | book, kind, facet (optional), options | job in state `estimated`, with an estimate | `no_binding`, `tier_capped`. Returns the existing non-terminal job if there is one (ING-2) |
| `approve` | job id | job `queued`, with bindings pinned | `budget_exceeded` (estimate check), `forbidden` |
| `lease` | runner or worker id, capabilities (roles, model ids, job kinds) | lease: job id, lease token, generation, expiry, next step keys, spending cap; or none | Only jobs whose pinned bindings match the capabilities |
| `input` | lease token, step key | input bundle (blocks with handles, registry view, snapshots, dependency facts, schema, prompt) | `lease_lost`, `cancelled` |
| `heartbeat` | lease token, progress | new expiry, or `cancelled` | `lease_lost` |
| `submitStep` | lease token, step key, raw result, cost records | accepted, with validation summary | `lease_lost`, `cancelled`, `stale_inputs` (content version changed), `validation_failed` |
| `complete` | lease token | job `succeeded`; active run switched | `incomplete_steps`, `lease_lost` |
| `fail` | lease token, code, message, retryable | job `queued` (retry) or `failed` | |
| `cancel` | job id | job `cancelled` | Idempotent |

Job states: `estimated` → `queued` → `running` → `succeeded` | `failed` | `cancelled`. When a lease expires, the job returns to `queued` and its attempt count rises.

### 6.2 Cost estimate

`estimate(book, facets, bindings) → { calls, tokensIn, tokensOut, money: {low, high, currency}, duration, cachedSteps, perFacet[] }`. Pricing, budgets and local-model throughput come from the provider layer.

### 6.3 Facet-facing framework

A facet supplies the declarations in the [facet contract](../genres/README.md) and one handler per pass: `(inputBundle) → structured request`, plus an optional normaliser. The framework does the scheduling, input assembly, provider calls, citation resolution, validation, lint, quotation detection, registry updates and materialisation.

### 6.4 Capability

`capability(book) → { tier, contentVersion, passages: Status, facets: { [facetId]: Status } }`, where `Status = { state, reason, readyThrough, activeRun, staleReasons[], jobId }`.

### 6.5 Term index

`terms(book, contentVersion) → [{ term, normalised, kind: name | alias | rare | facet, firstPoint, entityId? }]`. The boundary layer derives the future-terms set for a boundary as the terms whose `firstPoint` is after it.

## 7. Data model sketch

These are refinements of the foundation. New records are marked *new*.

| Record | Fields |
|---|---|
| Job (refined) | adds: `contentVersion`, `runId`, `pinnedBindings`, `approval` (by, at, auto), `estimate`, `actual`, `lease` (holder id, token hash, generation, expiry), `progress` (steps done and total, `readyThrough`), `error` (code, message, retryable) |
| JobStep *new* | job id, step key (pass, section or window, index), inputs hash, state, attempts, cost |
| StepResult *new* | inputs hash (key), raw validated output, model, facet version, created. Kept across runs |
| ExtractionRun *new* | id, book, facet, content version, facet version, bindings, state, active flag, started, completed |
| FacetStatus *new* | book, facet (or `passages`), state, reason, active run, `readyThrough`, stale reasons |
| Entity, Alias, Fact, Snapshot, Passage (refined) | add `runId` and `contentVersion`. Passage adds `embedModel` and revision |
| SameAsLink *new* | entity a, entity b, `learnedAt`, citations, run |
| RegistryEvent *new* | run, kind (`create`, `merge`, `split`, `alias`), entities, evidence, decided by (`rule`, `model`, admin user) |
| TermIndexEntry *new* | book, content version, term, normalised form, kind, first point, entity id |
| IngestionEvent *new* | run, step, item, kind (`rejected`, `lint-hit`, `unverified`), rule, detail |
| IdentitySuggestion *new* | entity ids, score, rule, state (`suggested`, `confirmed`, `rejected`), decided by |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

- **ING-D1. One runner, one protocol.** The in-process runner leases jobs exactly as a worker does. The alternative, a direct in-process path, is faster to write but gives two behaviours to test. Recommended and adopted.
- **ING-D2. Registry pass first.** A cheap `progressive` registry pass runs in order, then `local` passes run in parallel against the registry view as of their horizon. The alternatives were parallel batches with stale registries (the v1 drift) or making every pass progressive (slow). This keeps both speed and consistency.
- **ING-D3. Runs switch atomically.** A re-extraction never mixes versions while serving. The cost is storage for two runs for a while.
- **ING-D4. Auto-approve threshold defaults to zero money.** This keeps RL3, because the estimate is always produced and shown, and it lets free runs (bundled embeddings, local models) proceed without a click.

**Open, with recommendations**

- **ING-O1. Serving after a content-version change.** **Settled** (2026-12-13, review A5): stamps are locators, so knowledge on unchanged blocks carries forward and is served at once; knowledge on changed blocks is dropped and its sections re-extracted (ING-44). Neither earlier option survives: option A switched every AI feature off for a typo fix or a section-role correction, and option B remapped stamps in the unsafe direction.
- **ING-O2. Default support verification.** Verify all facts, or only the types each facet marks. *Recommend* that R1 facets mark every type that voices quote or rely on, using a cheap model. Measure the cost and the rejection yield on fixtures.
- **ING-O3. Optional NLP plug-ins** (for example GLiNER, Apache-2.0 weights, licence: verify; BookNLP's weights licence is unclear). *Recommend* none in the core. Revisit after R1 as optional corroborating signals behind the same validation.
- **ING-O4. Hindsight passes** for a later second-reading mode. *Recommend* deferring to after R1. The facet contract would then need a third pass kind, or a scope field on passes.

## 9. Lessons from v1

- Three index spaces caused the worst bugs. Stamp everything with points in one coordinate system, and resolve citations in code.
- Whole-book descriptions, arcs and summaries leaked spoilers. Build snapshots progressively and stamp scope from the declaration.
- Telling a model "no foreknowledge" did not stop it recalling famous books. Lint generated text against source text, and measure.
- Parallel chapter batches with stale name lists split and fused entities. Build the registry in order, and merge conservatively.
- A first appearance set by whichever step saw the name first was unreliable. Take the minimum, from source text.
- Hash-plus-version caching, idempotent per-section writes, a database-enforced single runner and a hard call cap that throws all worked. Keep them.
- Estimated token ranges for quote mapping drifted. Quote spans come from deterministic detection over canonical blocks.
- A heavy local ML stack whose output the runtime never used cost a lot for nothing. Add a signal only when evals show it helps.

## 10. Acceptance criteria and evals

Deterministic, run in CI with record/replay and public-domain fixtures:

1. Killing the runner mid-job and restarting resumes from the first incomplete step. Completed steps make zero provider calls.
2. Two runners racing for one job: exactly one gets the lease. A result submitted with a superseded generation is rejected.
3. An instrumented test asserts ING-I1 for every step of every R1 facet on the fiction and philosophy fixtures.
4. A fact with no citation, a citation that does not resolve, or a `learnedAt` before its earliest citation is rejected (G6).
5. A future name planted in a recorded snapshot is caught by the lint. The snapshot is not stored, and an event is logged.
6. Fixtures with shared surnames and a late reveal: no auto-merge on a bare surname, and the reveal is stored as a same-as link at the reveal point.
7. The quote detector meets profile-set precision and recall on fixtures, including multi-paragraph and nested quotes.
8. Materialising the same run twice gives identical rows (ING-I6).
9. A planned run whose estimate exceeds the budget is refused before any call. A run that hits the per-lease cap stops with a visible reason.
10. An instance with no providers configured imports a fixture and reaches `searchable` with no outbound network call.
11. A worker run and an in-process run of the same recorded job produce identical knowledge.
12. On fixtures, the high estimate covers the actual cost and the low estimate is within a factor of two of it. The thresholds are recorded as baselines.

Judged and measured (harness in [quality-and-evals](quality-and-evals.md)): lint hit rate per binding on famous public-domain fixtures; quote attribution accuracy; rejection rate and support-verification yield; merge precision. Each facet's extraction quality thresholds are set in its genre profile.

## 11. Out of scope or later

- After R1: hindsight passes and the second-reading mode; name masking; optional NLP plug-ins; provider batch APIs for cheaper bulk runs; several workers sharing one job; quotation conventions for languages other than English tested end to end (the design is language-neutral now).
- Never: training or fine-tuning on book text (C4).

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Extraction run** | One execution of a facet's passes against one content version, with pinned bindings and facet version. Exactly one run per facet is active for serving. |
| **Input horizon** | The latest point any input to an extraction step may cover. |
| **Lease** | A time-limited, fenced claim by a runner or worker on a job. It is renewed by heartbeat. |
| **Same-as link** | A link stamped with `learnedAt` showing that two entities in one book are the same, revealed at that point. |
| **Term index** | Per book and content version: names, aliases and rare terms with their first point. The future-terms set is derived from it. |
| **Ready through** | The point up to which a facet's data is complete for its run. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M10 Provider layer and searchable tier | ING-38 to ING-40 |
| M15 Ingestion framework | ING-1 to ING-7, ING-9 to ING-37, ING-41 to ING-44 |
| M23 Collections and collection-scoped voices | ING-45 |
| After Release 1 | ING-8 |

### Built at M15 (2026-12-16)

Code in `server/src/ingestion/` (`jobs.ts` job protocol, `runner.ts` in-process runner, `estimate.ts`, `registry.ts` facet registry, `extraction.ts` extraction job kind, `steps.ts` bundles, requests and validation, `entities.ts` registry, `quotes.ts` quotation detector, `knowledge.ts` stored knowledge and the `KnowledgeSource`, `terms-kind.ts`, `service.ts`), `server/src/routes/ingestion.ts` and migration `0009-ingestion`. Tests beside them, in `server/src/journey.test.ts`, and the QA-20a suite in `evals/src/hindsight.test.ts`. No facet module ships yet: `narrative` arrives at M16 and `ideas` at M21; tests use a small stand-in module (`server/src/testing/ingestion.ts`) and a fake model that answers from the request.

- **ING-1, ING-7**: passages (M10), the term index (M12) and extraction are all job kinds on one protocol and one runner. Deterministic steps (the term index, quotation detection) are computed by the server inside `input` and stored like any step; model steps go through a runner executor. The runner can be switched off with `ingestion.runner = false`.
- **§6.1 additions**: `release` (a runner stopping on purpose hands its job back at once, not counted as an attempt) and `reclaim` (at start, jobs leased by an earlier in-process runner of the same instance are requeued at once: one process opens the database, so that runner is gone). Every requeue moves the fencing generation. `tier_capped` is not an error: below the automatic tier nothing is planned and the facet shows reason `auto-tier`; an admin's explicit plan is not capped. `stale_inputs` is returned when a re-assembled input no longer matches the step's hash.
- **ING-3, RL4**: steps carry an inputs hash over the whole bundle (facet and version, pass, prompt version, model, horizon, text, registry, snapshots, facts). Results are cached in `step_results` under it and kept across runs, so a resumed or re-run job sends no finished step to a model. A job killed mid-run resumes on restart with only unfinished steps (M15 done-when 2).
- **ING-12 to ING-15**: estimates are per pass from the facet's cost model plus a fixed per-call overhead for model calls (instructions, registry, smallest answer: 400 input and 150 output tokens by default, a facet may override; embedding batches add none), minus steps already cached by prefix key. Approval checks the high estimate against the instance budget and pins bindings. The lease's spending cap is the high estimate plus the worst case of the run's largest call, and the provider layer refuses a call before it is sent when the money already spent plus that call's worst case would pass the cap. A step's largest call is sized as the layer prices it (3 characters a token, 1.1 margin): its text, plus the counting text up to its horizon as a bound on the registry, snapshots and facts it carries, plus rules and a regeneration's previous answer, and never more than the model's context window. Verification goes in calls of at most 20 candidates with 4,000 characters of preceding text each. An admin ceiling replaces that room, so a ceiling set at the high estimate alone can refuse the run's later calls. `ingestion.autoApproveMaxCents` (default 0) sets the threshold. Runs are charged to the approving admin, or to the book's owner when auto-approved. The job report shows actual against estimate.
- **ING-16 to ING-24**: step keys `reg` (registry, progressive per section or window), `same` (the same-person check, since 2026-12-28), `loc` (local passes), `prog` (progressive passes at section ends or every N blocks), `ver` (support verification), `qd` (deterministic quotation detection) and `spk` (speaker assignment). Window size comes from the bound model's context length. Bundles are assembled through the bounded data layer over the run being built, with an internal boundary at the step's horizon (ING-24).
- **ING-20, ING-25**: invalid items are rejected one by one with a recorded reason (schema, citations, learned-at, entities, story-time, terms, support); a fact, update or snapshot that does not fit its schema costs only itself, and the provider layer's one schema repair is kept for an answer whose overall shape is wrong. Slips that lose nothing are read as meant: an entity written as an object holding only its handle, citations put inside the payload, snapshots put among the facts, keys the schema does not name (dropped), another item's key before a sentence. A snapshot's point is the step's horizon, so a citation of it that does not resolve is dropped, with the reason recorded, and the snapshot is rejected only when fewer than half resolve. An answer cut off by the length limit is a failed attempt that is tried again, up to the step's attempts. A citation resolves to the **last** occurrence of its quote in the cited block, so an ambiguous quote stamps later, never earlier. A step fails when more than the facet's `rejectShare` (default half) of its items is rejected.
- **ING-27 to ING-31**: names normalise with English honorifics and suffixes; a bare single name matching part of a known name is a proposal and creates nothing until an admin (or a later model `aliasOf`) resolves it. A model `aliasOf` may name a known entity's handle or a name earlier in the same answer; it is refused when the name shares a word with somebody else and none with its target. For kinds of people (`EntityKindDecl.people`), a new name that ends like a known one is asked about once more, only as pairs, before it makes a second entity: a yes counts only with a quote that shows it where the name is first read, so an identity the text gives later is never learned early (ING-31). A description with no name in it ("the doctor") is an alias only where the model says so, never by its words alone (2026-12-24: the first live run made several people each of a novel's main characters). Admin decisions (`merge`, `separate`, revertible) re-materialise from cached results with no model call. Same-as links are stored with their reveal point; since M16 a facet can serve them as facts (`sameAsFact`). An entity's payload comes from its first mention.
- **ING-32, ING-33**: quotations are stored as `<facet>.quotation` facts. With no `extract` binding they are stored speakerless.
- **ING-34, ING-36**: every generated text field is linted against the term index at its own stamp; the first hit asks for one regeneration naming the terms, a second hit rejects the item. Lint hits are counted per run in the job report; per-binding rates and flags arrived with M16 (the flag on a live fixture run is still open in the ledger).
- **ING-35**: the term index now holds rare terms too: words written in lower case, at least 6 letters, at most twice in the book's counting text, that are neither in the language's reference list nor an inflection of a word in it. Rare terms match in any case. English is the only reference list in R1 (D07): `server/src/boundary/reference/en-common.bin`, 4-byte hash prefixes of the words that appear in lower case in at least 3 of 200 public-domain Project Gutenberg books (rebuilt by `tools/terms/build.ts`). Books in other languages get names only. Registry names and aliases and facet-declared terms are contributed as runs materialise. The builder version moved to 3 (4 since 2026-12-24, when note marks stopped counting as part of a word; 5 since 2026-12-26, when shortened forms such as "I'm" stopped counting as names), so every book's index is rebuilt once.
- **ING-41 to ING-44, LIB-43**: materialisation is delete-then-insert per (run, section) and per (run, step), and repeating it gives identical rows. A first run serves up to `readyThrough`; later runs leave the previous run serving until an atomic switch. A new content version cancels open extraction jobs for the old one and marks ready facets `stale`; knowledge whose blocks are unchanged keeps serving by locator. A structure-only change (LIB-41) that moves no block into or out of counting text builds the new run entirely from cached steps; such a free refresh runs even above the automatic tier, because it calls no model (ING-43's threshold is money, and it costs none) (M15 done-when 3). Superseded runs are purged after `ingestion.supersededRetentionDays` by the daily job, after a backup (RL6).
- **ING-9**: `lease` accepts job kinds, model ids and `libraryOnly`; the worker that uses them comes with ING-8.
- **Approval preview** (since M28a): `GET /api/v1/admin/ingestion/jobs/{jobId}/preview` lists every target a waiting run's text may go to (each pinned role's primary and fallbacks, with provider, model and whether it is inside Lore or at a loopback address) and a revision over the plan, its estimate and those targets. Approval may send that `revision`; if it is no longer current the approval is refused with `ingestion.plan-changed`. Approval pins each role's primary and fallbacks, and the runner's calls carry the pins: a call whose live binding no longer matches is refused (`NotConfigured`), and only pinned fallbacks are tried. The lease's spending cap holds each call's worst case until it settles, so parallel steps cannot spend the same room, and each step reports only what its own calls settled.
- **Admin interface** (since M28a the page `/admin/jobs` lists, approves and cancels jobs; the rest stays API-only until M28): `GET /api/v1/admin/ingestion/jobs[/{jobId}]`, `POST …/approve` (optional `ceiling`) and `…/cancel`, `GET /api/v1/admin/ingestion/stale`, `PUT /api/v1/admin/books/{bookId}/ingestion` (tier override), `POST /api/v1/admin/books/{bookId}/ingestion/{facet}/plan`, and the registry proposals and decisions under `/api/v1/admin/books/{bookId}/registry/{facet}`. Per-book routes answer `book.not-found` for a private book of another user. `GET /api/v1/books/{bookId}/capability` adds `facets`.

### Built at M16 (2026-12-18)

The first real facet module, fiction's `narrative` (see [fiction](../genres/fiction.md) "Built at M16"), needed these framework additions, each declared by the module and generic to any facet:

- **Entity references in payloads** (`FactTypeDecl.entityFields`): fields ending in `Id` or `Ids` hold entity handles. Validation resolves them to ids, rejects an unknown handle or one first seen after the fact's `learnedAt`, and adds them to the fact's entities. Admin merges apply to them like to entities.
- **`knownBy` modes and `common`** (`knownByModes`, `common`, data model §5): with modes declared, each entry must carry one; entries keep their citation and are never stamped before their fact. Every property of a fact item is now required in the output schema, with empty values for none, for providers with strict structured output.
- **Deterministic derivations** (`deriveKnownBy`): a pure function over one section's kept facts (after support checks) adds `knownBy` entries at materialisation (ING-I2 holds: it sees only those facts).
- **Presence** (`presence`): facts of a declared type are the only source of `firstPresent` and, per unit, `unitFirstPresent` (the registry's mark is ignored for that facet), derived when knowledge is read.
- **Same-as facts and reveal pairs** (`sameAsFact`, `reveals`): same-as links are served as facts of the declared type from the end of the revealing block, and reveal pairs (BND-29a) are derived per content version (`KnowledgeStore.reveals`) from all of a run's rows, past a first run's `readyThrough`, joined to any recorded in `reveal_pairs`. Late aliases are pairs too, with the alias's forms matched as written (`RevealPair` member `{ names }`).
- **Typed statements** (`statement`): a facet states each fact type with a placeholder per entity (`{{id}}`); `FactItem.template` carries it and the bounded layer serves it with names at the boundary.
- **Knowledge updates** (`PassDecl.updates`, progressive passes only): the step sees up to `max` (default 30) earlier checked facts of the declared types about entities its text names, by handle, and may record cited updates: entities who learn one (with a declared mode) or that it becomes common knowledge. Stored as `<facet>.knowledge-update` facts (rejected when cited before the fact itself), checked when `verify` is set, and folded into the named fact when served: a `knownBy` entry, or `FactItem.commonAt`. A served fact keeps one `knownBy` entry per entity and mode, the earliest.
- **Support checks** ([D28](../decisions/D28-checks-per-window-with-quoted-evidence.md)): a pass may declare `verifyCost`; the default is one call per window. The verifier reads the window and up to 4,000 characters before it, and gets each fact's typed statement with names as of its stamp, and each model-given `knownBy` entry and `common` flag as a claim of its own, in calls of at most 40 candidates. A supported verdict quotes its evidence in the window; a verdict without resolvable evidence, or (for a fact not composite) with evidence in another unit, is unsupported. A fact's stamp moves to the end of its latest evidence, which joins its citations; a `knownBy` entry is never before its fact; `common` holds only with evidence at or before the fact's stamp. A fact keeps only the entries and flag that were upheld. Prompt version `verify-4`.
- **Answer keys** (D28): a pass whose fact types link facts (`factRefs`) gets `answerKeys`: each item carries a key (`c1`), and a reference may name an item of the same answer by key, taking on its support. A reference to an item that verification drops is cleared at materialisation.
- **ING-36**: `IngestionService.lintRates({ facet?, bookIds? })` gives lint hits per eligible step for each facet and pinned `extract` binding (provider and model, so one model id behind two providers counts apart), over finished jobs. Eligible steps are uncached extraction model steps that finished, or failed after the lint caught them; support checks never count. `bookIds` limits the cohort, so the eval tool reports its own fixture's run. A binding is flagged above the facet's `lintThreshold` (default 0.1, provisional until live runs calibrate it). The admin pages (M28) show it.
- **ING-33**: quotation payloads add `attribution` (`explicit` only when the cited evidence names the speaker) and `confidence`.
- **ING-13, ING-15 (spend)**: a job's `actual` comes from the provider's call records for the job (every call once, retries, repairs and regenerations included; calls refused before sending are counted apart as `refused` and cost nothing), and each step's cost from its own calls, so parallel steps are never counted twice. The lease's spending cap holds each admitted call's worst case until it settles, so parallel steps cannot together pass it, and the job's call cap counts calls already made when a job is leased again.
- **ING-15 (tool)**: `pnpm evals extraction --fixture <id>` runs a facet on a fixture in a disposable instance and reports the estimate and the cost per 100,000 words: offline with the facet's scripted stand-in (exact prompt sizes, extraction priced at the `chat` profile's rates and checks at the `judge` profile's; a facet with no stand-in has no dry run), or live under a budget and call cap, recorded to a cassette with a record-time report beside it that a replay shows (a replayed call costs nothing). Each run reports coverage read through the bounded layer (sections ready, failed steps, what is served at the end of the book) and the run's lint rate and flag.


### Same-person check (2026-12-28)

The registry pass often missed the one link that matters most in a story with a hidden identity: it lists every name of a chapter and mentions identity in passing (missing in 1 of 2 full live runs of *Jekyll and Hyde*). In a live trial on six reveals in public-domain books, a short passage with a direct yes or no question found five where they happen and the sixth one passage late, with no false yes in the 54 passages before a reveal.

- **Steps** `same:<section>:<window>`, for any facet with a registry and a `sameAsFact`, over windows of about 1,000 words (`samePromptVersion`). Each waits for the registry of its section and for the `same` step before it; no other step waits for it, though a section counts as ready only with its checks done, so a reveal is screened (FIC-6) as soon as its section is served.
- **Question**: every pair of known people (`EntityKindDecl.people`, as of the window's end) whose names are both in the window and who are not linked yet, closest first, at most 40. A pair the registry pass claims to be one in this window goes first, even if the window names only one of them. A description without a name ("the doctor") does not count as a name. With no pairs the step is computed without a model.
- **Where a yes is learned (B4)**: it needs a quote found in its block; a misquote is asked once more, then dropped. The question is then asked again with the text cut after the quoted block, each person given only by names learned by then. A second yes stamps the link there; otherwise it is stamped at the window's end, which is later and so safe. In text with units, the second question sees only the quoted unit, and an unconfirmed yes from a window of several units is dropped (D28).
- **Storage**: the ops join the registry's when it is replayed. The registry pass's own claims are never links where these steps exist, only questions for them: in the live run of 2026-12-28 it named the reveal's wrong person. A run planned before these steps existed keeps its claims. Stale answers cannot land: a step's input hash covers its text, the people and names known, and the pairs left to ask.
- **Books prepared before**: they keep serving as they are and are not marked stale. Preparing one again reuses its cached steps and pays only for these.
- **Known limit**: a reveal that names only one of the two in its window ("It was I") is found in the first later window that names both.
- The lint rate (ING-36) leaves these steps out: they write no text of their own.
- **Live run (2026-12-28, *Jekyll and Hyde*, DeepSeek V4.1 Flash)**: the import check got the kind of book and 14 of 14 sections right for under 0.001 USD; preparing the book cost about 0.08 USD, of which this check is about 0.005. The first run linked Hyde to Utterson (a claim of the registry pass) and found the real link one chapter late. With claims asked about, and the question saying that a passage may show it in steps (`same-2`), a second run linked Hyde and Jekyll at the end of the chapter that reveals it and nobody wrongly; the new question gave no false yes on 20 earlier passages, asked twice.

### Built at M17 (2026-12-21)

Fiction's snapshots (see [fiction](../genres/fiction.md) "Built at M17") needed these, each generic to any facet:

- **Snapshot subjects** (`SnapshotKindDecl.subjects`): a kind is about the book (the default) or about one entity of declared kinds. The registry refuses a module whose subjects name an undeclared entity kind, or a pass that writes an undeclared kind. Validation rejects a snapshot whose subject does not fit its kind, and an entity subject first seen after the step's horizon. The prompt says, per kind, whether it is about the book or one entity by handle.
- **Previous snapshots by named entity**: a progressive step gets the previous book snapshots and those about the entities its text names (by name or alias), not every entity's, so the input grows with the step, not with the cast.
- **Book-voice kinds** (`SnapshotKindDecl.bookVoice`, `FacetRegistry.bookVoiceSnapshots()`): book-subject kinds become the book voice's persona snapshots, entity-subject kinds its `namedSnapshots` (served for entities the question names). Conversation and the admin dry run take the plan from the registry.
- **Lint inside known terms**: the extraction lint skips a future term whose match lies inside a longer in-bounds term (see boundary-and-context, BND-26 shields).
- **ING-15 (step cost)**: a regenerated or rejected attempt's calls and cost count for the step as well as the job, so each step's cost adds up to the provider's records.
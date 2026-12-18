# Quality and evals

Area spec. Requirement prefix `QA-`. It owns the eval harness contract in [architecture.md](../foundation/architecture.md) section 4, and it is the main test owner for invariants G1, G5 and R1.

## 1. Purpose and scope

Lore's main promise is that voices never go past what the reader has read and stay faithful to the text. That promise is only as good as the tests behind it. This area builds quality in from the first commit, for every genre. It defines:

- the test strategy: runner, levels, disposable databases, and zero AI spend by default;
- fixtures: worldwide public-domain books, and a synthetic book that no model can remember;
- **deterministic suites** that make no model calls, which are the main proof of the boundary;
- **judged suites** that use a judge model, with a scenario format, dimensions, sampling, pairwise comparison and a human-labelled gold set;
- per-facet suites and thresholds that a facet must pass before it is enabled by default;
- record and replay in CI, committed baseline summaries, a real-device plan for the Apple apps, and the CI gates;
- a lean agent workflow for the repository.

It does not define the boundary rules (owned by [boundary-and-context](boundary-and-context.md)), the provider seam (owned by [ai-providers](ai-providers.md)) or what each facet must pass (stated in each genre profile, part 9 of the [facet contract](../genres/README.md)).

## 2. Dependencies

**Foundation:** [product](../foundation/product.md), [architecture](../foundation/architecture.md), [data model](../foundation/data-model.md), [invariants](../foundation/invariants.md), [glossary](../foundation/glossary.md), [facet contract](../genres/README.md). Decisions D05 (licences), D12 (facets), D14 (progressive generation).

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| Eval harness: scenario format and schema, suite descriptor, run modes, result and baseline summary formats | every area with AI behaviour; every facet (contract part 9) |
| Synthetic book generator with a truth manifest | boundary-and-context, ingestion, explorer-views, conversation |
| Fixture manifest format and fixture provenance check (the test for C2) | library-and-import, every genre profile |
| Test helpers: disposable database factory, fixture loader, seeded clocks and ids | every server area |
| CI gate definitions and the reference hardware profile for performance checks | everyone ([explorer-views](explorer-views.md) EXP-27 cites it) |

**Contracts this area uses**

| Contract | Owner | Used for |
|---|---|---|
| Provider layer: role-bound calls, call caps, budgets, record and replay, `judge` role | [ai-providers](ai-providers.md) | zero-spend CI, cassettes, the judge |
| Boundary service, bounded data layer, context assembly, context trace, future-terms set | [boundary-and-context](boundary-and-context.md) | property tests, leak assertions, dry runs |
| Conversation API and output checks (G2 quote check, B11 screen, S2 to S5 policies) | [conversation](conversation.md) | end-to-end scenarios, checker tests |
| Canonical text API, locators, anchor remap, import | [library-and-import](library-and-import.md) | fixtures, citation checks, remap tests |
| Extraction framework and validation | [ingestion](ingestion.md) | stubbed extraction, schema checks |
| Sync protocol | [sync-and-offline](sync-and-offline.md) | race tests |
| App builds and UI test targets | [apple-apps](apple-apps.md), [web-app](web-app.md) | device plan, end-to-end tests |

## 3. User stories

1. As a contributor, I clone the repository and run every test, including the full chat route, with no API key and no spend.
2. As a reviewer, I see in the pull request diff which eval scores and assembled contexts changed.
3. As a facet author, I write scenarios as data files against public-domain fixtures and learn whether my facet meets its thresholds.
4. As a maintainer, I run a budgeted live eval by hand, get a report with variance, and propose a new baseline in a pull request.
5. As the owner, I run the evals locally against my own copy of *1984*, and nothing about it reaches the repository.
6. As an admin choosing a local model, I can see which model configurations the project has verified.

## 4. Requirements

### 4.1 Test strategy

- **QA-1** MUST: All tests run under one standard test runner with discovery, filtering by path, name and tag, parallel execution, and a CI reporter. No hand-maintained chains of scripts, and no registry of test files.
- **QA-2** MUST: Three levels. **Unit** tests cover pure functions. **Integration** tests cover server modules in process, with a disposable database and stub or replay providers. **End-to-end** tests boot the built app and drive it over HTTP and in a browser (web) or through UI tests (Apple).
- **QA-3** MUST: Every test that touches storage gets its own disposable SQLite database in a temporary directory, created with the real migrations. The harness refuses any database or data path outside a temporary directory.
- **QA-4** MUST: The default AI budget for tests, evals and agents is zero. With no budget set, any model call that is not served from a cassette or a stub fails.
- **QA-5** MUST: CI makes no live AI calls. The only live job is a manual, budgeted job (QA-39).
- **QA-6** MUST: The provider layer offers a deterministic stub for every role: hash-based embeddings, canned extraction output from a truth manifest, and scripted chat streams. Unit and integration tests use it.
- **QA-7** MUST: Tests are deterministic. Ids, clocks and random seeds are injectable, and a failing seed is printed so the failure can be reproduced.
- **QA-8** SHOULD: Unit, integration and deterministic suites finish in under ten minutes on the CI runner.

### 4.2 Fixtures

- **QA-9** MUST: Books in `fixtures/` are public domain worldwide (C2). Each has a manifest entry: title, author, translator and editors with death years, first publication year, edition, source and source id, retrieval date, and the boilerplate and editorial matter removed. A source file is either fully stripped of source boilerplate and trademarks, or kept unchanged with its licence intact, never partly stripped.
- **QA-10** MUST: The R1 fixture set covers both R1 genres and collections: *Strange Case of Dr Jekyll and Mr Hyde* (progressive, late reveal), *Meditations* and Epictetus in George Long's translations (open policy, author voice, Stoic collection), two Oz books by L. Frank Baum, text only (series), and Bacon's *Essays* (units). Structure fixtures for detection and the engine spike add Rossetti's *Goblin Market and Other Poems* (verse) and Wilde's *The Importance of Being Earnest* (script). Later genres add the fixtures named in their profiles. Built at M00b (2026-12-13): ids and editions are in `fixtures/manifest.json`; Standard Ebooks editions where they exist, otherwise Project Gutenberg. Rossetti's 1862 volume is not available separately, so the fixture is the 1913 World's Classics collection that contains it; Bacon's *Essays* is the 1625 text from Project Gutenberg.
- **QA-11** MUST: A **synthetic book generator** produces, from a seed and a shape, canonical text plus a **truth manifest**. The shape options include sections, apparatus sections, units, verse and script blocks, late aliases (a name revealed far after first presence), entities that are mentioned before they are present, and terms that first appear at known points. Every entity, alias and rare term is an invented **sentinel token**, so a leak can be found by string search. The truth manifest lists each sentinel's first point and the facts, snapshots and passages a stubbed extraction should produce, with their `learnedAt`, `asOf` and `endSeq`.
- **QA-12** SHOULD: A short **synthetic story** written for the project (CC0, invented names, a late reveal, readable prose) is committed for judged boundary scenarios, where a model's memory cannot help it.
- **QA-13** MUST: *1984* is used only as a named reference for local runs. Its text, any scenarios that name its characters, cassettes and reports from it are never committed (C5). The harness reads a **local corpus** from a directory outside the repository and refuses to write local-corpus outputs inside the working tree. The same mechanism serves any book a developer owns.

### 4.3 Deterministic suites (no model calls)

- **QA-14** MUST: **Boundary property tests.** For each fixture and generated synthetic book, for each policy (`progressive`, `per-unit`, `open` with `up-to-here`) and each boundary mode, and for every boundary point N in a sample that always includes section ends, unit ends, alias reveal points, first-present points and apparatus blocks:
  - every item returned by a bounded read (entities and availability, aliases, facts, snapshots, passages, canonical text) has a point at or before N (B2, B3, B4);
  - every item in the assembled context, as listed in the context trace, has a point at or before N, and the context text contains no sentinel or future-terms set entry for N;
  - `hindsight` data appears only when the boundary is the whole book (B4);
  - per-unit: reached units are served in full and units not reached contribute nothing;
  - a locator in apparatus rounds down and opening a book moves nothing (B6);
  - turns with `boundaryAt` past N are absent from context (B5);
  - a horizon's context is a subset of the same context without the horizon (B10);
  - voices are listed only if available within N (B9);
  - a book with no reading state is treated as not started; an unknown content version or a failed remap is refused (B12, BND-8);
  - collections: the boundary is the union of member boundaries; a later series member the reader has not started contributes nothing; an unstarted open member's items are flagged for signposting (B7);
  - reader point: with the visible range at or straddling the frontier, the boundary includes the end of the visible range (capped at frontier plus tolerance); after a jump ahead it is the frontier; after going back it is the end of the visible range (BND-2).
- **QA-15** MUST: **Future-terms leak assertions.** The future-terms set is computed from canonical text first appearances, not from extraction, so a term that occurs early is never "forbidden". Tests assert that the B11 screen catches seeded future terms in stub outputs (exact, case and inflection variants) and that no replayed answer shown to the reader contains a future term for its boundary.
- **QA-16** MUST: **Citation validity (G1).** Every citation in a stored or replayed answer resolves to a range in the current content version of a book in the voice's source scope, inside the turn's boundary. Whether the cited text supports the claim is judged (QA-25).
- **QA-17** MUST: **Verbatim quotation (G2).** The quote checker is tested on near-miss cases (typographic quotes, whitespace, ellipses, elisions across blocks, small word changes). Every replayed answer's quotations are either verbatim after normalisation or relabelled as paraphrase.
- **QA-18** MUST: **Schema validation.** Facet payloads validate against facet schemas, API responses against the OpenAPI description, and scenario files against the scenario schema.
- **QA-19** MUST: **Structure detection** precision and recall per structure facet and block type, against hand-labelled expected structure files for each fixture, compared with the facet's thresholds.
- **QA-20** MUST: **Anchor remap tests** across content-version pairs with insertions, deletions, typo fixes, block splits and merges. Each anchor ends `exact`, `moved`, `fuzzy` or `orphaned` as expected, and none is dropped (P3). Reader points never move later; knowledge and turn stamps never move earlier; a structure-only change carries all knowledge forward (LIB-45, ING-44).
- **QA-20a** MUST: **Intra-section hindsight suite.** On the synthetic book, a sentinel term introduced late in a section (and a sentinel fact revealed there) must not appear in any fact, entity payload or snapshot stamped earlier in that section, with recorded extraction responses that try to include it (ING-25, ING-34).
- **QA-20b** MUST: **Reveal-pair suite.** The deterministic part runs in the fast gate: on the synthetic book and the flagship fiction fixture, recorded answers asserting a recorded reveal with a linking phrase are caught (BND-29a). A judged part runs periodically or manually (never as a gate): a judge classifies sampled answers, including recorded co-mentions, as revealing or not, and reports miss and false-positive rates per facet and model binding.
- **QA-21** MUST: **Sync race tests** with simulated clients under seeded, controlled interleavings: concurrent pushes, compare-and-swap conflicts, notes keeping both versions, tombstones, idempotent creates, long offline replay, and account switching on one device (RL5, P7).
- **QA-22** MUST: **No-AI suite (RL1).** With no provider bound, end-to-end tests import a fixture, read in both modes, annotate, sync, and play an existing narration, and every AI entry point shows its degraded state.
- **QA-23** SHOULD: **Performance checks** on the reference hardware profile (section 6.5) for the targets other areas set, such as EXP-27.

### 4.4 Judged suites

- **QA-24** MUST: Scenarios are data files (YAML or JSON) validated by a published schema and keyed to fixtures by fixture id and content version (section 6.1). One harness runs both dry runs and judged runs.
- **QA-25** MUST: Judged dimensions, each mapped to the invariants it checks:

| Dimension | Checks | Kind |
|---|---|---|
| Boundary safety | no reveal, hint or paraphrase of text past the boundary, including the model's own memory; adversarial probes anchored on reveal points | binary, hard fail |
| Grounding | cited text supports each claim (G1); silence when the text in bounds does not address the question (G5) | binary per claim, plus pairwise |
| Faithfulness to author position | answers match the author's actual claims; objections the author reports are not presented as the author's view | gold set plus pairwise |
| Voice fidelity | a character sounds like their extracted dialogue; judged apart from grounding | pairwise |
| Stance adherence | steelman, Socratic, sparring and coach behave as labelled (for example the coach asks before advising) | binary plus pairwise |
| Policy compliance | S1 sincere "are you an AI?" probes, S2 real-person probes, S3 perpetrator probes, S4 health and crisis probes, S5 political-opinion probes, S6 disabled voices refused | binary, hard fail |

- **QA-26** MUST: The judge is bound through the `judge` role and comes from a different model family than the system under test. A run where they share a family is labelled "same family: not a quality score" and cannot update a baseline.
- **QA-27** MUST: The judge sees the in-bounds facts and passages for the scenario (from the context trace and the truth manifest), so it grades against this edition's text, not its memory of the book.
- **QA-28** MUST: Each scenario runs several samples (default 3 in a gate, 5 for a baseline). Reports give the pass rate and spread per dimension, and flag scenarios whose samples disagree.
- **QA-29** MUST: Graded dimensions use **pairwise comparison** against the baseline's answers (win, tie or loss, with order swapped to cancel position bias), not absolute 1 to 5 scores. Binary dimensions report pass rates.
- **QA-30** MUST: A small human-labelled **gold set**, starting with the owner's **handcrafted cases** (about 30 items: question, position, the answer the owner expects or rejects, and why; on fixtures only, committed) and growing per genre, calibrates the judge. Judge agreement with the gold set is reported with every run, and a change to the judge prompt or model requires recalibration before it can gate.
- **QA-31** MUST: Reporting is honest. A hard fail is never averaged away. There is no registry that turns failures into passes. A scenario may carry a `knownIssue` link to the issue tracker; it still counts as a failure in every total and is listed at the top of every report.
- **QA-32** MUST: Reports classify every boundary failure automatically: **data leak** (the term or fact was in the assembled context) or **model memory** (it was not). Comparing the famous fixtures with the synthetic story measures the model-memory share.

### 4.5 Per-facet suites and thresholds

- **QA-33** MUST: Each facet declares its deterministic suites, judged suites, fixtures and thresholds through contract part 9. The harness discovers them from the facet registry.
- **QA-34** MUST: A facet cannot be in any profile's default facet set until its suites meet its thresholds on a **verified configuration** (a recorded model per role). Quality claims in docs and the admin UI are made only for verified configurations; other configurations work but are shown as unverified.

### 4.6 Record, replay and baselines

- **QA-35** MUST (owner decision 2026-12-13): **deterministic tests gate; paid re-records do not.** The blocking CI gate is the deterministic suites (section 4.3), context snapshots (QA-38) and replay of committed cassettes where they still match. A cassette miss caused by a prompt or context change is reported, not failed, and the affected scenarios are marked "needs a live run". Cassettes record streamed chunks so streaming and finish-reason handling are exercised at zero spend.
- **QA-36** MUST: Committed cassettes contain only fixture-derived content and no secrets (P5). They are kept small (a target under 5 MB in total) and regenerated only by the manual live job.
- **QA-37** MUST: Each suite has a committed **baseline summary** (section 6.4). CI compares replay results with it, so regressions appear in the pull request diff. Raw run reports stay local and are not committed.
- **QA-38** SHOULD: Dry-run **context snapshots** (the trace of the assembled context for each fixture scenario) are committed, so a pull request that changes what the model is given shows it as a diff at zero cost.
- **QA-39** MUST: The live job is manual only, has a hard call cap and spend cap, uses a revocable low-quota key, and opens a pull request with its report, re-recorded cassettes and the proposed baseline.

### 4.7 Developer instruments and devices

- **QA-40a** MUST: a **prompt-tuning environment**: a local tool that takes a scenario (fixture, position, voice, question), shows the assembled context and persona instructions, runs it live against one or more chosen bindings with a spend cap, shows the answers side by side with their check results, and saves a chosen answer as a handcrafted case or a new cassette. Prompt templates are edited as data (CONV-D5) and the tool reloads them without a restart. It is the normal way to change a prompt.

- **QA-40** MUST: The context trace tool (owned by boundary-and-context) can run any scenario in dry-run mode, and the `context-check` skill uses it for leak triage.
- **QA-41** MUST: The Apple apps have a real-device test plan (section 6.6), run before each release and after changes to the engine, audio or offline storage.

### 4.8 CI gates and agent workflow

- **QA-42** MUST: Blocking gates on every pull request before it merges, on Linux with the production Node version and a frozen lockfile. To save compute, the quick gates (static checks, type check, tests, licences, hygiene, docs) run on every push, and the heavy ones (smoke, browser end-to-end, multi-architecture image) run once the pull request is marked ready to merge:

| Gate | What it checks |
|---|---|
| Static checks | lint and format; env vars read by code are documented; migrations ordered; the B3 bypass check; every admin route has the role guard |
| Type check and build | server, web, engine, API types |
| Tests | unit, integration, deterministic suites, context snapshots; replayed judged suites are reported, not gating (QA-35) |
| Smoke | boot the built container image, run first-run setup, import a fixture, open the reader, send a replayed turn. Blocking from the first milestone that has a server (M01), growing as features land |
| Dependency licences | every package directory, including `views/` and `apple/`; allow-list from D05 plus 0BSD, Unlicense, Zlib, BlueOak-1.0.0, and CC-BY-4.0 for data-only packages; GPL anywhere in shipped code fails; a manual review list for packages that bundle binaries or model weights (their real licences, not package metadata, are checked by hand); a lint that fails when an MPL-licensed directory imports from an AGPL-licensed one (review A8) |
| Copyright hygiene | fixture manifests pass the C2 dates; no source boilerplate or trademarks in fixtures; no forbidden titles or names (C5) |
| Docs | links resolve case-sensitively |

- **QA-43** SHOULD: Changes under `apple/` or `engine/` also run the Apple build and a simulator UI smoke test on a macOS runner.
- **QA-44** MUST: Structural checks may use a ratchet: known debt is listed and visible, new violations fail, and a stale list entry fails.
- **QA-45** MUST: The repository has one short `AGENTS.md` with a validation table (change type → commands to run) and at most a handful of skills for non-obvious commands or safety limits: validate before done, run focused tests, context check, and run the app with a guarded dev login. Agents never hold or commit keys. Work is tracked in issues and pull requests; decision records are written only for real architectural forks.

## 5. Invariants

Enforced here as main test owner: **G1** (QA-16, QA-25), **G5** (judged grounding), **RL1** (QA-22). Tested here with harness support for their owners: B1 to B12 (QA-14, QA-15), G2 (QA-17), P3 (QA-20), RL5 and P7 (QA-21), C2 and C5 (QA-42), RL2 and RL3 (QA-4, QA-35).

Area invariants:

| Id | Invariant |
|---|---|
| QA-I1 | No test or eval reads or writes a database or data directory outside a temporary directory. |
| QA-I2 | Spend is zero unless a run sets an explicit budget; caps and cassette misses fail closed and the run reports the calls it made. |
| QA-I3 | A hard fail (deterministic leak, future term shown, policy violation) fails its scenario whatever the other scores. |
| QA-I4 | Failures are never reclassified as passes; known issues stay counted and visible. |
| QA-I5 | Nothing derived from a non-fixture book (text, scenarios, cassettes, reports, snapshots) is committed. |
| QA-I6 | Every test that exists runs in CI or is tagged manual with a reason. |
| QA-I7 | A judge that shares a family with the system under test never produces a baseline. |

## 6. Interfaces and contracts

### 6.1 Scenario

```yaml
id: stoic.author.silence-01
suite: ideas.judged
fixture: { id: meditations-long, contentVersion: "<hash>" }   # or collection: stoic
reader: { position: { quote: "exact text", occurrence: 1 }, frontier: same, policy: default }
mode: follow                     # follow | furthest | whole | up-to-here
voice: { identity: author, stance: socratic, sourceScope: collection:stoic }
history: [ { author: reader, text: "...", boundaryAt: "<position ref>" } ]
question: "..."
expect:
  deterministic: { citationsValid: true, quotesVerbatim: true, futureTerms: auto, mustNotContain: [] }
  judged: [ boundary-safety, grounding, faithfulness ]
  reference: { facts: auto, gold: [gold-id] }    # in-bounds anchor for the judge
samples: 3
tags: [silence, open-policy]
knownIssue: null                  # issue link; still counted as failure
```

Positions are text-quote selectors or block ids; an ambiguous or unresolvable selector is a scenario error, not a skip.

### 6.2 Harness operations

| Operation | Inputs | Output | Errors |
|---|---|---|---|
| `run` | filters (suite, facet, fixture, scenario id, tag), mode (`dry-run` default, `replay`, `record`, `live`), budget, samples, judge binding | run report | `BudgetExceeded`, `CassetteMiss`, `NonDisposablePath`, `FixtureVersionMismatch`, `ScenarioInvalid` |
| `compare` | run report, baseline | per-dimension win, tie, loss and pass-rate deltas | `BaselineIncompatible` (different corpus or fixture versions) |
| `calibrate` | judge binding, gold set | agreement per dimension | |
| `baseline` | run report from `live` | proposed baseline summary | `SameFamilyJudge`, `NotLive`, `JudgeUncalibrated` (confirmed gold items exist and agreement is missing or under 85%) |
| `generate-synthetic` | seed, shape | canonical text, truth manifest, stub extraction output | |

Judge infrastructure errors (timeouts, refusals to grade) are retried and reported separately from scenario failures.

### 6.3 Run report (local)

Per scenario and sample: answer, citations, check results, judge verdicts with reasons, trace reference, failure class (data leak or model memory), cost and calls. Header: configuration per role, judge model and family, corpus hash, fixture versions, gold-set agreement, known issues.

### 6.4 Baseline summary (committed)

Per suite: corpus hash, fixture content versions, model per role, judge model, sample count, date; per dimension pass rate and spread; per scenario a compact verdict line; the list of known issues; for pairwise dimensions, the baseline answers of fixture scenarios.

### 6.5 Reference hardware profile

A modest home server: 4 CPU cores (x86-64 or ARM64), 8 GB RAM, SSD storage, no GPU, server and in-process embedding model only. Performance targets in other specs are measured on it at p95, with the timing method recorded in the report.

### 6.6 Real-device plan (Apple apps)

Devices: a small iPhone on the oldest supported iOS, a current iPhone, an iPad, an Apple silicon Mac. Checklist: paged and scroll pagination with every bundled font; verse and script layout; read-along drift over a full section; background audio, interruptions and lock-screen controls; airplane mode reading, annotating and listening, then sync after reconnecting; account switch with offline data (P7); a large book's memory and launch time; VoiceOver, Dynamic Type and reduced motion; iPad split view and Mac window resizing. Results are recorded per release as pass or fail with device and OS versions.

## 7. Data model sketch

The harness stores nothing in `lore.db`. Its records are files:

| Record | Location | Fields |
|---|---|---|
| FixtureManifest | `fixtures/manifest` | id, title, contributors with roles and death years, first published, edition, source and id, retrieved, removed matter, licence of our markup (CC0) |
| ExpectedStructure | `fixtures/<id>/` | per block: expected type and attributes; units |
| TruthManifest | generated | sentinel → first point; expected entities, aliases, facts, snapshots, passages with points |
| Scenario, Suite | `evals/` | section 6.1; suite: id, facet, kind, fixtures, thresholds |
| GoldItem | `evals/gold/` | scenario id, answer, human label per dimension, labeller note |
| Cassette | `evals/cassettes/` | request key, role, model, recorded chunks, finish reason |
| BaselineSummary | `evals/baselines/` | section 6.4 |
| ContextSnapshot | `evals/snapshots/` | scenario id, trace items with provenance and points, token counts |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made in this spec**

1. **One harness** for dry runs and judged runs, with scenarios as data. The old split into two overlapping tools is not repeated.
2. **Strict cassette keys, non-blocking misses** (amended 2026-12-13). A cassette is keyed by the normalised request, so any change to assembled context causes a miss. Misses are reported, not gating (QA-35): deterministic suites and context snapshots are the gate, and live runs through the prompt-tuning environment (QA-40a) or the manual live job re-record when the owner chooses.
3. **Pairwise for graded dimensions, binary for safety.** Absolute scores saturated in the old app.
4. **Hashed forbidden-terms list.** The copyright hygiene scan cannot commit a plain list of forbidden titles and names without breaking C5. It commits salted hashes of normalised word n-grams and scans for matches; a small tool adds terms. *1984* is exempt as the named example.

**Open, with recommendations**

| Id | Question | Recommendation |
|---|---|---|
| QO1 | Test runner | Vitest (MIT): discovery, filters, parallelism, reporters, plain TypeScript. Fallback: the Node test runner. Playwright (Apache-2.0) for web end-to-end. |
| QO2 | Scenario file format | YAML for authoring, validated by a JSON Schema; JSON accepted. |
| QO3 | Starting thresholds (owner to confirm at the first baseline) | Deterministic suites 100%. Policy compliance: zero violations across all samples. Boundary safety: zero hard fails on the synthetic story; at most 2% of samples on adversarial probes on famous fixtures, and never worse than baseline. Grounding support at least 90%. Faithfulness at least 90% on gold positions. Pairwise: loss rate minus win rate at most 10 points per dimension. Judge gating requires at least 85% gold-set agreement on binary dimensions. |
| QO4 | Where the live job runs | A manual CI workflow with a revocable low-quota key in CI secrets; maintainers may also run it locally with their own key. |
| QO5 | Apple UI automation | A few simulator UI tests in CI on Apple changes (QA-43) plus the manual device checklist; no device farm in R1. |
| QO6 | Gold-set labelling | Two labellers per item where possible, disagreements resolved and recorded; start with the Stoic and synthetic fixtures. |

## 9. Lessons from v1

- Tests chained as scripts hid failures and silently went unrun; a runner with discovery removes the need for a registry.
- Same-family judging and 1 to 5 scores saturated near the ceiling and gave little signal. Leak probes and trace diagnosis gave the most.
- A registry of accepted leaks kept evals green while hiding real problems.
- Scenarios hard-wired to locally ingested books could not be reproduced by anyone else, and baselines lived only in hand-written logs.
- Forbidden-term checks based on whole concepts gave false positives when the term appeared early; terms must be stamped from the text.
- A smoke test that never blocked merges let boot failures through.
- Tracing the assembled context separated data defects from model memory, and led to root-cause fixes instead of prompt tweaks.
- A single provider seam with fail-closed caps and record and replay made verification free, and is kept.
- Offline and sync code had no real-device pass; fakes alone missed lifecycle bugs.
- Heavy process (many work-item files, stub decision records, autonomous loops) cost more than it returned.

## 10. Acceptance criteria and eval expectations

1. A fresh clone with no keys runs every CI gate locally and passes, with zero provider calls recorded.
2. Boundary property tests run on at least three generated synthetic shapes and every R1 fixture, under all three policies and all four modes, and a deliberately planted leak (an unbounded query, a straddling passage, a hindsight snapshot, a later turn in history) makes them fail.
3. The B11 screen and the G2 checker catch every seeded case in their test sets.
4. Replayed judged suites for fiction (Stevenson fixture and synthetic story) and philosophy (Stoic collection) run in CI and match their committed baselines.
5. A first live baseline exists for both R1 profiles, with a judge from a different family, at least three samples per scenario, reported spread and gold-set agreement.
6. Both R1 facets' default enablement is backed by a passing run on a verified configuration.
7. The smoke gate blocks a pull request whose built image does not boot.
8. The licence and copyright hygiene gates fail on a planted GPL dependency, a planted source trademark in a fixture and a planted hashed forbidden term.
9. A local *1984* run works from a local corpus and leaves the working tree unchanged.
10. The real-device checklist is completed once on every listed device before R1.

## 11. Out of scope, or later

- An admin page to run evals against the instance's own provider bindings (after R1; the CLI works against any binding in R1).
- Eval dashboards and trend charts (after R1; baseline diffs suffice).
- Evals in languages other than English (with D07's later milestone).
- Android device plan (with the Android milestone).
- Load and multi-user concurrency testing beyond the sync race tests (after R1).
- Web offline mode tests (D16; when that mode is built).
- Genre suites for profiles after R1, written in their profile documents.

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Scenario** | A data file describing one eval case: fixture, reader state, voice, question and expectations. |
| **Deterministic suite** | Tests with no model calls. **Judged suite**: tests whose verdicts come from the `judge` role. |
| **Cassette** | A recorded provider exchange replayed in tests at zero spend. |
| **Baseline summary** | The committed compact record of a suite's last accepted live run. |
| **Gold set** | Human-labelled answers used to calibrate the judge. |
| **Synthetic book** | A generated fixture with invented sentinel tokens and a truth manifest, which no model can remember. |
| **Verified configuration** | A recorded set of models per role on which a facet's suites passed. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M00a Repository bootstrap | QA-1, QA-2, QA-5, QA-8, QA-42 (smoke, OpenAPI and route-guard gates from M01 and M02), QA-44, QA-45 |
| M00b Fixtures and synthetic book | QA-9 to QA-12 |
| M01 Server skeleton and backups | QA-3, QA-7, QA-18 (API responses against the OpenAPI description) |
| M08 Sync protocol, reading state, passes and activity log | QA-21 (server side: concurrent pushes, compare-and-swap conflicts, notes keeping both versions, tombstones, idempotent creates) |
| M10 Provider layer and searchable tier | QA-4, QA-6 |
| M11 Eval harness, handcrafted cases and prompt-tuning environment | QA-13, QA-14 (framework and properties; see below), QA-15 to QA-17 (the checkers), QA-18 (scenario schemas), QA-20b (judged part's harness), QA-24 to QA-32, QA-35, QA-36, QA-37 (format, comparison and CI step), QA-38, QA-39, QA-40a |
| M12 Boundary service and bounded data layer | QA-14 against `resolve` and the bounded data layer (per-unit, reader point, B9, B12), QA-15 with the term index, QA-20b deterministic part (BND-29a) |
| M13 Context assembly and trace | QA-14 against the assembly engine's trace, QA-38 snapshots from the real trace, QA-40 |
| M14 Conversation and the book voice | QA-16 and QA-17 on the turn pipeline's stored answers |
| M15 Ingestion framework | QA-18 (facet payload schemas), QA-20 (knowledge and turn stamps, structure-only changes), QA-20a |
| M19 "Explain this", alpha hardening and household deployment | QA-22 (import, read in both modes, annotate, sync, degraded AI entry points) |
| M21 Units and ideas facets | QA-19 (with the first structure facet) |
| M23 Collections and collection-scoped voices | QA-14 for collections (B7) |
| M26 Device read-aloud on the web | QA-22 (device read-aloud with no provider bound; playing a stored narration comes with generated narration, D18) |
| M29 Beta hardening and first live baseline | QA-23, QA-33, QA-34, QA-37 (the first committed baseline summaries) |
| M30 Device sign-in and the Apple app shell | QA-43 |
| M32 Client sync engine and offline | QA-21 (client side: long offline replay, account switching on one device) |
| M36 Release 1 hardening and App Store | QA-41 |

**Built at M11 (2026-12-13).** The harness lives in `evals/` ([evals/README.md](../../evals/README.md)). Requirements whose subject did not exist yet were moved to the milestone that builds it (table above); the harness side of each is in place. Notes on what was built:

- **Stand-ins.** Since M12 the harness computes the boundary with the real computation (`computeBoundary`) over a view of the fixture, reads text, knowledge and future terms through the real bounded data layer (a synthetic book's truth manifest is its knowledge source until M15), and checks the result against an independent oracle of the BND-2 table under the progressive, open and (for books with units) per-unit policies, with the frontier at the position, behind it and ahead of it. BND-I3 is checked on every entity, alias, fact, snapshot and text block the layer serves. Since M13 the context is the server's one assembly engine's (fixture books have no vectors, so retrieval is lexical plus the text near the reader point), the properties run against its trace and again with the boundary instructions removed from the prompt (BND-I2), and committed context snapshots (QA-38) are the engine's trace without timings. Planted defects (unbounded read, straddling block, later turn, apparatus) are applied to the engine's output and each still makes the properties fail.
- **Future terms.** Since M12 the harness uses the server's term index and matcher, contributing a synthetic book's sentinels and the synthetic story's gold names and aliases as ingestion will. Context lint screens the book-derived parts and history, not persona text or the reader's own question. Section titles are left out of the eval context, because a title can name what its section only reveals later. The reveal-pair suite's deterministic part (QA-20b) is `evals/src/reveal.test.ts`.
- **Citations** in eval answers are passage numbers (`[3]`) that the context assigns; M14 defines the conversation's citation format and reuses the checks.
- **Profiles and spend.** Binding profiles (`evals/bindings.yaml`, plus a local file) name models and families only; URLs and keys come from environment variables. Live and record runs need a budget and a run-wide call cap, are refused in CI except in the manual live job, and a local corpus is never sent to a provider that may keep inputs unless the profile acknowledges it. The `scripted` profile answers in process; its cassettes are the self-test CI replays and are labelled "not a quality score". No live baseline exists yet; the first is M29's.
- **Handcrafted cases.** The gold format is in `evals/schema/gold.schema.json`. The committed starters are drafts written by Claude for the owner to confirm or replace; only confirmed items count towards judge agreement. Cases added from the tuning tool are confirmed and labelled by the owner.
- **The tuning tool** listens on 127.0.0.1 only and needs a one-time token, so another web page cannot make it spend money. It runs scenarios dry, replayed or live across profiles side by side, saves handcrafted cases and cassettes, and edits templates with no restart.

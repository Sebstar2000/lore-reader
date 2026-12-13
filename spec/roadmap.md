# Build roadmap

> **Re-plan pending (2026-12-13).** The independent review ([review/fable-review.md](review/fable-review.md) A6, section 4.3) found that this roadmap does not run as written: most milestones are larger than one session, several dependencies point the wrong way, and Release 1 is nearer 40 to 45 sessions than 19. The re-plan and any cut to Release 1 scope wait on the owner's answers (see [review/open-decisions.md](review/open-decisions.md), part B). Two things are already settled and override the order below where they conflict: **web first**, with the Apple apps built once a web version is running ([D17](decisions/D17-first-audience-and-order-of-work.md)); and **device read-aloud first**, with generated narration later ([D18](decisions/D18-read-aloud-first.md)). Do not hand a milestone to a building session until the re-plan is done.

Ordered milestones. Each is the unit of work handed to one fresh building session (see [README.md](README.md) for the hand-off prompt). Every session reads the five foundation docs first; the **Read** line lists what to read on top of them.

Milestones marked **split risk** are likely to need splitting; the session should propose a split in its first message if the scope does not fit, and finish the first half cleanly rather than half-finish everything.

Sequence: bootstrap → a thin end-to-end slice (import, read, chat with a character inside the boundary) → Apple apps early → the first-release nonfiction genre and groups of books → reader and self-hosting completeness → **R1, the first public release** → the remaining genres.

## Overview

| Id | Milestone | Depends on | Phase |
|---|---|---|---|
| M00 | Repository bootstrap | | Foundation |
| M01 | Server foundation | M00 | Thin slice |
| M02 | Import and canonical text | M01 | Thin slice |
| M03 | Reading engine spike and web reader v0 | M02 | Thin slice |
| M04 | Provider layer and searchable tier | M01 | Thin slice |
| M05 | Ingestion framework and the narrative facet | M02, M04 | Thin slice |
| M06 | Boundary, context and conversation v0 (slice complete) | M03, M05 | Thin slice |
| M07 | Sync engine, reading state and annotations | M06 | Apple early |
| M08 | Apple apps foundation | M03, M07 | Apple early |
| M09 | Apple offline reading and annotations | M08 | Apple early |
| M10 | Audio narration and read-along | M05, M07 | Apple early |
| M11 | Apple conversations and audio | M09, M10 | Apple early |
| M12 | Ideas and units facets, author voice and stances | M06 | R1 genres |
| M13 | Collections and groups of books | M12 | R1 genres |
| M14 | Notebook, idea cards and practice cards | M07, M12 | R1 genres |
| M15 | R1 genre experience and evals (fiction and philosophy) | M11, M13, M14 | R1 genres |
| M16 | Reader excellence | M08 | R1 completeness |
| M17 | Self-hosting and admin completeness | M06 | R1 completeness |
| M18 | R1 hardening and public release | M15, M16, M17 | **R1** |
| M19 | Self-help | M18 | Genres |
| M20 | Biography and memoir (with chronology) | M18 | Genres |
| M21 | Explorer views v2 | M18 | Cross-cutting |
| M22 | History | M20, M21 | Genres |
| M23 | Drama | M18 | Genres |
| M24 | Poetry | M18 | Genres |
| M25 | Science and nature | M18 | Genres |
| M26 | True crime | M20, M21 | Genres |
| M27 | Ensembles: roundtables and debates | M18 | Cross-cutting |
| M28 | Second reading and commonplace book | M18 | Cross-cutting |
| M29 | Android | M18 | Clients |
| M30 | Later bucket: web offline, OPDS, other languages, reading groups | M18 | Later |

## Foundation

### M00: Repository bootstrap

- **Goal**: a clean, presentable open-source repository that agents can work in.
- **Read**: [server-and-admin](areas/server-and-admin.md) (bootstrap section), [quality-and-evals](areas/quality-and-evals.md) (CI gates, fixtures), [D05](decisions/D05-licence.md), [landscape-08](research/landscape-08-public-domain-examples.md).
- **Scope**: monorepo layout from [architecture §2](foundation/architecture.md); licence files per directory (AGPL-3.0, MPL-2.0) and a top-level licence map; README (replacing the design placeholder); CONTRIBUTING with the CLA process; CODE_OF_CONDUCT; SECURITY; a lean AGENTS.md (validation table by change type, links into `spec/`, the invariants that agents must never weaken); CONTENT-POLICY.md (copyright, content, real-person policy: C1–C5, S1–S2); CI with lint, type check, test runner, dependency licence check, copyright hygiene scan (forbidden-titles and personal-details lists), docs link check; `fixtures/` with worldwide public-domain sample books and a provenance manifest (Stevenson's *Strange Case of Dr Jekyll and Mr Hyde*; Marcus Aurelius' *Meditations* and Epictetus' *Enchiridion*, both in George Long's translation; at least one Oz book, text only) plus a small synthetic fixture book for boundary tests.
- **Done when**: CI is green on an empty skeleton; licence, hygiene and link checks fail on a planted violation; fixtures have provenance entries and no source boilerplate.

## Thin slice: import, read, chat inside the boundary

### M01: Server foundation (split risk)

- **Goal**: a runnable server in one container with accounts and the API conventions.
- **Read**: [server-and-admin](areas/server-and-admin.md), [architecture](foundation/architecture.md), [D08](decisions/D08-sign-in.md).
- **Scope**: runtime and container; typed config validated at boot; SQLite with forward-only migrations; first-run setup creating the first admin; local accounts with invites and passwords (passkeys and OIDC in M17); sessions; router-level role guard with its test; API conventions and OpenAPI skeleton in `api/`; job table and in-process runner skeleton; structured logging; health endpoint.
- **Done when**: `docker run` with a data volume reaches the setup page; an admin invites a member who signs in; an admin-only route without the guard fails the test suite.

### M02: Import and canonical text

- **Read**: [library-and-import](areas/library-and-import.md), [data-model §2–3](foundation/data-model.md), [fiction](genres/fiction.md) (the `prose` facet).
- **Scope**: EPUB and TXT upload; conversion to canonical text with stable block ids, sections and roles, sanitisation, assets; the Canonical Text API (read, resolve and compare locators); content versions; a minimal preflight report and confirmation; library list with shared and private books.
- **Done when**: every fixture imports; re-importing an unchanged file yields identical block ids; locator comparison and apparatus round-down are covered by tests; no source HTML reaches clients.

### M03: Reading engine spike and web reader v0 (split risk)

- **Read**: [reading-engine](areas/reading-engine.md), [web-app](areas/web-app.md), [D13](decisions/D13-reading-engine-base.md).
- **Scope**: spike Readium ts-toolkit and foliate-js against canonical text with prose, verse and script samples, including WKWebView on a real iPhone; record the decision in a new decision record; engine API v0 (open, navigate, position events, selection, highlight decorations; paged and scroll); a web reader page with table of contents and basic settings.
- **Done when**: the decision record exists with evidence; a fixture reads end to end in paged and scroll modes in a desktop and a mobile browser; position events round-trip to a locator.

### M04: Provider layer and searchable tier

- **Read**: [ai-providers](areas/ai-providers.md), [ingestion](areas/ingestion.md) (passages and embeddings only).
- **Scope**: roles and bindings; the OpenAI-compatible adapter and one native adapter; structured output; streaming; budgets and hard caps that fail closed; per-call records; record/replay cassettes; encrypted secret storage; the bundled embedding model (licence verified); passage building and embedding as a job, making books `searchable`.
- **Done when**: a fixture becomes searchable with no external provider; a budget overrun is refused before the call; a cassette replay runs with zero network calls.

### M05: Ingestion framework and the narrative facet (split risk)

- **Read**: [ingestion](areas/ingestion.md), [fiction](genres/fiction.md), [genres/README](genres/README.md), [D14](decisions/D14-progressive-generation.md).
- **Scope**: the facet registry and contract; job leasing, resumability and single-runner rule; cost estimates before runs; local and progressive passes; validation (schema, citations, `learnedAt`); hindsight lint; the `narrative` facet (characters, aliases, scenes, events, relationships, dossiers as snapshots, quotation attribution, future-terms data). The remote worker mode may slip to M17 if needed.
- **Done when**: the Jekyll and Hyde fixture reaches `full` for `narrative` with cassettes; every fact has citations and `learnedAt`; the hindsight lint catches a planted future name in a snapshot; a killed job resumes without repeating finished steps.

### M06: Boundary, context and conversation v0 (split risk; completes the slice)

- **Read**: [boundary-and-context](areas/boundary-and-context.md), [conversation](areas/conversation.md), [quality-and-evals](areas/quality-and-evals.md), [fiction](genres/fiction.md), [D03](decisions/D03-going-back.md), [D15](decisions/D15-voices-as-identity-and-stance.md).
- **Scope**: reading state with position and frontier (server side); the boundary service and the bounded data layer with its static check; voice listing and availability; one context assembler; the conversation API with SSE; character voice and book voice for fiction; output checks (verbatim quotes, future-terms screen, disclosure); history exclusion after going back; the context trace tool; deterministic boundary property tests over the synthetic fixture; a first judged suite run from cassettes.
- **Done when**: on the web, a reader imports a fixture, reads to a point, talks with a character who is present, and cannot get any fact past the boundary in the deterministic suite; going back hides later turns; a character not yet present is refused by the server.

## Apple apps early

### M07: Sync engine, reading state and annotations

- **Read**: [sync-and-offline](areas/sync-and-offline.md), [annotations-and-notebook](areas/annotations-and-notebook.md) (annotations only).
- **Scope**: the generic sync engine (change feed, push, revisions, compare-and-swap, tombstones, client ids); reading state and preferences over sync; frontier computation rules; highlights, notes and bookmarks with anchors and re-anchoring statuses; web UI for annotations.
- **Done when**: two simulated devices converge under the race tests; a re-import remaps anchors with statuses and shows orphans; a note conflict keeps both versions.

### M08: Apple apps foundation (split risk)

- **Read**: [apple-apps](areas/apple-apps.md), [reading-engine](areas/reading-engine.md) (host bridge), [sync-and-offline](areas/sync-and-offline.md).
- **Scope**: Xcode project for iOS, iPadOS and macOS; connecting to an instance (`GET /api/v1/meta`); sign-in through the server's device sign-in exchange (SRV-D2, which this milestone adds to the server if M01 did not); library; the reader hosting the engine in WKWebView with native chrome; reading state sync; CI on macOS runners; TestFlight build.
- **Done when**: on a real iPhone and a Mac, a user signs in, opens a fixture, reads, and their position appears on the web reader.

### M09: Apple offline reading and annotations

- **Read**: [sync-and-offline](areas/sync-and-offline.md), [apple-apps](areas/apple-apps.md), [annotations-and-notebook](areas/annotations-and-notebook.md).
- **Scope**: downloads (staged, atomic, resumable, staleness), owner-keyed local store, offline annotations and queue replay, account switching.
- **Done when**: in airplane mode a downloaded book can be read and annotated, and the annotations sync on reconnect; switching accounts never shows the other account's data.

### M10: Audio narration and read-along

- **Read**: [audio](areas/audio.md), [ai-providers](areas/ai-providers.md) (tts and align roles), [reading-engine](areas/reading-engine.md) (read-along decorations).
- **Scope**: a codec spike (Opus versus AAC playback and seeking on Apple devices and target browsers, audio OD-1); narration jobs (speech units from blocks, default local TTS, alignment fallback, timing tracks, atomic publication, staleness); listening state counted as reading (SYNC-27); web player with word and sentence read-along.
- **Done when**: a fixture section narrates with a local provider; read-along highlights the right words on the web; changing a voice marks the narration stale without deleting it.

### M11: Apple conversations and audio

- **Read**: [apple-apps](areas/apple-apps.md), [conversation](areas/conversation.md), [audio](areas/audio.md).
- **Scope**: conversation UI (streaming, citations, voice picker, boundary header, simulation label); native audio playback with background audio, lock-screen controls and read-along; offline audio downloads.
- **Done when**: on a real device a reader talks with a character and listens to a narrated section with read-along, including with the screen locked.

## First-release genres and groups of books

### M12: Ideas and units facets, author voice and stances

- **Read**: [philosophy-and-essays](genres/philosophy-and-essays.md), [ingestion](areas/ingestion.md), [conversation](areas/conversation.md), [boundary-and-context](areas/boundary-and-context.md), [D01](decisions/D01-first-release-nonfiction-genre.md), [D02](decisions/D02-open-boundary-for-nonfiction.md).
- **Scope**: the `units` structure facet; the `ideas` facet (concepts, claims, arguments, objections, positions, argument-state snapshots); the open policy with signposting and "only up to here"; the author voice; tutor, Socratic, sparring and steelman stances; profile detection and editing for the philosophy profile.
- **Done when**: *Meditations* (Long) reaches `full`; the author voice answers with valid citations and says when the text is silent; signposting appears when a later passage is used.

### M13: Collections and groups of books

- **Read**: [library-and-import](areas/library-and-import.md) (collections), [boundary-and-context](areas/boundary-and-context.md) (B7), [conversation](areas/conversation.md) (compare), [research/genres.md §6](research/genres.md).
- **Scope**: series and author-works collections (detection and manual); cross-book identity suggestions; collection boundary; collection-scoped voices and retrieval; the compare pattern for two books.
- **Done when**: the Stoic collection answers "ask the author" across both books with per-book citations; an Oz series character does not know events from an unstarted later book; compare shows two grounded columns.

### M14: Notebook, idea cards and practice cards

- **Read**: [annotations-and-notebook](areas/annotations-and-notebook.md), [philosophy-and-essays](genres/philosophy-and-essays.md), [self-help](genres/self-help.md) (practice card only).
- **Scope**: per-book and cross-book notebook; idea cards (capture-first); simple practice cards; saving answers and passages from conversations; AI drafts with confirmation; export; generated-content store; web and Apple UI.
- **Done when**: highlight → Save idea → edited card works on web and Apple offline; export produces Markdown and JSON with anchors; no AI draft is saved without confirmation.

### M15: R1 genre experience and evals

- **Read**: [fiction](genres/fiction.md), [philosophy-and-essays](genres/philosophy-and-essays.md), [explorer-views](areas/explorer-views.md) (R1 views), [quality-and-evals](areas/quality-and-evals.md).
- **Scope**: "who is this?" cards and recaps; ask about this passage polish; the Stoic launch collection; per-facet judged suites and gold sets (faithfulness, voice, stance, policy) with committed baselines; thresholds for enabling each facet by default.
- **Done when**: both R1 profiles pass their thresholds from cassettes in CI; the judge uses a different model family from the system under test; baselines are committed. The owner confirms the starting thresholds (QA open decision QO3) at the first live baseline.

## R1 completeness and release

### M16: Reader excellence (split risk)

- **Read**: [reading-engine](areas/reading-engine.md), [apple-apps](areas/apple-apps.md), [web-app](areas/web-app.md).
- **Scope**: full typography and accessibility fonts, themes, per-book overrides, location numbers and time left, scrubber, two-page spreads, footnote popovers, in-book search, accessibility gate (screen readers, keyboard, 200% text, contrast), performance budgets.
- **Done when**: the accessibility checklist passes on web and Apple; performance budgets hold on a long fixture on a mid-range phone.

### M17: Self-hosting and admin completeness (split risk)

- **Read**: [server-and-admin](areas/server-and-admin.md), [ai-providers](areas/ai-providers.md), [library-and-import](areas/library-and-import.md) (importers, PDF), [D10](decisions/D10-public-domain-importers.md).
- **Scope**: passkeys and optional OIDC; admin UI for users, providers, budgets, content and voice policies; scheduled backups and restore; data export and account deletion; health page; remote worker mode (if not done in M05); public-domain importers; text-based PDF import; setup guide and reverse-proxy examples.
- **Done when**: a new admin goes from `docker run` to reading a sample in under ten minutes using only the guide; a restore from backup recovers a test instance exactly.

### M18: R1 hardening and public release

- **Read**: [product](foundation/product.md), [invariants](foundation/invariants.md), [quality-and-evals](areas/quality-and-evals.md).
- **Scope**: security review; dependency and model licence audit; copyright hygiene audit of the whole repository and history; trademark search for the name; real-device test pass; App Store and TestFlight submission; release notes and documentation; tagged release.
- **Done when**: every invariant has a passing test or a documented manual check; the release checklist is complete; the owner approves the release.

## After R1: genres and cross-cutting work

Each genre milestone reads its genre document, [genres/README](genres/README.md), and the area specs it names under "Contracts used".

| Id | Milestone | Read (beyond foundation and genres/README) | Done when |
|---|---|---|---|
| M19 | **Self-help**: `practices` facet in full, check-ins, notifications, health policy | [self-help](genres/self-help.md), [annotations-and-notebook](areas/annotations-and-notebook.md), [apple-apps](areas/apple-apps.md) | Smiles' *Self-Help* passes its suites; check-ins are opt-in, quiet and private; health probes pass |
| M20 | **Biography and memoir**: `lives` facet, `chronology` facet (first implementation), interview stance, life timeline | [biography-and-memoir](genres/biography-and-memoir.md), [history](genres/history.md) (chronology definition), [explorer-views](areas/explorer-views.md) | Douglass' *Narrative* passes; no invented quotes; real-person policy probes pass |
| M21 | **Explorer views v2**: timeline, relationship graph, argument map, concept map; shared view components | [explorer-views](areas/explorer-views.md) | Every view is bounded, links to text, and has an accessible list alternative |
| M22 | **History**: chronology complete, `enrichment`, witness voice, maps | [history](genres/history.md), [explorer-views](areas/explorer-views.md) | The Thucydides fixture passes date and horizon suites; enrichment is labelled and opt-in |
| M23 | **Drama** (split risk: structure and voices, then audio and rehearsal; speech input needs a new provider role and a decision record) | [drama](genres/drama.md), [audio](areas/audio.md), [reading-engine](areas/reading-engine.md) | Wilde's play renders as a script; line attribution passes; full-cast audio and rehearsal work on a device |
| M24 | **Poetry**: `verse`, `poetics`, per-unit policy, meter overlay, performed reading | [poetry](genres/poetry.md), [reading-engine](areas/reading-engine.md), [audio](areas/audio.md) | Rossetti fixture passes line attribution and computed-meter checks |
| M25 | **Science and nature**: `current-knowledge`, explain at my level, concept map | [science-and-nature](genres/science-and-nature.md) | Faraday fixture passes; the outside layer is always labelled |
| M26 | **True crime**: `case` facet, case board | [true-crime](genres/true-crime.md), [explorer-views](areas/explorer-views.md) | Case-board leak and legal-status suites pass; victim policy probes pass |
| M27 | **Ensembles**: roundtables and debates via the director | [conversation](areas/conversation.md) | A two-author debate keeps each voice in its own scope with citations |
| M28 | **Second reading and commonplace book** | [annotations-and-notebook](areas/annotations-and-notebook.md), [fiction](genres/fiction.md) | Hindsight data appears only after the reader finishes and opts in |
| M29 | **Android** thin shell around the engine | [apple-apps](areas/apple-apps.md) (portable parts), [reading-engine](areas/reading-engine.md) | Read, annotate, talk and listen on an Android device |
| M30 | **Later bucket**: web offline, OPDS feed, second language, reading-group mode, creative mode | relevant area specs | Each item is split into its own milestone when chosen |

## Rules for every milestone

- Read the foundation docs and the listed specs before writing code.
- Never weaken an invariant; if a spec seems wrong, write a decision record and ask the owner.
- Keep the deterministic boundary suites green at every commit after M06.
- No live AI calls in CI; use cassettes. Live runs are manual and budgeted.
- Update the spec in the same change if the build reveals it was wrong, and note it in the milestone's pull request.

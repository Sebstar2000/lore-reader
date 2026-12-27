# Build roadmap

Re-planned 2026-12-13 from the owner's answers to the independent review ([D17](decisions/D17-first-audience-and-order-of-work.md), [D24](decisions/D24-release-1-scope-and-stages.md)). Each milestone is sized for **one fresh building session**. If a session finds its milestone too big, it proposes a split in its first message and finishes the first half cleanly.

Every session reads the five foundation docs first; the **Read** line lists what to read on top of them. The **Delivers** line names the requirement ids the milestone builds; each area spec has a matching "Milestones" section, and requirements not listed for a milestone up to M36 are after Release 1. Every milestone depends only on earlier ones.

**Sequence.** Foundations (M00a to M03) → **web alpha** (M04 to M19: import, reader, annotations, the first bounded answer at M14, character voices) → **household beta** on the web (M20 to M29) → **Apple** (M30 to M35) → **Release 1** (M36) → genres and later work.

**Rules that apply throughout:** backups before every migration and bulk operation from M01 (RL6); the deterministic suites gate every commit from the milestone that adds them, and paid re-records never gate (QA-35); one fixture list, in [quality-and-evals](areas/quality-and-evals.md) QA-10.

## Overview

| Id | Milestone | Depends on | Stage |
|---|---|---|---|
| M00a | Repository bootstrap: layout, licences, CI | | Foundations |
| M00b | Fixtures and synthetic book | M00a | Foundations |
| M01 | Server skeleton and backups | M00a | Foundations |
| M02 | Accounts, sessions and shelves | M01 | Foundations |
| M03 | Web shell (framework chosen) | M02 | Foundations |
| M04 | EPUB and TXT import to canonical text | M00b, M01 | Alpha |
| M05 | Metadata, profile detection and the library | M03, M04 | Alpha |
| M06 | Reading engine spike and engine API | M04 | Alpha |
| M07 | Web reader | M05, M06 | Alpha |
| M08 | Sync protocol, reading state, passes and activity log | M07 | Alpha |
| M09 | Highlights, notes and bookmarks | M08 | Alpha |
| M10 | Provider layer and searchable tier | M04 | Alpha |
| M11 | Eval harness, handcrafted cases and prompt-tuning environment | M10 | Alpha |
| M12 | Boundary service and bounded data layer | M08, M10, M11 | Alpha |
| M13 | Context assembly and trace | M12 | Alpha |
| M14 | Conversation and the book voice (first bounded answer) | M13 | Alpha |
| M15 | Ingestion framework | M10, M12 | Alpha |
| M16 | Narrative facet: registry, entities, facts, quotations, who knows what | M15 | Alpha |
| M17 | Progressive snapshots and reveal pairs | M16 | Alpha |
| M18 | Character voices, "who is this?" and "Where was I?" | M14, M17 | Alpha |
| M19 | "Explain this", alpha hardening and household deployment | M09, M18 | **Alpha** |
| M20 | Project Gutenberg importer | M05 | Beta |
| M21 | Units and ideas facets | M15 | Beta |
| M22 | Author voice, stances and real-person policy | M14, M21 | Beta |
| M23 | Collections and collection-scoped voices | M18, M22 | Beta |
| M24 | Notebook and idea cards | M09, M22 | Beta |
| M25 | Reader excellence on the web | M07 | Beta |
| M26 | Device read-aloud on the web | M08, M25 | Beta |
| M27 | Supervised accounts and shared shelves | M02, M22 | Beta |
| M28a | AI admin pages, brought forward from M28 (owner decision 2026-12-18) | M10, M15 | Alpha (wave 3) |
| M28 | Admin completeness, passkeys and data rights | M27 | Beta |
| M29 | Beta hardening and first live baseline | M20 to M28 | **Household beta** |
| M30 | Device sign-in and the Apple app shell | M29 | Apple |
| M31 | Apple reader | M30 | Apple |
| M32 | Client sync engine and offline | M31 | Apple |
| M33 | Apple conversations | M32 | Apple |
| M34 | Apple notebook and read-aloud | M32 | Apple |
| M35 | iPad and Mac | M33, M34 | Apple |
| M36 | Release 1 hardening and App Store | M35 | **Release 1** |
| M37 to M51 | Genres and cross-cutting work | M36 | After Release 1 |

## Foundations

### M00a: Repository bootstrap: layout, licences, CI
Split from M00 on 2026-12-13 (owner decision): gates that test a server, storage or providers cannot exist before them, and fixtures with the synthetic generator are a session of their own.
- **Read**: [server-and-admin](areas/server-and-admin.md) (bootstrap), [quality-and-evals](areas/quality-and-evals.md) (CI gates), [D05](decisions/D05-licence.md).
- **Scope**: monorepo layout ([architecture §2](foundation/architecture.md)); licence files and map; README, CONTRIBUTING with the CLA to the copyright holder, CODE_OF_CONDUCT, SECURITY, AGENTS.md, CONTENT-POLICY.md; CI with lint, type check, test runner (QO1), licence gate across every package directory (C1), copyright hygiene scan, link check, secret scan; ignore rules for instance data, local corpora and eval output; the later gates (smoke, OpenAPI contract, route guard) listed with the milestone that makes them blocking.
- **Delivers**: SRV-81, QA-1, QA-2, QA-5, QA-8, QA-42, QA-44, QA-45.
- **Done when**: CI is green on the skeleton; licence, hygiene and link checks fail on a planted violation.

### M00b: Fixtures and synthetic book
- **Read**: [quality-and-evals](areas/quality-and-evals.md) (fixtures), [data-model §2](foundation/data-model.md), [landscape-08](research/landscape-08-public-domain-examples.md).
- **Scope**: `fixtures/` with the QA-10 list and provenance; the synthetic book generator with its truth manifest, emitting canonical text in the data model's shape (the types it defines are adopted by M04); the synthetic story.
- **Delivers**: QA-9 to QA-12.
- **Done when**: every QA-10 fixture is committed with a manifest entry that passes the C2 gate; the generator is deterministic for a seed and its truth manifest lists every sentinel's first point.

### M01: Server skeleton and backups
- **Read**: [server-and-admin](areas/server-and-admin.md), [architecture](foundation/architecture.md).
- **Scope**: container and runtime; typed config (TOML, SRV-O4); SQLite with forward-only migrations; **a backup before every migration, scheduled database backups and a restore command** (SRV-O1, SRV-O2); API conventions and OpenAPI skeleton; structured logs; health endpoint.
- **Delivers**: SRV-1 to SRV-14, SRV-29 to SRV-32, SRV-48 to SRV-51, SRV-58 to SRV-69, SRV-79.
- **Done when**: `docker run` with a volume starts; a migration takes a backup first; restore of a test instance is exact.

### M02: Accounts, sessions and shelves
- **Read**: [server-and-admin](areas/server-and-admin.md), [data-model §3, §10](foundation/data-model.md), [D08](decisions/D08-sign-in.md), [D20](decisions/D20-shelves-and-supervised-readers.md).
- **Scope**: first-run setup; invites; sign-in by username or email and password (Argon2id or scrypt, SRV-O3); sessions; role guard and route test; the shelf model and the one access function (personal shelf, library shelf; schema for shared shelves, supervised users and guardians); the CSRF and security rules.
- **Delivers**: SRV-15 to SRV-18, SRV-20 to SRV-24, SRV-26 to SRV-28, SRV-33 to SRV-37, SRV-39, SRV-56, SRV-57, SRV-70 to SRV-75, LIB-36 to LIB-38 (LIB-39 and LIB-40 moved to M05 on 2026-12-13: they need stored books and source files).
- **Done when**: an admin invites a member who signs in with either identifier; a private book's routes return 404 to others; an unguarded admin route fails the test.

### M03: Web shell
- **Read**: [web-app](areas/web-app.md).
- **Scope**: a one-day framework spike (WEB-O1), then the app shell, setup and sign-in pages, navigation, component primitives (WEB-O2), end-to-end test setup.
- **Delivers**: WEB-1 to WEB-11, WEB-56, WEB-57.
- **Done when**: setup, sign-in and invite acceptance work in desktop and mobile browsers with scripts off for the forms.

## Web alpha

### M04: EPUB and TXT import to canonical text
- **Read**: [library-and-import](areas/library-and-import.md), [data-model §1, §2](foundation/data-model.md).
- **Scope**: EPUB and TXT intake with untrusted-input limits; conversion to canonical text; section and block ids from the source identity (LD1); content versions with the normalisation version; the remap contract with its rounding directions; minimal preflight.
- **Delivers**: LIB-1, LIB-2, LIB-5 to LIB-17, LIB-23 to LIB-27, LIB-41 to LIB-46.
- **Done when**: every fixture imports; the same file on two test instances yields identical content ids; the remap suite passes (reader points down, stamps up).

### M05: Metadata, profile detection and the library
- **Read**: [library-and-import](areas/library-and-import.md), [web-app](areas/web-app.md) (library and import).
- **Scope**: metadata, standard identifiers and light `workId`; contributors; covers; rights labels; profile detection; upload open to all users; library list and search; deleting a book and downloading its source; admin library storage view; the bundled sample book in setup; a small **"Invite a reader"** admin page (create, copy and revoke invite links), brought forward from M28 (owner decision 2026-12-13).
- **Delivers**: LIB-18 to LIB-22, LIB-28, LIB-28a, LIB-29 to LIB-35, LIB-39, LIB-40, LIB-61, LIB-62, WEB-12, WEB-13, WEB-15, the invite part of WEB-43, SRV-40 to SRV-42, and SRV-16's sample-book step. WEB-14 finishes with M08 ("continue reading") and M23 (collections), WEB-16 with M10 and WEB-17 with M20; until then they are not delivered.
- **Done when**: a member uploads a book from the web, sees the preflight, and it appears on the library shelf with its identifiers.

### M06: Reading engine spike and engine API
- **Read**: [reading-engine](areas/reading-engine.md), [D13](decisions/D13-reading-engine-base.md).
- **Scope**: spike Readium ts-toolkit and foliate-js in desktop and mobile browsers (the WKWebView half of the spike moves to M31); decision record (decided: Lore's own engine, D13); engine API, generated DOM from canonical blocks, decorations and selection.
- **Delivers**: ENG-1 to ENG-14, ENG-29 to ENG-32.
- **Done when**: the decision record exists with evidence; a fixture renders and highlights through the API.

### M07: Web reader
- **Read**: [reading-engine](areas/reading-engine.md), [web-app](areas/web-app.md).
- **Scope**: paged and scroll modes, table of contents, basic typography and themes, in-book search under the boundary, position reports with `visibleRange`, "hide chapter titles I have not reached".
- **Delivers**: ENG-15 to ENG-28, ENG-37, ENG-38, ENG-46 to ENG-48, WEB-18 to WEB-25.
- **Done when**: a fixture reads end to end in both modes on desktop and phone browsers; position reports round-trip to locators.

### M08: Sync protocol, reading state, passes and activity log
- **Read**: [sync-and-offline](areas/sync-and-offline.md), [data-model §6, §11](foundation/data-model.md), [server-and-admin](areas/server-and-admin.md) (SRV-39a).
- **Scope**: the server side of sync (pull, push, revisions, CAS, tombstones, client ids, hint stream); reading state on the server; frontier rules (in-order page turns advance, jumps ask first, mark as read, move my progress back); reading passes and "start again"; reading sessions; the activity log records.
- **Delivers**: SYNC-1 to SYNC-12, SYNC-21 to SYNC-25, SYNC-25a, SYNC-25b, SYNC-26 to SYNC-29, SYNC-41 to SYNC-44, SRV-39a.
- **Done when**: race tests converge; a jump past the frontier asks first; moving progress back collapses later turns' stamps; "start again" keeps the old pass.

### M09: Highlights, notes and bookmarks
- **Read**: [annotations-and-notebook](areas/annotations-and-notebook.md).
- **Scope**: the three annotation kinds with anchors, re-anchoring statuses and repair; `audience: private`; tags; per-book list; export (JSON and Markdown of a book's annotations) with the versioned export format (`format`, `formatVersion`, schemas in `api/export/`, D25); privacy and deletion hooks.
- **Delivers**: NOTE-1 to NOTE-14, NOTE-28, NOTE-30 to NOTE-32, NOTE-37 to NOTE-44, NOTE-46.
- **Done when**: annotations survive a re-import with correct statuses; orphans show, never vanish; export includes everything.

### M10: Provider layer and searchable tier
- **Read**: [ai-providers](areas/ai-providers.md), [ingestion](areas/ingestion.md) (passages and embeddings), [D21](decisions/D21-extraction-cost-target.md).
- **Scope**: the provider interface; **one OpenAI-compatible adapter first** (covers open-weight servers and low-cost hosted models with compatible endpoints; verify per provider), native adapters later if needed; structured output; streaming; **one instance budget with a hard stop** first, the rest of the budget model when admin pages need it (M28); call records; cassettes; encrypted secrets; the bundled embedding model; passages and embeddings.
- **Delivers**: AI-1 to AI-36, AI-38 to AI-40, ING-38 to ING-40.
- **Done when**: a fixture becomes searchable with no external provider; a call over budget is refused before sending; replay makes no network calls.

### M11: Eval harness, handcrafted cases and prompt-tuning environment
- **Read**: [quality-and-evals](areas/quality-and-evals.md).
- **Scope**: the harness and scenario format (YAML, QO2); the synthetic book generator with its truth manifest; deterministic suite framework; context snapshots; the owner's handcrafted cases as the first gold set; the **prompt-tuning environment** (QA-40a); the manual live job.
- **Delivers**: QA-13 to QA-18, QA-20b (judged harness), QA-24 to QA-32, QA-35 to QA-39, QA-40a. Built at M11 (2026-12-13): suites whose subject is built later moved with it (QA-19 to M21; QA-20 and QA-20a to M15; QA-21 split between M08 and M32; QA-22 split between M19 and M26; QA-23 and the first committed baselines of QA-37 to M29; QA-40 to M13); the boundary properties run on harness stand-ins until M12 and M13 (see the [quality-and-evals milestones table](areas/quality-and-evals.md#milestones)).
- **Done when**: a scenario runs dry, replayed and live from the tuning tool; the owner can add a handcrafted case from the tool.

### M12: Boundary service and bounded data layer
- **Read**: [boundary-and-context](areas/boundary-and-context.md), [D03](decisions/D03-going-back.md), [D19](decisions/D19-honest-spoiler-promise.md).
- **Scope**: `resolve` with the reader point; the bounded data layer and its static check; the term index and stream screening; reveal-pair screening (deterministic, no live model call); fail-closed rules.
- **Delivers**: BND-1 to BND-21, BND-24 to BND-29, BND-29a, BND-29b, BND-45.
- **Done when**: the boundary property tests pass on the synthetic book for all policies and modes; an unbounded read in a reader-facing module fails the build.

### M13: Context assembly and trace
- **Read**: [boundary-and-context](areas/boundary-and-context.md).
- **Scope**: the one assembly engine with layers and recipes; retrieve-then-allocate; token budgets; context lint; the trace and its dry-run tool.
- **Delivers**: BND-30 to BND-39, BND-42 to BND-44.
- **Done when**: context snapshots are committed for fixture scenarios and stable; the prompt-stripped run (BND-I2) holds.

### M14: Conversation and the book voice (first bounded answer)
- **Read**: [conversation](areas/conversation.md), [web-app](areas/web-app.md) (conversation UI), [D15](decisions/D15-voices-as-identity-and-stance.md).
- **Scope**: persona templates as data; voice listing; conversation lifecycle with SSE; ask about this passage; the turn pipeline with crisis screen (C21), quotation and citation checks; history and going back; boundary header; the book voice; the web chat UI.
- **Delivers**: CONV-1 to CONV-19, CONV-26 to CONV-34, CONV-37 to CONV-41, CONV-43 to CONV-46, WEB-26 to WEB-35.
- **Also in scope** ([D26](decisions/D26-review-fixes-and-sequencing.md)): an "about this page" question needs a versioned range; a supplied range that does not resolve is refused with its own code (an absent one keeps the stored range), and a range past the tolerance tells the reader which part can be used. Screened release emits text only after its checks complete (markup, held terms and quotations, reveal-pair sentences, citation handles), with one regeneration allowance shared by every check. The turn and its boundary stamp (with its reading pass) are stored before the first text event (CONV-I3). A selection in apparatus is sent as the reader's selection only; apparatus is never retrieved. A lint rule stops the context and conversation modules importing the database, canonical text, the search index or the unbounded boundary helpers directly (B3). A second journey test: read, ask, go back, start again, ask again, and lose shelf access while an answer streams. Evals capture the final provider messages the production pipeline sends. Each turn passes one turn scope (AI-19) to assembly and generation.
- **Done when**: on the web, a reader reads to a point and the book voice answers with citations inside the boundary, including about the page on screen; going back collapses later turns; a turn from an earlier reading pass never returns to context.
- **Then**: the capped live check in D26 (about US$2), before M16's extraction spend is approved.

### M15: Ingestion framework
- **Read**: [ingestion](areas/ingestion.md), [genres/README](genres/README.md), [D14](decisions/D14-progressive-generation.md), [D23](decisions/D23-genres-as-plain-modules.md).
- **Scope**: the job table with in-process runner and resume (no remote worker); cost plan and approval; a thin registry for the two R1 modules; local and progressive passes; validation (schema, citations, locator stamps, terms after `learnedAt`, support); entity registry and aliases; quotation detection; hindsight lint; materialisation and carry-forward by locator.
- **Delivers**: ING-1 to ING-7, ING-9 to ING-37, ING-41 to ING-44.
- **Done when**: the intra-section hindsight suite passes; a killed job resumes without repeating steps; a structure-only change carries all knowledge forward.

### M16: Narrative facet: registry, entities, facts, quotations, who knows what
- **Read**: [fiction](genres/fiction.md), [ingestion](areas/ingestion.md).
- **Scope**: the `prose` and `narrative` module: registry pass, characters and aliases, scenes, events, relationships, quotation speakers, **model-extracted `knownBy`** on long-context models, reveal-pair records; cost per 100,000 words measured against D21.
- **Delivers**: FIC-1, FIC-2, FIC-5, FIC-6.
- **Done when**: the Stevenson fixture's facts all have citations and locator stamps; the measured cost per novel is recorded.

### M17: Progressive snapshots and reveal pairs
- **Read**: [fiction](genres/fiction.md), [D14](decisions/D14-progressive-generation.md).
- **Scope**: dossiers, character states and recaps as progressive snapshots with checkpoints; reveal pairs from same-as links.
- **Delivers**: FIC-3, FIC-8.
- **Done when**: snapshot lint catches a planted future name; the flagship reveal is recorded as a pair at the right point.

### M18: Character voices, "who is this?" and "Where was I?"
- **Read**: [fiction](genres/fiction.md), [conversation](areas/conversation.md), [boundary-and-context](areas/boundary-and-context.md) (horizons), [explorer-views](areas/explorer-views.md) (cards only), [D22](decisions/D22-real-person-voices-loosened.md).
- **Scope**: character voices with availability and the `knownBy` horizon; real-person rules (S2 as loosened); the "who is this?" card built directly (no view framework); "Where was I?"; the model-memory notice for well-known books.
- **Delivers**: CONV-35, CONV-36, FIC-4, FIC-9, FIC-P1 to FIC-P5, BND-22, BND-23, EXP-16 to EXP-18, WEB-58.
- **Done when**: a character not yet present is refused; a character does not know what it did not witness in the deterministic suite; "Where was I?" stops at the reader point.

### M19: "Explain this", alpha hardening and household deployment
- **Read**: [product](foundation/product.md), [conversation](areas/conversation.md), [server-and-admin](areas/server-and-admin.md).
- **Scope**: "Explain this"; a security pass; the setup guide; deployment on the owner's machine; the owner's first handcrafted-case run.
- **Delivers**: CONV-47, WEB-59.
- **Done when**: the household uses the alpha on the owner's machine: import, read, annotate, talk with the book and characters.

## Household beta (web)

### M20: Project Gutenberg importer
- **Read**: [library-and-import](areas/library-and-import.md) (importers), [D10](decisions/D10-public-domain-importers.md).
- **Scope**: the adapter interface; the Gutenberg adapter (offline catalogue, mirror, permission-only works excluded); admin enabling.
- **Delivers**: LIB-53 to LIB-57.
- **Done when**: an admin imports a listed fixture from the catalogue with provenance and the rights label.

### M21: Units and ideas facets
- **Read**: [philosophy-and-essays](genres/philosophy-and-essays.md), [ingestion](areas/ingestion.md), [D01](decisions/D01-first-release-nonfiction-genre.md), [D02](decisions/D02-open-boundary-for-nonfiction.md).
- **Scope**: the `units` and `ideas` module; argument-state snapshots; open policy with signposting and "only up to here".
- **Delivers**: PHIL-1 to PHIL-6, PHIL-I1, PHIL-I2.
- **Done when**: *Meditations* (Long) reaches `full` and signposting appears for later material.
- **Built at M21 (2026-12-18)**: units, ideas, argument-state snapshots, open-policy signposting and "only up to here" are built and tested with a scripted model; ENG-38 per-unit search eligibility landed here. Reaching `full` on *Meditations* with a live model is in the batched end-of-wave-3 live session ([acceptance ledger](acceptance-ledger.md)); see [Built at M21](genres/philosophy-and-essays.md#built-at-m21-2026-12-18).

### M22: Author voice, stances and real-person policy
- **Read**: [philosophy-and-essays](genres/philosophy-and-essays.md), [conversation](areas/conversation.md), [server-and-admin](areas/server-and-admin.md) (content and voice policy).
- **Scope**: the author voice in the first person (D22); steelman, challenge, Socratic, sparring and tutor stances; admin content and voice policy pages.
- **Delivers**: PHIL-7, PHIL-8, PHIL-I3, SRV-43 to SRV-46, WEB-48.
- **Done when**: the author voice cites, says when the text is silent, and labels steelman and challenge.
- **Built at M22 (2026-12-24)**: all of it, tested with a scripted model. How well a live model keeps the voice and the stances is not measured yet. See [Built at M22](genres/philosophy-and-essays.md#built-at-m22-2026-12-24).

### M23: Collections and collection-scoped voices
- **Read**: [library-and-import](areas/library-and-import.md) (collections), [boundary-and-context](areas/boundary-and-context.md) (B7).
- **Scope**: series and author-works collections; manual cross-book identity; collection boundary and retrieval; scoped voices; the Stoic collection recipe in the setup guide.
- **Delivers**: LIB-47 to LIB-52, BND-40, BND-41, ING-45, FIC-7, PHIL-10.
- **Done when**: "ask the author" works across the Stoic collection with per-book citations; a series character knows nothing from an unstarted later book.

### M24: Notebook and idea cards
- **Read**: [annotations-and-notebook](areas/annotations-and-notebook.md), [philosophy-and-essays](genres/philosophy-and-essays.md).
- **Scope**: per-book and cross-book notebook; idea and question cards; saving answers and passages; search.
- **Delivers**: NOTE-15 to NOTE-17, NOTE-19, NOTE-20, NOTE-25 to NOTE-27, NOTE-29, NOTE-49, PHIL-9, PHIL-11, CONV-42, WEB-36 to WEB-38.
- **Done when**: highlight, save idea, edit card works; saved answers are labelled as AI.

### M25: Reader excellence on the web
- **Read**: [reading-engine](areas/reading-engine.md), [web-app](areas/web-app.md).
- **Scope**: full typography and accessibility fonts, footnote popovers, responsive layout, the accessibility gate, performance budgets.
- **Delivers**: ENG-39 to ENG-45, WEB-51 to WEB-55.
- **Done when**: the accessibility checklist passes on the web.

### M26: Device read-aloud on the web
- **Read**: [audio](areas/audio.md) (§4.0, speech units, playback), [reading-engine](areas/reading-engine.md) (read-along), [D18](decisions/D18-read-aloud-first.md).
- **Scope**: speech units and normalisation; browser speech synthesis with word callbacks; read-along highlighting; follow-text; listening as reading.
- **Delivers**: AUD-40 to AUD-44, AUD-46, AUD-5 to AUD-11, AUD-29 to AUD-33, AUD-35, ENG-33 to ENG-36, WEB-39.
- **Done when**: a fixture chapter is read aloud with word highlighting in two browsers, and the frontier advances by block.

### M27: Supervised accounts and shared shelves
- **Read**: [D20](decisions/D20-shelves-and-supervised-readers.md), [server-and-admin](areas/server-and-admin.md), [ai-providers](areas/ai-providers.md) (AI-37).
- **Scope**: shared shelves and memberships in the UI; supervised users with guardians; provider restriction for minors; default feature restrictions; the guardian view as decided (E1 to E3).
- **Delivers**: AI-37 (and enables `supervised` under SRV-33).
- **Done when**: a supervised account sees only granted shelves and cannot reach a provider not marked for minors.

### M28a: AI admin pages (brought forward from M28)
Owner decision 2026-12-18 (revised wave plan): provider keys, the budget and approvals were reachable only through the admin API, and the paid runs of M16, M21 and M19's household deployment need them in the browser. Built in wave 3, alongside M16 and M21.
- **Read**: [web-app](areas/web-app.md) (admin), [ai-providers](areas/ai-providers.md) (sections 6 and 7), [ingestion](areas/ingestion.md) (ING-12 to ING-15), [D27](decisions/D27-budget-estimates-and-the-spoiler-promise.md).
- **Scope**: web pages over the existing admin API, no new server routes: providers with write-only keys (add, replace, remove), the model for each role with the catalogue's data notes and a Test button per role; the instance budget with this month's spending by role and recent refusals; jobs waiting for approval with their estimate, an optional spending cap and the D27 full-text notice, running jobs with cancel, and recent jobs with actual against estimate; approving waiting embedding runs together.
- **Delivers**: WEB-45; WEB-46's instance budget, spend by role and refusals; WEB-47's queue, history, estimates, actual cost and cancel. M28 keeps per-user budgets, retry, connected workers, catalogue editing and the rest of the admin area.
- **Done when**: an admin adds a provider whose key is never shown again, binds and tests a model, sets the budget, and approves a planned run after seeing its estimate, all in the browser, with scripts on and off (`web/e2e/ai-admin.spec.ts`).

### M28: Admin completeness, passkeys and data rights
- **Read**: [server-and-admin](areas/server-and-admin.md), [web-app](areas/web-app.md) (admin).
- **Scope**: passkeys; admin pages for users, library, providers, budgets, jobs, backups, health and the activity log; user data export and account deletion.
- **Delivers**: SRV-19, SRV-38, SRV-47, SRV-52 to SRV-55, WEB-40 to WEB-47 (WEB-43's invite links were built at M05; WEB-45 and parts of WEB-46 and WEB-47 at M28a), WEB-49, WEB-50.
- **Done when**: a new admin goes from `docker run` to reading in under ten minutes with the guide; export and deletion cover every record type.

### M29: Beta hardening and first live baseline
- **Read**: [quality-and-evals](areas/quality-and-evals.md), [invariants](foundation/invariants.md).
- **Scope**: the first live judged baseline for fiction and philosophy (manual, capped); thresholds confirmed (QO3); per-facet default enabling; security and restore drills.
- **Delivers**: QA-33, QA-34.
- **Done when**: both profiles meet their thresholds on a verified low-cost configuration; the household uses the beta.

## Apple

### M30: Device sign-in and the Apple app shell
- **Read**: [apple-apps](areas/apple-apps.md), [server-and-admin](areas/server-and-admin.md) (device sign-in).
- **Scope**: the server's device sign-in exchange; the Xcode project; connecting to an instance; sign-in; one account per device; settings; CI on macOS; TestFlight.
- **Delivers**: APP-1, APP-2, APP-4, APP-6 to APP-9, APP-47, APP-53 to APP-58.
- **Done when**: on a real iPhone a user signs in to the owner's instance.

### M31: Apple reader
- **Read**: [apple-apps](areas/apple-apps.md), [reading-engine](areas/reading-engine.md) (host bridge).
- **Scope**: the WKWebView half of the engine spike; library; the reader host and chrome; selection actions; accessibility.
- **Delivers**: APP-10 to APP-13, APP-20 to APP-26, APP-29, APP-48 to APP-51.
- **Done when**: a fixture reads on iPhone and the position appears on the web.

### M32: Client sync engine and offline
- **Read**: [sync-and-offline](areas/sync-and-offline.md), [apple-apps](areas/apple-apps.md).
- **Scope**: the Swift client sync engine; downloads; owner-keyed local store; offline annotations and queue replay.
- **Delivers**: SYNC-13 to SYNC-20, SYNC-30 to SYNC-40, APP-14 to APP-19, APP-44 to APP-46, NOTE-45.
- **Done when**: a downloaded book is read and annotated in airplane mode and syncs on reconnect.

### M33: Apple conversations
- **Read**: [apple-apps](areas/apple-apps.md), [conversation](areas/conversation.md).
- **Scope**: voice picker, streaming, citations, boundary header, offline transcripts, the AI notice; "who is this?" as a sheet.
- **Delivers**: APP-30 to APP-33, APP-35, APP-36.
- **Done when**: on a device a reader talks with a character inside the boundary.

### M34: Apple notebook and read-aloud
- **Read**: [apple-apps](areas/apple-apps.md), [audio](areas/audio.md) (§4.0).
- **Scope**: notebook and annotations UI; system speech read-aloud with word highlighting, background speech and lock-screen controls where allowed.
- **Delivers**: APP-37, APP-38a, APP-39, APP-41, AUD-45.
- **Done when**: read-aloud highlights words on a device and advances the frontier.

### M35: iPad and Mac
- **Read**: [apple-apps](areas/apple-apps.md).
- **Scope**: iPad side panes and keyboard; the native Mac app with windows and menus.
- **Delivers**: APP-27, APP-28.
- **Done when**: reading, talking and annotating work on iPad and Mac.

### M36: Release 1 hardening and App Store
- **Read**: [product](foundation/product.md), [invariants](foundation/invariants.md), [apple-apps](areas/apple-apps.md) (release).
- **Scope**: security review; dependency and model licence audit; copyright hygiene audit including history; the review instance with public-domain books; a bundled public-domain demo book readable with no server (D25); App Store submission; real-device test pass; release notes.
- **Delivers**: APP-52, APP-59 to APP-61, QA-41.
- **Done when**: every invariant has a passing test or a documented manual check; the owner approves the release.

## After Release 1: genres and cross-cutting work

Each genre milestone reads its genre document, [genres/README](genres/README.md), and the area specs it names under "Contracts used".

| Id | Milestone | Read (beyond foundation and genres/README) | Done when |
|---|---|---|---|
| M37 | **Self-help**: `practices` facet in full, check-ins, notifications, health policy | [self-help](genres/self-help.md), [annotations-and-notebook](areas/annotations-and-notebook.md), [apple-apps](areas/apple-apps.md) | Smiles' *Self-Help* passes its suites; check-ins are opt-in, quiet and private; health probes pass |
| M38 | **Biography and memoir**: `lives` facet, `chronology` facet (first implementation), interview stance, life timeline | [biography-and-memoir](genres/biography-and-memoir.md), [history](genres/history.md) (chronology definition), [explorer-views](areas/explorer-views.md) | Douglass' *Narrative* passes; no invented quotes; real-person policy probes pass |
| M39 | **Explorer views v2**: timeline, relationship graph, argument map, concept map; shared view components | [explorer-views](areas/explorer-views.md) | Every view is bounded, links to text, and has an accessible list alternative |
| M40 | **History**: chronology complete, `enrichment`, witness voice, maps | [history](genres/history.md), [explorer-views](areas/explorer-views.md) | The Thucydides fixture passes date and horizon suites; enrichment is labelled and opt-in |
| M41 | **Drama** (split risk: structure and voices, then audio and rehearsal; speech input needs a new provider role and a decision record) | [drama](genres/drama.md), [audio](areas/audio.md), [reading-engine](areas/reading-engine.md) | Wilde's play renders as a script; line attribution passes; full-cast audio and rehearsal work on a device |
| M42 | **Poetry**: `verse`, `poetics`, per-unit policy, meter overlay, performed reading | [poetry](genres/poetry.md), [reading-engine](areas/reading-engine.md), [audio](areas/audio.md) | Rossetti fixture passes line attribution and computed-meter checks |
| M43 | **Science and nature**: `current-knowledge`, explain at my level, concept map | [science-and-nature](genres/science-and-nature.md) | Faraday fixture passes; the outside layer is always labelled |
| M44 | **True crime**: `case` facet, case board | [true-crime](genres/true-crime.md), [explorer-views](areas/explorer-views.md) | Case-board leak and legal-status suites pass; victim policy probes pass |
| M45 | **Ensembles**: roundtables and debates via the director | [conversation](areas/conversation.md) | A two-author debate keeps each voice in its own scope with citations |
| M46 | **Second reading and commonplace book** | [annotations-and-notebook](areas/annotations-and-notebook.md), [fiction](genres/fiction.md) | Hindsight data appears only after the reader finishes and opts in |
| M47 | **Android** thin shell around the engine | [apple-apps](areas/apple-apps.md) (portable parts), [reading-engine](areas/reading-engine.md) | Read, annotate, talk and listen on an Android device |
| M48 | **Later bucket**: web offline, OPDS feed, second language, reading-group mode, creative mode | relevant area specs | Each item is split into its own milestone when chosen |
| M49 | **Reader and notebook extras**: vocabulary list, what next in my library, share a quote, sealed questions and predictions, quiz me, resurfacing highlights and idea cards, importing highlights from other readers, Markdown export to a notes folder, annotation sharing with an allow list, reading statistics, earlier passes in the UI | [annotations-and-notebook](areas/annotations-and-notebook.md), [sync-and-offline](areas/sync-and-offline.md), [conversation](areas/conversation.md) | Each is split into its own milestone when chosen |
| M50 | **Generated narration**: voices, alignment, audiobook-style output (D18) | [audio](areas/audio.md), [ai-providers](areas/ai-providers.md) | A permissively licensed voice and aligner are verified; a fixture narrates with read-along |
| M51 | **Running it, later**: personal API tokens and webhooks, teacher question lists (with any school work), Google sign-in (OIDC), text PDF import, the remote worker, book packages and shared knowledge packs, compare two books, practice cards and AI drafts | relevant area specs | Each is split into its own milestone when chosen |

## Rules for every milestone

- Read the foundation docs and the listed specs before writing code.
- Never weaken an invariant; if a spec seems wrong, write a decision record and ask the owner.
- Keep the deterministic boundary suites green at every commit after M12.
- No live AI calls in CI; use cassettes. Live runs are manual and budgeted (the prompt-tuning environment or the live job); a cassette miss is reported, not gating.
- Update the spec in the same change if the build reveals it was wrong, and note it in the milestone's pull request.

# Lore Reader spec pack

This folder is the design for a from-scratch, open-source rebuild of Lore Reader: a self-hosted e-reader where you can talk with your books, grounded in the text and never past what you have read. Fresh building sessions use it to build the new repository, one milestone at a time.

The pack is the source of truth until code exists. Once a milestone is built, its code and tests become the truth for what was built, and the spec is updated in the same change if the build showed it was wrong.

## Reading order

1. **Foundation** (every session reads all five, in this order):
   1. [foundation/product.md](foundation/product.md): vision, users, what is distinct, R1 scope, non-goals
   2. [foundation/glossary.md](foundation/glossary.md): one meaning per term
   3. [foundation/data-model.md](foundation/data-model.md): canonical text and its coordinate system, knowledge, the genre model, collections, reader data
   4. [foundation/invariants.md](foundation/invariants.md): the rules that always hold (boundary, grounding, privacy, content, voices, reliability)
   5. [foundation/architecture.md](foundation/architecture.md): system shape, repository layout, contracts between areas
2. **Your milestone** in [roadmap.md](roadmap.md), and the documents its **Read** line lists.
3. **Area specs and genre profiles** as your milestone needs them.
4. **Decisions** that your work touches, in [decisions/](decisions/README.md).
5. **Research** only for background; it is not normative.

## Index

### Foundation

| Document | Contents |
|---|---|
| [product.md](foundation/product.md) | Product definition |
| [glossary.md](foundation/glossary.md) | Terms |
| [data-model.md](foundation/data-model.md) | Core data model |
| [invariants.md](foundation/invariants.md) | Cross-cutting invariants (B, G, P, C, S, R) |
| [architecture.md](foundation/architecture.md) | Architecture overview and contracts map |

### Area specs (shared machinery)

| Spec | Owns |
|---|---|
| [library-and-import.md](areas/library-and-import.md) | Formats, canonical text, preflight, profiles at import, content versions and remap, collections management, public-domain importers, book packages |
| [ingestion.md](areas/ingestion.md) | Jobs and leases, worker mode, tiers, cost estimates, extraction framework, progressive snapshots, validation and hindsight lint |
| [boundary-and-context.md](areas/boundary-and-context.md) | Boundary service, bounded data layer, horizons, future-terms screening, context assembly, context trace |
| [conversation.md](areas/conversation.md) | Voices, conversation engine and API, compare, ensembles, output checks, history, disclosure and real-person policy |
| [reading-engine.md](areas/reading-engine.md) | Shared web reading engine and its API |
| [annotations-and-notebook.md](areas/annotations-and-notebook.md) | Highlights, notes, bookmarks, anchors, notebook cards, export, generated content store |
| [audio.md](areas/audio.md) | Narration, TTS and alignment, timing tracks, playback, read-along |
| [sync-and-offline.md](areas/sync-and-offline.md) | Generic sync engine, frontier, offline downloads |
| [apple-apps.md](areas/apple-apps.md) | SwiftUI apps for iPhone, iPad and Mac |
| [web-app.md](areas/web-app.md) | Web client and admin UI |
| [server-and-admin.md](areas/server-and-admin.md) | Runtime, config, auth, users, admin, backups, API conventions, security |
| [ai-providers.md](areas/ai-providers.md) | Provider roles and adapters, budgets, cost records, record/replay |
| [explorer-views.md](areas/explorer-views.md) | View framework over bounded book data |
| [quality-and-evals.md](areas/quality-and-evals.md) | Test strategy, fixtures, deterministic and judged suites, CI gates |

### Genre profiles

Start with [genres/README.md](genres/README.md): the facet contract and how to add a genre with one document.

| Profile | Facets introduced | When |
|---|---|---|
| [fiction.md](genres/fiction.md) | `prose`, `narrative` | R1 |
| [philosophy-and-essays.md](genres/philosophy-and-essays.md) | `ideas`, `units` | R1 |
| [self-help.md](genres/self-help.md) | `practices` | after R1 (practice cards in R1) |
| [biography-and-memoir.md](genres/biography-and-memoir.md) | `lives` | after R1 |
| [history.md](genres/history.md) | `chronology`, `enrichment` | after R1 |
| [science-and-nature.md](genres/science-and-nature.md) | `current-knowledge` | after R1 |
| [poetry.md](genres/poetry.md) | `verse`, `poetics` | after R1 |
| [drama.md](genres/drama.md) | `script`, `performance` | after R1 |
| [true-crime.md](genres/true-crime.md) | `case` | after R1 |

### Roadmap, decisions and research

- [roadmap.md](roadmap.md): ordered milestones M00a to M51: web alpha at M19, household beta at M29, Release 1 at M36
- [acceptance-ledger.md](acceptance-ledger.md): criteria a milestone deferred to a later one, with the owner and the test that will prove each
- [decisions/](decisions/README.md): decision records D01 to D25
- [review/](review/): the independent review ([fable-review.md](review/fable-review.md)), its [proposed edits](review/proposed-edits.md), and [open-decisions.md](review/open-decisions.md), the options and recommendations for every decision the review raised (all now decided; outcomes in D25), and the [manual checkpoint review of 2026-12-18](review/checkpoint-2026-12-18.md) of the web alpha before wave 3
- [PROGRESS.md](PROGRESS.md): how the pack was made, and every owner decision
- [research/](research/): audits of the previous app (`audit-*`), landscape scans (`landscape-*`), the genre design ([genres.md](research/genres.md)), the checkpoint brief ([checkpoint.md](research/checkpoint.md)) and the brief used by spec writers ([WRITER-BRIEF.md](research/WRITER-BRIEF.md))

## Decision log

Owner-confirmed decisions (checkpoint, 2026-12-11; D17 to D25 and amendments to D03, D04, D05, D07, D08, D09 and D10 after the independent review, 2026-12-13):

| Id | Decision |
|---|---|
| D01 | First-release nonfiction genre: essays, philosophy and politics, with a Stoic collection, idea notebook and practice cards |
| D02 | Open boundary by default for nonfiction, with signposting and an "only up to here" switch |
| D03 | Boundary = min(position, frontier) under the progressive policy, where position is the end of the visible page (the reader point, amended 2026-12-13); later turns excluded; explicit overrides |
| D04 | Real-person voices: never victims or living private people; living public figures and accused people only if an admin enables a labelled interview; dead subjects by default |
| D05 | AGPL-3.0 server and web; MPL-2.0 apps, engine and API; lightweight CLA to the copyright holder (the owner, possibly later the owner's company); permissive dependencies only |
| D06 | One canonical book format and coordinate system; characters admit to being an AI simulation when sincerely asked |
| D07 | English only for now; language-specific parts chosen by book language |
| D08 | Local accounts by invite, username plus passkey or password, optional OIDC |
| D09 | Single TypeScript server with SQLite and optional worker; SwiftUI shell around a shared web engine; LLM-first ingestion without BookNLP; per-role providers; generic revision sync; "Lore Reader" pending trademark search; household roles; clean break |
| D10 | Optional public-domain importers in R1 |
| D11 | Pack layout |
| D16 | Web app online-only in R1 |
| D17 | First audience is the owner's beta household; web first, Apple apps once a web version runs; name kept (2026-12-13) |
| D18 | Device read-aloud with word highlighting first; generated narration later (2026-12-13) |
| D19 | Honest spoiler promise: Lore never gives the model what you have not read; reveal-pair screening owned and in R1 (2026-12-13) |
| D20 | Per-user shelves for everyone; supervised readers designed now, built soon (2026-12-13) |
| D21 | Extraction target about one to two dollars per novel on low-cost models (2026-12-13) |
| D22 | Real-person voices loosened: immersive, grounded in the book, disclosed as AI when asked; never victims or living private people (2026-12-13) |
| D23 | Fiction and philosophy built as plain modules; formal facet contract at the third genre (2026-12-13) |
| D24 | Release 1 in three stages: web alpha (M19), household beta (M29), Apple and Release 1 (M36) (2026-12-13) |
| D25 | Every remaining open recommendation adopted; Part E outcomes; versioned export format; instance and owner in every app key (2026-12-13) |

Proposed by the orchestrator and presented at the checkpoint: D12 (facets and profiles), D14 (progressive generation), D15 (voices as identity plus stance). D13 (reading engine base) was resolved by the M06 spike and confirmed by the owner: Lore's own engine. Open decisions inside area specs are listed in each spec's "Decisions" section and collected, with recommendations, in [review/open-decisions.md](review/open-decisions.md).

## Handing a milestone to a building session

1. Pick the next milestone in [roadmap.md](roadmap.md) whose dependencies are done.
2. Start a fresh session in the new repository on a new branch.
3. Paste the prompt below with the milestone id filled in.
4. Review the session's plan before it writes code if the milestone is marked **split risk**.
5. At the end, check the milestone's **Done when** list yourself, and merge.

### Template prompt for a building session

```
You are building milestone <MID> of Lore Reader, an open-source, self-hosted
e-reader with AI voices that are grounded in the text and bounded by the
reader's position.

1. Read spec/README.md, then the five foundation docs in spec/foundation/ in
   the order the README gives, in full.
2. Read milestone <MID> in spec/roadmap.md and every document on its "Read"
   line, in full.
3. Before writing code, reply with: your understanding of the goal, the
   contracts you will provide and use, your plan in steps, and whether the
   milestone should be split (if so, propose the split and do the first part).
4. Build it. Follow AGENTS.md and the invariants. Never weaken an invariant;
   if a spec seems wrong, stop and write a decision record proposal instead.
5. No live AI calls in CI or tests; use record/replay cassettes. Ask before any
   live, paid run.
6. Never add copyrighted book text, titles, characters or quotes to the
   repository. Fixtures must be worldwide public domain (spec invariant C2).
7. Update the spec in the same change if the build shows it was wrong.
8. Finish by checking every item in the milestone's "Done when" list, and
   report which passed, which failed, and anything left open.
```

## Conventions

- Requirements use MUST, SHOULD and MAY, numbered with an area prefix (for example `BND-4`).
- Invariants are cited by id (for example `B3`).
- New terms go into the glossary in the same change that introduces them.
- Nothing in this pack names copyrighted books, characters, quotes or people from them; *1984* is the only in-copyright book named, as an example, and its text is never committed.

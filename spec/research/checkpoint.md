# Checkpoint brief

Phase 4 brief for the owner. The owner's answers are recorded in `spec/PROGRESS.md`; this file stays as the record of what was proposed.

## 1. Product definition (one page)

**Vision.** Lore Reader is a self-hosted e-reader where you can talk with your books. Pause anywhere and talk to a character, the author, the person a book is about, or the book itself. Every answer is grounded in the text and never goes past what you have read. It is a genuinely good reader first: beautiful typography, accessibility fonts, paged and scroll modes, annotations, audio with word-level read-along, offline reading and sync.

**Target users.**
1. Thoughtful readers who run their own library: a household on one instance, with a shared library and private books.
2. Readers of idea-heavy nonfiction who want to think with a book, not just finish it.
3. Later: teachers and small reading groups running an instance for a class or a club.

**What makes it distinct.**
1. Spoiler-bounded conversation, enforced in the data layer and tested.
2. Position-aware voices: only who has appeared, knowing only what they know at that point.
3. Grounded, faithful voices: cited answers, verbatim quotes, an author's actual arguments.
4. Every kind of book: a composable genre model (facets and profiles) designed in from the start, with groups of books in the first release.
5. The book as structured data: exportable, explorable, extensible.
6. Self-hosted, open source, provider-agnostic: bring your own keys or local models; the project ships software, never content.

Commercial readers now offer position-limited book Q&A (Kindle's "Ask this Book", Google Play Books' book insights). None offer character or author voices, genre-aware tools, self-hosting or open data. Spoiler discipline is now table stakes; voices, genres and openness are the differentiators.

**Non-goals.**
- Hosting, distributing or fetching copyrighted books. Public-domain importers only, respecting each source's terms.
- A generic document chatbot or notebook-LM clone. Lore is a reader with grounded voices, not a RAG tool for any PDF.
- DRM removal or store integrations.
- Social features, public communities or sharing generated content publicly.
- Classroom management, grading, mastery tracking or LMS integration (a later school edition may revisit some of this).
- Training or fine-tuning models on users' books.
- Generated images, video or music in the first release.
- Creative continuations or fan fiction in the first release (a later, labelled, opt-in creative mode at most).

## 2. Genre model in short

Full design: `research/genres.md`.

- **Facets** are plug-in capabilities with a fixed contract (structure, data, extraction, boundary, voices, tools, audio, policies, evals). **Profiles** are named bundles of facets with defaults. Books get a profile at import (detected, editable) and can mix facets (historical fiction, verse novels, essay collections).
- **Boundary policies**: progressive (fiction, drama, memoir, true crime, narrative history), per-unit (poetry, anthologies) and open with signposted forward references (philosophy, self-help, science). Voices also have horizons (what a character witnessed, what a witness could know at a date).
- **Voices** are identities (character, person as portrayed, author, narrator, book, labelled composite witness, ensembles) with stances (conversation, interview, tutor, coach, sparring, steelman, Socratic, close reader, director, rehearsal partner, investigator).

| Genre | First release | Later highlights |
|---|---|---|
| Fiction | character chat, ask the book, "who is this?", recap, series collections | who-knows-what, relationship map, roundtables, second reading |
| Essays, philosophy, politics (recommended R1) | ask the author across their works, idea notebook, steelman and challenge, Socratic dialogue, idea to practice card, compare two books | argument maps, debates, concept tracker, commonplace book |
| Self-help | (practice cards via the Stoics) | evidence check, check-ins, apply-it coaching, weekly review |
| Biography and memoir | | interview the subject as portrayed, life timeline, "what did they know?" |
| History | | timelines, cause chains, era lens, labelled eyewitness, maps |
| Science and nature | | explain at my level, concept map, then and now |
| Poetry | | close reading, meter and rhyme overlay, performed reading, ask the poet |
| Drama | | script layout, rehearsal mode, full-cast audio, who heard what |
| True crime | | bounded case board, what did investigators know, legal status labels |

## 3. Groups of books

Collections of four kinds: series (detected from metadata, confirmed), author works (suggested automatically), reading lists (made by the reader), and comparisons (ad hoc). The collection boundary is the union of each member's boundary under its own policy, with series order respected; unread open-policy books are signposted when used and can be excluded. Voices can be scoped to a collection (a philosopher across their works, a series character across books read so far). Each book keeps its own position and frontier. R1: series, author works, collection-scoped voices and two-book compare.

## 4. Second opinions on the previous decisions

| # | Decision | Verdict | Why |
|---|---|---|---|
| 1 | One TypeScript server, one container, SQLite, one data directory; optional worker for heavy jobs | **Keep** | Nothing in the genre or group scope needs another store. Per-book vector search fits sqlite-vec. The worker pulls jobs over HTTP so ingestion and TTS can move to a stronger machine. |
| 2 | Native SwiftUI shell on iOS and macOS around a shared web reading engine; Android later | **Keep, with one addition** | Verse, script and read-along layout should be written once. Addition: build the engine on an existing permissive engine (Readium ts-toolkit or foliate-js, chosen by a spike) around Lore's own canonical format, rather than from scratch. |
| 3 | LLM-first ingestion on the server as resumable, in-order jobs; BookNLP out of the core | **Keep, strengthened** | Verified: BookNLP is English-only, effectively unmaintained since 2021, and its weights licence is unstated. Strengthen with progressive generation (no hindsight by construction), facet-driven passes, tiers (readable, searchable, full) and a cost estimate before every run. |
| 4 | AGPL-3.0 server and web; MPL-2.0 native apps, engine and API spec; lightweight CLA | **Keep, with a caution** | Sound split (MPL is App Store friendly). A CLA deters some contributors, and relicensing only works if every dependency is permissive: keep GPL code out of the server and engine (Calibre, Pandoc, espeak-ng only as optional external processes). |
| 5 | Each AI role bound to its own provider and model behind one thin interface; OpenAI-compatible plus native adapters; small bundled embedding model; reader works with no AI | **Keep** | Roles: chat, extract, embed, judge, tts, align. A thin own interface beats a large framework. Bundled embedding: a small MIT-licensed model (bge-small class), licence verified at build time. |
| 6 | Server-authoritative sync: per-record revisions with compare-and-swap, client ids, tombstones, per-user change feed; offline in native apps; web online-only at first | **Keep** | The old app implemented the same protocol three times; build one generic sync engine for every record type. Notes on conflict keep both versions rather than overwrite. |
| 7 | Keep "Lore", published as "Lore Reader" | **Keep, pending a trademark search** | Not verified in this session. A search should be done before the public release. |
| 8 | Going back: the boundary follows where the reader is now | **Refine** | Keep the rule, add a frontier: boundary = min(position, frontier), so peeking ahead never moves the boundary forward. Turns made under a later boundary are excluded from context and collapsed in the transcript. Reader overrides ("use my furthest point", "whole book") are explicit and visible. Applies to the progressive policy only. |
| 9 | Household on one instance; shared library by default; private books optional | **Keep** | Add roles from the start (admin, member; supervised accounts later for schools) and per-book profile and voice controls for admins. |
| 10 | Clean break, no migration of beta data | **Keep** | |
| A | (Unconfirmed) One canonical book format with one text coordinate system | **Adopt** | Every audit found index-space mismatches (chapter versus section versus paragraph) at the root of the worst bugs. Extended for verse lines, speeches, units and audio timings. |
| B | (Unconfirmed) Characters stay in voice but admit to being an AI simulation when sincerely asked | **Adopt, extended** | Plus a persistent simulation label, and stricter real-person rules (no invented quotes; no voices for victims or living private individuals). |

## 5. Proposed pack structure

```
spec/
  README.md              reading order, index, decision log, milestone hand-off, prompt template
  PROGRESS.md            phase and owner decisions
  roadmap.md             ordered build milestones
  foundation/            read by every building session
    product.md
    architecture.md
    glossary.md
    data-model.md        canonical text, locators, facts, entities, provenance, facets, profiles, voices, collections
    invariants.md        boundary, ownership, privacy, content and real-person policy
  areas/                 machinery every genre plugs into
    library-and-import.md
    ingestion.md
    boundary-and-context.md
    conversation.md
    reading-engine.md
    annotations-and-notebook.md
    audio.md
    sync-and-offline.md
    apple-apps.md
    web-app.md
    server-and-admin.md
    ai-providers.md
    explorer-views.md
    quality-and-evals.md
  genres/                one document per genre profile; a new genre adds one file
    README.md            facet contract and how to write a profile
    fiction.md  philosophy-and-essays.md  self-help.md  biography-and-memoir.md
    history.md  science-and-nature.md  poetry.md  drama.md  true-crime.md
  decisions/             short decision records
  research/              audits, landscape scans, genres.md, this brief
```

## 6. Questions only the owner can answer

Asked with the question tool; answers go to `PROGRESS.md`.

1. First-release nonfiction genre (recommendation: essays and philosophy with the ideas facet, the idea notebook and practice cards).
2. Open boundary by default for nonfiction (recommendation: yes, with signposting and a "only up to here" switch).
3. Real-person voices: living public figures and accused people (recommendation: off by default, admin can enable an interview stance "as portrayed"; never victims or living private individuals).
4. Licence and CLA (recommendation: keep AGPL/MPL plus a lightweight CLA).
5. Language scope for the first release (recommendation: English UI and English books first, with nothing in the data model that assumes English).
6. Going-back refinement (recommendation: min(position, frontier) with explicit overrides).
7. Canonical format and AI disclosure proposals (recommendation: adopt both).
8. Accounts and sign-in (recommendation: local accounts with passkeys or passwords, optional OIDC; no third-party sign-in required).

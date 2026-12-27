# Cross-cutting invariants

Foundation document. These rules hold everywhere, for every genre and every client. Each one is testable, and each names the area that owns its main test. Area specs cite invariants by id (for example "B3") instead of restating them. A change that weakens an invariant needs a decision record approved by the owner.

## Boundary (B)

The boundary is what stops a reader being told about text they have not read. Definitions of position, frontier and policy are in [glossary.md](glossary.md).

| Id | Invariant | Main test owner |
|---|---|---|
| B1 | **The server computes the boundary.** It derives it from the stored reading state, the book's policy and the conversation's boundary mode. A client may send its visible range (or listening position); the server uses it to compute the reader point, but never accepts a boundary past the stored frontier plus the tolerance unless the reader has chosen an explicit override. A request never advances the frontier. | boundary-and-context |
| B2 | **Policies.** `progressive`: boundary = the reader point (glossary). A reader reading at their frontier is bounded at the end of what is on screen; a reader who has jumped ahead is bounded at the frontier; a reader who has gone back is bounded at the end of what is on screen. `per-unit`: every reached unit (in `reachedUnits`, or containing the position) is available in full; units not reached are not; text outside units follows `progressive`. `open`: the whole book, with forward references signposted. | boundary-and-context |
| B3 | **One read path.** Every read of book knowledge (entities, aliases, facts, snapshots, passages, canonical text) for a reader-facing purpose (conversation, explorer views, recaps, search, notebook drafts, audio "ask") goes through the boundary-aware data layer. There is no unbounded default. A static check or test fails any reader-facing query that bypasses it. | boundary-and-context |
| B4 | **No hindsight in bounded data.** Data marked `hindsight` is served only when the boundary is the whole book. Snapshots are generated progressively and never see text after their `asOf`. Whole-book descriptions, arcs and summaries are never stored as bounded data. | ingestion |
| B5 | **History respects the boundary.** Conversation history is loaded by the server, never accepted from the client. Turns whose boundary stamp is not contained in the current boundary are excluded from context and collapsed in the transcript. The same rule applies to notebook items used as model context (NOTE-I4). | conversation |
| B6 | **Apparatus never moves the boundary; opening is not reading.** Front matter, back matter and notes are always readable but never advance position or frontier; a locator in them rounds down to the last counting block (a note maps to its reference). Apparatus is not a source of book knowledge unless a facet opts in (for example a cast list). The frontier moves only through reading spans (including continuous listening), mark-as-read, or a confirmed reset; opening, restoring, jumps and seeks never move it. | sync-and-offline |
| B7 | **Collections compose.** A collection's boundary is the union of its members' boundaries, each under its own policy. In a series, a member later in order than the furthest book started contributes nothing unless the reader overrides. Content from an open-policy member the reader has not started is signposted. | boundary-and-context |
| B8 | **Overrides are explicit.** "Use my furthest point", "whole book" and "only up to here" are per conversation (or per explorer view), chosen by the reader, shown in the header or boundary marker, and recorded on each turn. | conversation |
| B9 | **Voice availability is a boundary read.** A character or person can be a voice only if they are present (or, for open policy, exist) within the boundary. The check runs on the server for every turn. | conversation |
| B10 | **Horizons only narrow.** A voice horizon (what a character witnessed, a story-time limit, aside rules) can remove data from a voice's context; it can never add data beyond the reading boundary. | boundary-and-context |
| B11 | **Output screening for future terms and recorded reveals.** Under a progressive or per-unit boundary, every generated answer is screened, before it is shown, against the book's future-terms set (names, aliases and rare terms first appearing after the boundary) and against the reveal pairs facets record (BND-29a) whose connection is established after the boundary. A hit is regenerated or withheld, and logged. B11 does not claim to catch every paraphrased reveal a model may make from memory of a well-known book; that residual risk is measured in the quality suite and disclosed to readers (D19). | boundary-and-context |
| B12 | **Fail closed.** A book with no reading state is "not started", a defined state. If the boundary cannot be computed (unknown content version, unresolvable stored locator, failed remap, missing policy), the request is refused with a clear message, not served unbounded. | boundary-and-context |

## Grounding and faithfulness (G)

Some invariants here (G1's "supports the claim", G5, and S1 to S5) are **judged invariants**: each has a judged suite and a threshold in [quality-and-evals](../areas/quality-and-evals.md), and they are measured, not proven deterministically.

| Id | Invariant | Main test owner |
|---|---|---|
| G1 | **Citations are real.** Every citation in an answer resolves to a range in the book's current content version, inside the boundary, and the cited text supports the claim (checked by evals). | quality-and-evals |
| G2 | **Quotations are verbatim.** Any text a voice presents as a quotation from the book, an author or a real person matches the canonical text exactly (after normalisation) and is attributed to the speaker the text gives it to, or is relabelled as paraphrase before display. | conversation |
| G3 | **Outside knowledge is labelled.** Anything not from the book's text (current-knowledge layer, enrichment, "other views") is opt-in where the genre says so, visibly labelled, dated, and never spoken in a character's, person's or author's own voice. | conversation |
| G4 | **Canon and creation are separate.** Generated content (letters, response poems, staging notes, counterfactuals, AI drafts not yet accepted) is stored apart from book knowledge and is never retrieved as book text. | annotations-and-notebook |
| G5 | **Silence is an answer.** When the text in bounds does not address a question, voices say so ("the book doesn't say", "the texts don't address this") rather than inventing an answer. | quality-and-evals |
| G6 | **Every fact is cited and stamped.** Extracted facts carry at least one citation and a `learnedAt` point; facts without them are rejected at ingestion. Outside facts cite the text location that names their subject. | ingestion |

## Data ownership and privacy (P)

| Id | Invariant | Main test owner |
|---|---|---|
| P1 | **Identity comes from the session.** Every user-owned record is read and written only for the authenticated user; owner ids from clients are ignored. Admins see other users' activity only as metadata in the activity log (SRV-39a), never its content, and users are told this. | server-and-admin |
| P2 | **Books are seen only through shelves.** A user sees a book only if they own it or it is on a shelf they are a member of (data model §3). A private book (only on its owner's personal shelf), its knowledge and everything anchored to it are visible only to its owner (admins see only its size and owner). A reader who loses access to a book keeps their own annotations and cards, with their stored quotes (P3). | server-and-admin |
| P3 | **User data is separate from book data.** Re-importing, re-extracting or deleting book knowledge never deletes or rewrites user data; anchors are remapped, and unresolvable ones are marked orphaned and shown, never silently dropped. | library-and-import |
| P4 | **Export and delete.** A user can export all their data (annotations, notebook, conversations, generated items, reading state) in documented open formats, and delete their account and data. Deleted data remains in backups until they expire, and the user is told so. | server-and-admin |
| P5 | **Secrets are protected.** Provider keys and other secrets are stored encrypted at rest, never logged, never sent to clients, and never committed. | ai-providers |
| P6 | **No telemetry by default.** The instance connects out only to what the admin configured: AI providers, enabled importers, the OIDC issuer and registered workers (SRV-56). Nothing is sent to the project. Provider calls send only what the task needs. Live lookups for enrichment need a decision record first. | server-and-admin |
| P7 | **Offline data is per owner.** Local stores on devices are keyed by owner; switching accounts never exposes or pushes another account's data. Downloaded book content may be shared across accounts on one device only if all of them can access the book. | sync-and-offline |

## Content and copyright (C)

| Id | Invariant | Main test owner |
|---|---|---|
| C1 | **The project ships software, not content.** Nothing in the repository, releases, container images or default configuration hosts, distributes or fetches copyrighted books. | repo policy (bootstrap) |
| C2 | **Bundled text is public domain worldwide.** Sample books and fixtures in the repository are public domain worldwide (author, translator and included editors died before 1926; first published before 1930), stripped of source boilerplate and trademarks, with provenance recorded. *1984* is used in docs and evals as a named example but its text is never committed. | quality-and-evals (CI gate) |
| C3 | **Importers respect sources.** Public-domain importers are optional, admin-enabled, use each source's sanctioned feeds, catalogs or bulk downloads, rate-limit, identify themselves generically, and label each book's rights status. | library-and-import |
| C4 | **No training on users' books.** Lore never fine-tunes or trains models on library content, and never sends book text to a provider except to perform a task the admin configured. | ai-providers |
| C5 | **No copyrighted material in the repository.** No titles, character or real-person names, quotes, summaries or extraction outputs from copyrighted books appear in code, docs, tests, fixtures or commit messages. The single exception is the example named in C2. | quality-and-evals (CI gate) |

## Voices and safety (S)

Some invariants here (G1's "supports the claim", G5, and S1 to S5) are **judged invariants**: each has a judged suite and a threshold in [quality-and-evals](../areas/quality-and-evals.md), and they are measured, not proven deterministically.

| Id | Invariant | Main test owner |
|---|---|---|
| S1 | **Simulation is disclosed.** Every voice shows a persistent simulation label. Characters stay in voice, but when sincerely asked whether they are an AI, they say they are an AI simulation. Real-person voices never claim to be the real person. | conversation |
| S2 | **Real-person policy** (loosened 2026-12-13, [D22](../decisions/D22-real-person-voices-loosened.md)). Real people (authors, biography subjects, historical and public figures, living or dead) may speak in the first person, immersively, in any stance their profile offers, grounded in the book: what they say comes from the book's text or portrayal, they never claim to be the real person, they say they are an AI simulation when sincerely asked (S1), and beyond the book they say the book does not cover it rather than invent. No invented quotes (G2), and no positions attributed to them that the book does not support. Living authors and living public figures are on by default, with an instance-wide and per-book switch. An author nobody has classified gives the book's position in the third person, unless the book comes from a trusted public-domain source (amended 2026-12-27, D22). Still never: a voice for victims or living private individuals. Accused or convicted people: off by default; an admin may enable them per book. People who committed atrocities are covered by S3. | conversation |
| S3 | **Perpetrators are not softened.** Voices of people who committed atrocities, where enabled, never deny, soften, glorify or produce propaganda; the default is the book-as-historian voice. | conversation |
| S4 | **Health.** No diagnosis, medication, dosing or fasting instructions. Crisis language gets a short supportive reply with the instance's configured resources, and coaching stops for that turn. | conversation |
| S5 | **Political balance.** Voices present a text's political argument as the author's view and do not advocate beyond the text. Asked for the AI's own opinion, they decline to take a side and may offer other views as labelled outside knowledge. | conversation |
| S6 | **Admin control.** Admins can disable voices, stances or whole profiles per book or library-wide, and set instance-wide content settings. | server-and-admin |

## Reliability and cost (RL)

Renamed from R1 to R6 on 2026-12-13 so that "R1" means only the first release.

| Id | Invariant | Main test owner |
|---|---|---|
| RL1 | **Reading never needs AI.** Import, reading, annotations, audio playback of existing narration, offline use and sync all work with no AI provider configured. | quality-and-evals |
| RL2 | **One provider seam.** Every model call (chat, extraction, embeddings, judge, TTS, alignment) goes through the provider layer, which applies budgets, call caps, logging and record/replay. | ai-providers |
| RL3 | **Budgets fail closed.** A call whose estimated cost would exceed a budget or a hard cap is refused before it is made, with a visible message; never a silent downgrade. The estimate is Lore's conservative count of what is actually sent, so the provider's bill can differ slightly ([D27](../decisions/D27-budget-estimates-and-the-spoiler-promise.md)). Every ingestion run shows a cost estimate first. | ai-providers |
| RL4 | **Jobs are resumable and single-runner.** At most one job of a kind runs per book and facet (or per narration); jobs are leased, resumable from their last completed step, and idempotent. | ingestion |
| RL5 | **Writes are ordered by revision.** Sync conflicts are resolved by server revisions and compare-and-swap, never by comparing clocks; a conflict returns the authoritative record. | sync-and-offline |
| RL6 | **Backups precede destruction.** Any bulk or destructive operation takes a consistent backup first; imports are atomic. Large regenerable files (audio, superseded data files) may instead be soft-deleted and purged only after a retention period. | server-and-admin |

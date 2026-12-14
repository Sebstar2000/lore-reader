# D25: Open recommendations adopted

Status: **confirmed by the owner** (2026-12-13, third round of answers to the independent review). The owner accepted parts B2, B3, C, D and E of [open-decisions](../review/open-decisions.md) as recommended, and left the review's "decide now" items (section 6.3) to the spec session.

This record is the single place a building session checks before re-opening any of these questions. Each area spec's Decisions section carries a status line pointing here.

## Part B2: defaults confirmed

All ten defaults in open-decisions B2 stand as applied: the Release 1 cuts (D24), one account per device in the apps, passkeys and the Mac in Release 1, the real-person safety floor with living authors on by default (D22), the metadata-only admin activity log (SRV-39a), one compatible adapter and one budget first, supervised accounts in the household beta, and supervised uploads to the reader's own shelf with a guardian's permission.

## Part B3: review ideas

| Idea | Outcome |
|---|---|
| 14 Demo book in the app | **Release 1** (M36): the Apple apps bundle one worldwide public-domain book readable with no server; it helps App Review and first impressions (APP-D6) |
| 18 Vocabulary list, 20 What next in my library, 21 Share a quote, 22 OPDS and position sync, 23 Personal API tokens and webhooks, 24 Teacher question lists and hot seat | After Release 1 (roadmap M48 and M49; `product.md` "After Release 1") |
| 25 Web article import | Not planned (it pulls Lore toward a read-later tool); listed under non-goals |

## Review section 6.3: decided by the spec session

| Topic | Decision |
|---|---|
| Versioned export format | **Adopted now.** Every export (user data, notebook, book knowledge) carries a `format` name and a semantic `formatVersion`, and the schema for each version is committed under `api/export/`. A reader of a newer minor version ignores unknown fields; a major version change keeps a converter from the previous one. This is the "open data" promise and is cheap only if done from the first export (M09). |
| Instance and owner in every local key in the apps | **Adopted now.** Every local store key, file path and cache key in the Apple apps includes the instance id and the owner's user id (APP-19, APP-I3), even though Release 1 holds one account per device, so multi-account later needs no migration. |
| Content ids, passes, session log, `workId`, annotation audience, shelves, multi-language, children | Already decided (D20, D24, LD1, SYNC-25a, SYNC-25b, data model) |
| Group boundary for reading together | Not now (owner, second round) |

## Part C: review findings

All applied as recommended on 2026-12-13, in the specs named in open-decisions part C. Notable ones: the CI licence gate's scope and allow-list (QA-42); backups not downloadable through the web (SRV-52); `screenQuote` (BND-17a); one withhold message and one spelling per error code; trace content visible to its owner only; the deterministic crisis screen (CONV-26 step 3); outside-knowledge notes not served under a progressive policy; the reliability invariants renamed RL1 to RL6 so "R1" means only the release; last writer wins per text field with history in Release 1 (C38); speech units never span blocks (C32); one budget a month with a hard stop in Release 1 (C36); the markup spike at M14 (C45). C42 was not applied: who-knows-what stays model-extracted (second round).

## Part D: the pack's open decisions

Every open recommendation in the area specs and genre profiles is adopted as written there, with these specifics:

| Id | Outcome |
|---|---|
| D-AI-1 | bge-small-en-v1.5 if its licence verifies and it wins the small retrieval eval at M10; otherwise the runner-up |
| D-AI-3 | Settled in `architecture.md` §3 (environment variable or key file); removed from the open list |
| D-AI-6 | M10 names one verified low-cost configuration per role that meets D21 (low-cost hosted models, for example from Google, or open-weight models) |
| ND5 | The generated-items store is built with its first writer, after Release 1 |
| ND8 | A reader keeps their own quotes and notes when they lose access to a book (P2 as written) |
| APP-D5 | Fixed at M30 (first app milestone): current major OS versions minus one |
| APP-D6 | Review instance with public-domain books, plus the bundled demo book (B3) |
| APP-D8 | iPhone and iPad first (M30 to M34), then the Mac (M35) |
| Audio OD-1, OD-2, OD-4 | Left for the generated-narration milestone (M50), under D18's licence rule |
| BND-OD5 | Apparatus is not a source of knowledge unless a facet opts in (data model §2 already says so) |
| CONV-O3 | Contributors carry `realPerson`, default `living-public`; D22 applies |
| CONV-O4 | No runtime judge in Release 1 (consistent with the no-live-call rule for screening) |
| EXP-OD1 | The `views/` package is created only when the view framework is built (after Release 1); Release 1 cards are built directly (D24) |
| ING-O2 | Facets mark every fact type voices quote or rely on for support verification, using a low-cost model; the cost is measured against D21 at M16 |
| LO1, LIB-O5 | Settled in the second round |
| QO1, QO2 | Vitest and Playwright; YAML scenarios with JSON Schema |
| QO3 | The thresholds as listed; the owner confirms them at the first live baseline (M29) |
| QO6 | The owner's handcrafted cases (second round) |
| D13 | Readium ts-toolkit with readium-css behind the Engine API, unless the M06 spike shows otherwise. **The M06 spike showed otherwise: Lore's own engine, confirmed by the owner (see D13).** |
| SRV-O1 to SRV-O4 | Database snapshot plus content-addressed files; instance key excluded from backups; Argon2id if the binding passes, else scrypt; TOML |
| SO1 to SO6 | As recommended; SO2's tolerance is also the reader point's cap (BND-2) |
| WEB-O1 to WEB-O3 | SvelteKit after a one-day spike at M03; a headless primitives library; server-render chrome only |
| FIC-D1 to FIC-D8 | As recommended; FIC-D4 and FIC-D5 are checked against D21 at M16 and M17; FIC-D7 settled (BND-29a) |
| PO-1, PO-3, PO-4 | As recommended (Epictetus split into two books for the author-works collection) |
| BIO, DRA, HIS, POE, SCI, SH, TC items | As recommended, at their genre milestone. HIS-OD6: the anachronism check becomes a pattern check that may escalate to one judge call (allowed after Release 1). SH-D5: ship no crisis numbers; generic text plus an admin warning. SH-O3 and TC-O2 settled in the second round |

## Part E: new questions

| Id | Outcome |
|---|---|
| E1 | A guardian sees a supervised reader's **reading progress only** (books, how far, when), never conversations, notes or highlights. The supervised reader is told this. (The recommendation allowed "nothing" or "progress only"; the spec session chose progress, which matches the household's admin activity log.) |
| E2 | A guardian confirms age and consent when creating a supervised account, plus the provider restriction for minors (AI-37) |
| E3 | Supervised readers get everything except real-person voices and the true-crime profile by default; guardians may change it |
| E4 | Shared shelves appear in the UI with supervised accounts (M27) |
| E5 | Per-turn cost target: under one US cent for a typical conversation turn on the recommended low-cost chat configuration, published with each release (D21) |
| E6 | `wellKnown` defaults on for public-domain importer books and off for uploads; admins can change it |
| E7 | Generated narration returns when a permissively licensed voice and aligner are verified (M50) |
| E8 | Settled: Release 1 is M36 |
| E9 | Activity log kept 365 days by default, admins only, users told, instance switch to turn it off |
| E10 | No further ebook sources until asked; each is added after checking its terms |
| E11 | "Explain this": the system dictionary first, the book-aware gloss on tap |

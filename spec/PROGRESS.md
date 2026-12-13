# Spec pack progress

Working log for the Lore Reader spec pack. Kept short: the current phase and every decision the owner has made.

## Current phase

Phases 5 and 6 complete; final mechanical checks and summary.

## Phases

| Phase | Status |
|---|---|
| 0. Orient (read-only) | done |
| 1. Audit of the old app (Sonnet subagents) | done |
| 2. Landscape scan (Sonnet subagents) | done |
| 3. Genre and interaction design (`research/genres.md`) | done |
| 4. Checkpoint with the owner | done |
| 5. Write the pack | done |
| 6. Build roadmap | done (`roadmap.md`) |

## Owner decisions

Recorded at the Phase 4 checkpoint (2026-12-11). Brief: `research/checkpoint.md`.

| # | Question | Decision |
|---|---|---|
| D01 | First-release nonfiction genre | Essays, philosophy and politics (ideas facet), launched with a Stoic collection, the idea notebook and idea-to-practice cards. Self-help with check-ins is the next genre milestone. |
| D02 | Default boundary for nonfiction | Open by default (philosophy, self-help, science), with forward references signposted and a per-conversation "only up to here" switch. Fiction, memoir, drama and true crime default to progressive. |
| D03 | Going back | Refined rule: boundary = min(current position, frontier); turns made under a later boundary are excluded and collapsed; "use my furthest point" and "whole book" are explicit, visible overrides. |
| D04 | Real-person voices | Never for victims or living private individuals. Living public figures and accused or convicted people: off by default; an admin can enable a labelled "as portrayed" interview that never invents quotes. Dead historical figures and biography subjects: interview mode on by default. |
| D05 | Licence | Server and web AGPL-3.0; native apps, reading engine and API spec MPL-2.0; lightweight CLA. Dependencies kept permissive; GPL tools only as optional external programs. |
| D06 | Canonical format and AI disclosure | Adopt both: one canonical book format with one coordinate system; characters stay in voice but admit to being an AI simulation when sincerely asked, with a persistent simulation label. |
| D07 | Language scope | English UI and English books in R1; data model and pipeline language-neutral. |
| D08 | Sign-in | Local accounts via admin invite links, passkeys or passwords; optional OIDC single sign-on. |
| D09 | Other earlier decisions | Accepted as in `research/checkpoint.md` section 4: single TS server + SQLite + optional worker; SwiftUI shell around a shared web engine built on an existing permissive engine (spike); LLM-first in-order ingestion without BookNLP, progressive generation, cost estimates, tiers; per-role providers behind a thin interface; one generic revision sync engine, notes keep both on conflict; "Lore Reader" pending trademark search; household with admin and member roles; clean break. |
| D10 | Public-domain importers | Optional, admin-enabled importers for public-domain sources using sanctioned feeds or catalogs, rate-limited, with per-book rights labels. In the first public release. |
| D11 | Pack layout | Foundation, area specs, one file per genre profile, decision records, roadmap. |

## How the pack was written

- **Research** (Phases 1 and 2): eleven audits of the previous app and eight landscape scans, by Sonnet subagents, saved in `research/`. Several landscape agents could not reach some sites through the network proxy; unverified items are marked in each report.
- **Design** (Phase 3): `research/genres.md`, written by the orchestrator.
- **Foundation, decisions, facet contract, roadmap and this README**: written by the orchestrator.
- **Area specs and genre profiles**: written by Opus subagents from `research/WRITER-BRIEF.md`. All 23 were interrupted by an account usage limit before writing, then resumed and completed. Three area specs (library and import, web app, explorer views) finished before the interruption.
- **Consistency pass**: the orchestrator read every area spec and genre profile in full and resolved conflicts between them (about 70 items), including: the per-unit "reached" rule (now a stored `reachedUnits` set), search past the boundary (hidden with no count until the reader reveals it), whether listening and the visible page count as reading (yes, with a dwell rule), the instance key's location, the alternates naming for sync conflicts, apparatus never being a knowledge source by default, boundary stamps on turns, facet extensions, derived passes and facet output checks in the facet contract, and the `perpetrator` policy role.
- **Mechanical checks**: links, id references, section structure, glossary coverage and a hygiene scan, by a Sonnet subagent (`research/mechanical-checks.md`).

## Known limits

- Area specs and genre profiles run about 3,500 to 6,000 words each, longer than the 1,500 to 2,500 target, because each covers a wide scope and every facet is written against all ten parts of the contract. They can be trimmed later without changing decisions.
- Many licences (model weights, some libraries) and some public-domain details (Newgate Calendar compilers' dates) are marked "verify" and must be checked at build time.

## Independent review and owner answers (2026-12-13)

- An independent Claude session reviewed the pack at commit `ec9144b` and wrote [review/fable-review.md](review/fable-review.md) and [review/proposed-edits.md](review/proposed-edits.md). Both were brought onto this branch unchanged.
- The owner answered the review's questions. Answers 1 to 8 are recorded as D17 to D21 and as amendments to D03, D05, D07, D08 and D09.
- The review's blocking fixes were applied: remap direction (A1), the visible page and the reader point (A2), intra-section hindsight (A3), the honest spoiler promise with reveal-pair screening owned by the boundary spec (A4), stamps as locators (A5), a sign-in username (A7), and the foundation shapes the genres use (A9). Two closely related audio fixes (A14, A15) came with the read-aloud change.
- Held for the owner's answers: the roadmap re-plan, any cut to Release 1 scope, the review's new ideas, real-person stances (A33) and true crime "then and now" (A34). The roadmap carries a banner saying a re-plan is pending.
- Every remaining open decision, about 115 from the pack plus the review's unapplied findings and new questions, is collated with options and recommendations in [review/open-decisions.md](review/open-decisions.md).
- Second round (same day): the owner answered the held items. Recorded as D22 (real-person voices loosened), D23 (first genres as plain modules), D24 (Release 1 in three stages) and amendments to D04, D08, D10 and D19. The roadmap was re-planned (one session per milestone: web alpha at M19, household beta at M29, Release 1 at M36), and every area spec and both Release 1 genre profiles gained a "Milestones" table tagging each requirement. Defaults applied where the answers were silent are listed for confirmation in [review/open-decisions.md](review/open-decisions.md) part B2.
- Third round (same day): the owner accepted every remaining recommendation (review parts B2, B3, C, D and E) and left section 6.3 to the spec session. Recorded as D25 and amendments to D18, D20 and D21; the Part C fixes were applied across the specs (including renaming the reliability invariants to RL1 to RL6). No open decision remains in [review/open-decisions.md](review/open-decisions.md).

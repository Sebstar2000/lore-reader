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

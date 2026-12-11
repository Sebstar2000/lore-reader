# Spec pack progress

Working log for the Lore Reader spec pack. Kept short: the current phase and every decision the owner has made.

## Current phase

Phase 5: writing the pack (foundation first).

## Phases

| Phase | Status |
|---|---|
| 0. Orient (read-only) | done |
| 1. Audit of the old app (Sonnet subagents) | done |
| 2. Landscape scan (Sonnet subagents) | done |
| 3. Genre and interaction design (`research/genres.md`) | done |
| 4. Checkpoint with the owner | done |
| 5. Write the pack | in progress |
| 6. Build roadmap | not started |

## Owner decisions

Recorded at the Phase 4 checkpoint (2026-12-11). Brief: `research/checkpoint.md`.

| # | Question | Decision |
|---|---|---|
| D1 | First-release nonfiction genre | Essays, philosophy and politics (ideas facet), launched with a Stoic collection, the idea notebook and idea-to-practice cards. Self-help with check-ins is the next genre milestone. |
| D2 | Default boundary for nonfiction | Open by default (philosophy, self-help, science), with forward references signposted and a per-conversation "only up to here" switch. Fiction, memoir, drama and true crime default to progressive. |
| D3 | Going back | Refined rule: boundary = min(current position, frontier); turns made under a later boundary are excluded and collapsed; "use my furthest point" and "whole book" are explicit, visible overrides. |
| D4 | Real-person voices | Never for victims or living private individuals. Living public figures and accused or convicted people: off by default; an admin can enable a labelled "as portrayed" interview that never invents quotes. Dead historical figures and biography subjects: interview mode on by default. |
| D5 | Licence | Server and web AGPL-3.0; native apps, reading engine and API spec MPL-2.0; lightweight CLA. Dependencies kept permissive; GPL tools only as optional external programs. |
| D6 | Canonical format and AI disclosure | Adopt both: one canonical book format with one coordinate system; characters stay in voice but admit to being an AI simulation when sincerely asked, with a persistent simulation label. |
| D7 | Language scope | English UI and English books in R1; data model and pipeline language-neutral. |
| D8 | Sign-in | Local accounts via admin invite links, passkeys or passwords; optional OIDC single sign-on. |
| D9 | Other earlier decisions | Accepted as in `research/checkpoint.md` section 4: single TS server + SQLite + optional worker; SwiftUI shell around a shared web engine built on an existing permissive engine (spike); LLM-first in-order ingestion without BookNLP, progressive generation, cost estimates, tiers; per-role providers behind a thin interface; one generic revision sync engine, notes keep both on conflict; "Lore Reader" pending trademark search; household with admin and member roles; clean break. |
| D10 | Public-domain importers | Optional, admin-enabled importers for public-domain sources using sanctioned feeds or catalogs, rate-limited, with per-book rights labels. In the first public release. |
| D11 | Pack layout | Foundation, area specs, one file per genre profile, decision records, roadmap. |

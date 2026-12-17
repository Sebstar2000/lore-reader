# D26: Cross-milestone fixes after the external review, and sequencing around M14

Status: **confirmed by the owner** (2026-12-17, approving the plan drawn from the independent review of main at `06236ac`).

## Context
An independent review of the repository after M25 found that several contracts lost information as they crossed module boundaries: a reading report lost its pass, a bounded result kept its unfiltered source record, an embedding lost the turn's accounting, and a backup manifest could describe a different moment from its database snapshot. None of these was a leak in a running reader feature, because no answer reaches a reader before M14, but each becomes one as soon as M14 stores turns. The review also proposed testing one trustworthy answer early, before spending on extraction.

## Decision
1. **Repairs land before M14 stores turns**, in one cross-milestone PR:
   - Reading passes (SYNC-25a): reports, positions and mark-read carry the pass and generation they were captured under; a stale basis applies nothing. "Move my progress back" bumps the generation. Boundary stamps carry the pass, and history from another pass never enters context. The web client never rebases or retries a position after the reader closed the book.
   - Bounded views (BND-14): every served item is a view built field by field; no raw stored record, second citation list, presence map or payload object leaves the layer. A range is in bounds only when both ends are real, ordered places (G1), under every policy. Narrative characters need positive presence evidence to be voices (B9, BND-18).
   - Backups (SRV-49): the manifest's file list is read from the finished snapshot, and book-file garbage collection never runs between a snapshot and its manifest.
   - Provider accounting (RL3, AI-18 to AI-20, AI-24): see [D27](D27-budget-estimates-and-the-spoiler-promise.md).
2. **Items that belong in M14 itself** are listed in the roadmap's M14 entry: refuse an unresolvable "about this page" range, release screened text only after checks complete, persist the turn and its stamp before the first text event, keep apparatus selections as selections only, an import rule for the conversation code, a second journey test and evals that capture the final provider messages.
3. **A capped live check after M14.** Before approving M16's extraction spend, the owner tries the book voice on one public-domain book and the eval scenarios run once against a cheap live model, capped at about US$2 of provider spend (owner approval, 2026-12-17).
4. **Measure each knowledge layer.** M16 to M18 report what each added layer (facts, then snapshots, then voices) improves on the same eval questions, against D21's cost target.
5. **Revisit D24's order after household use.** If the household mostly asks for explanations and saves passages, the idea notebook comes before collections; if they return for characters, witness limits and reveal detection come first.
6. **Deferred with a ledger entry**: per-unit search eligibility in the engine (ENG-38) at M21, when per-unit import is enabled; a boundary-dependent display name for characters at M16. The [acceptance ledger](../acceptance-ledger.md) tracks every deferred criterion with its owner milestone and the test that will prove it.

## Not adopted
- A separate integration milestone before M13: M13 was already built, and one repair PR gives the same result.
- Disabling questions inside apparatus: a selection there is what the reader sees, so it is sent as their selection; apparatus is never retrieved and never moves the boundary (B6, CONV-18).
- A strict budget mode that refuses models without a guaranteed upper bound (see D27).
- A formal household trial at M14: M19 is the household deployment; the capped check gives the early signal.

## Consequences
The merge question for every PR adds: which module consumes this result, what happens if it arrives late, and which test at the consumer fails if the connection breaks (AGENTS.md).

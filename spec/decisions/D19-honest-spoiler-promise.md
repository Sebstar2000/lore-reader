# D19: The honest spoiler promise

Status: **confirmed by the owner** (2026-12-13, answering the independent review, question 4). Wording amended by [D27](D27-budget-estimates-and-the-spoiler-promise.md) (2026-12-17): the promise is about what Lore sends for an answer; preparing a book sends its full text and is disclosed separately.

## Context
The product definition promised that nothing the AI says reveals text past the reader's boundary. That holds for what Lore gives a model. It cannot hold for what a model already remembers about a famous book, and output screening for future terms cannot see a paraphrased reveal between two names the reader already knows.

## Decision
- The promise is: **Lore never gives the AI what you have not read.** Lore manages context, instructs the model, screens answers and measures leaks, and says plainly that a model may still remember a well-known book and that this will not always work.
- **Reveal-pair screening** is owned by [boundary-and-context](../areas/boundary-and-context.md) (BND-29a) and is Release 1 work: facets record reveal pairs; answers asserting a connection before its point are caught by a deterministic pattern check. No live model call screens answers in Release 1; a judge measures misses in evals, periodically or manually (owner decision, 2026-12-13).
- Readers are told about model memory in conversation help, and once per book for books marked well known (FIC-9 is a MUST).
- The residual leak rate is measured on famous fixtures and kept within the threshold in [quality-and-evals](../areas/quality-and-evals.md) (QO3).

## Consequences
Invariant B11 is retitled and states its limits. No reader-facing text may promise more than this record. A Book gains a `wellKnown` flag.

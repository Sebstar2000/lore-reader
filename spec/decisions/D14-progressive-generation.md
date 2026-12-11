# D14: Progressive generation of summaries and dossiers

Status: **proposed by the orchestrator** (part of decision D9's ingestion additions).

## Context
The worst spoiler leaks in the old app came from data: whole-book character descriptions, summaries written with hindsight and labels computed over the whole book, patched later at serving time.

## Decision
Every summary-like artefact (character dossiers, person situations, argument state, section recaps) is a snapshot generated in reading order from the previous snapshot plus the new text only, with an `asOf` point. Facts are stamped with `learnedAt` and citations. Whole-book artefacts may exist only as `hindsight` data, served only when the boundary is the whole book. A source-grounded lint checks each snapshot for names and rare terms that first appear after its `asOf`.

## Trade-offs
More model calls than one whole-book pass, and progressive passes cannot be parallelised across a book. Accepted: correctness of the boundary is the product. Mitigated by cheap models for snapshots, caching by input hash and cost estimates.

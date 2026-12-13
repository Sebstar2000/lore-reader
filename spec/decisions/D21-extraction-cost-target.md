# D21: Extraction cost target

Status: **confirmed by the owner** (2026-12-13, answering the independent review, question 8).

## Context
The fiction profile's estimate is 1.0 to 1.5 million input and 0.3 to 0.5 million output tokens per 100,000 words before support verification. On a mid-tier model that is around ten dollars a novel, which is too much for a household library.

## Decision
- Target: **about one to two US dollars of model cost to fully prepare a typical novel** (about 100,000 words) on the recommended default configuration.
- Defaults favour low-cost models: low-cost hosted models (for example from Google) and open-weight models, hosted or local. Ten dollars a novel is too much for the beta.
- There is no constraint on pace or on the owner's own spending for development and evals.

## Consequences
Extraction design choices are checked against the target: which fact types get support verification (ING-O2), whether a character state and a dossier share one call (FIC-D4), snapshot granularity (FIC-D5). The ingestion cost estimate reports cost per 100,000 words, and the measured figure is published with each release. A facet whose verified configuration cannot meet the target says so in its profile.

## Amendment (2026-12-13, D25)
A per-turn target is added: under one US cent for a typical conversation turn on the recommended low-cost chat configuration, published with each release.

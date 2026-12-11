# D12: Composable genre model (facets and profiles)

Status: **proposed by the orchestrator, presented at the checkpoint** (part of the genre model the owner accepted with D1 and D11).

## Context
The owner wants every genre designed in from day one, mixed-genre books handled, and new genres added without re-architecting.

## Options
1. A fixed list of genres with per-genre code paths.
2. Facets (composable capabilities with a fixed contract) bundled into named profiles; books get a resolved facet set.
3. Free-form per-book configuration with no presets.

## Decision
Option 2. Facets declare structure, data, extraction, boundary rules, voices, views, audio, policies and evals. Profiles are presets. Detection proposes a profile at import; readers and admins can edit it. Contract in [genres/README.md](../genres/README.md).

## Consequences
The core never branches on genre names. Each genre document defines the facets it introduces. Adding a facet to a book queues only that facet's extraction.

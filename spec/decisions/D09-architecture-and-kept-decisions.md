# D09: Architecture and other kept decisions

Status: **confirmed by the owner** (previous decisions 1, 2, 3, 5, 6, 7, 9, 10, with additions).

| Previous decision | Kept as | Addition |
|---|---|---|
| 1. One TypeScript server, one container, SQLite, one data directory; optional worker | kept | worker is the same codebase in worker mode, leasing jobs over HTTPS; the server stays the only writer |
| 2. SwiftUI shell on iOS and macOS around a shared web reading engine; Android later | kept | the engine is Lore's own, chosen by the M06 spike and confirmed by the owner (D13) |
| 3. LLM-first ingestion on the server as resumable, in-order jobs; BookNLP out of the core | kept | progressive generation (no hindsight by construction), facet-driven passes, tiers (readable, searchable, full), cost estimate before every run |
| 5. Each AI role bound to its own provider and model behind one thin interface; OpenAI-compatible plus native adapters; small bundled embedding model; reader works with no AI | kept | roles: chat, extract, embed, judge, tts, align |
| 6. Server-authoritative sync with revisions, compare-and-swap, client ids, tombstones, per-user change feed; offline in native apps; web online-only at first | kept | one generic sync engine for every record type; notes keep both versions on conflict |
| 7. Name "Lore", published as "Lore Reader" | kept | earlier searches looked clear; kept, rename later only if a problem appears (D17) |
| 9. Household on one instance; shared library; private books | kept | admin and member roles; per-book voice and profile controls for admins |
| 10. Clean break, no beta data migration | kept | |

## Amendment (2026-12-13)
Order of work is web first: the Apple apps (decision 2) are built once a web version is running (D17). The architecture is unchanged.

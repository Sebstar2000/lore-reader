# Brief for spec writers

Instructions for the Opus sessions that write area specs and genre profiles. Kept in the pack so later edits follow the same rules.

## Read first, in full

1. `spec/foundation/product.md`, `architecture.md`, `glossary.md`, `data-model.md`, `invariants.md`
2. `spec/genres/README.md` (the facet contract)
3. `spec/decisions/README.md` and any decision your spec touches
4. `spec/research/genres.md` (the genre and interaction design)
5. The research reports named in your task

Do not read the old repository. Work only from the pack and its research reports.

## What a spec is

A spec states **what** and **why**, the invariants and the acceptance criteria, and leaves **how** to the building session. Make a decision only where the pack needs one to hang together, and record it with options, trade-offs and a recommendation. Refer to the foundation rather than repeating it: cite invariants by id (B3, G2) and link to data-model sections. Do not redefine foundation concepts. If you need to extend a foundation record, add fields in your data-model sketch and say so.

## Area spec outline

1. Purpose and scope
2. Dependencies: foundation docs; contracts this area **provides**; contracts it **uses** (with links)
3. User stories
4. Requirements: numbered with an area prefix (for example `LIB-1`), each MUST, SHOULD or MAY
5. Invariants: cite foundation ids that this area enforces; add area-specific ones, numbered
6. Interfaces and contracts: operations, inputs, outputs, errors and semantics, language-agnostic
7. Data model sketch: records and fields this area owns, as refinements of the foundation
8. Decisions made, and open decisions with recommendations
9. Lessons from v1, stated generically
10. Acceptance criteria and eval expectations
11. Out of scope, or later (and which milestone)

Genre profiles follow the outline in `spec/genres/README.md`.

Length: about 1,500 to 2,500 words. Tables and lists are welcome. No code beyond short type or payload sketches.

## Style

- Plain English, short sentences, active voice. Use glossary terms exactly; do not coin a synonym for an existing term.
- If a new term is essential, use it and list it under a final heading "New terms for the glossary". Do not edit the glossary yourself.
- Link to other specs with relative links using these filenames: `../areas/library-and-import.md`, `ingestion.md`, `boundary-and-context.md`, `conversation.md`, `reading-engine.md`, `annotations-and-notebook.md`, `audio.md`, `sync-and-offline.md`, `apple-apps.md`, `web-app.md`, `server-and-admin.md`, `ai-providers.md`, `explorer-views.md`, `quality-and-evals.md`; genre files in `../genres/`; roadmap at `../roadmap.md`.
- Milestone references: use the names R1 (first public release) and "after R1"; the roadmap assigns milestone ids later.

## Hygiene (strict)

- No copyrighted book titles, characters, real people from copyrighted books, quotes, summaries or extraction samples. *1984* (George Orwell) is the only in-copyright book you may name, as an example; never quote it. Public-domain works may be named.
- No personal details: no names of people, emails, hostnames, deployment URLs or keys.
- Recommend only dependencies and models whose licences are compatible with the pack's licences (see decision D05); mark unverified licences as "verify".

## Deliverable

Write exactly one file, the one named in your task. Do not edit any other file. When done, reply with a summary of at most 200 words: the contracts you provide and use, your open decisions, and any inconsistency or gap you found in the foundation or the facet contract.

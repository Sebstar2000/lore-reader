# Audit 06: Annotations, notes and per-book notebook

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
- Three annotation types: bookmark (saved reading position), highlight (selected text range), note (user text, optionally attached to a highlight). Anchor scope is book, section or passage. All are per-user, per-book, stored in one server table (reader_annotations) as runtime user data, kept out of the portable book export/import tables.
- Anchor model (WI-069B, src/lib/annotation-anchors.ts): a hybrid. Each passage anchor stores section identity (id, role, file, story chapter, chapter index/number), paragraph index, start/end offsets, the selected text, about 80 characters of prefix and suffix context, and a cheap FNV-style hash of the normalised selection. Resolution is: (1) exact offset check, accepting only if the slice still matches the selected text after whitespace normalisation; (2) otherwise search the section's paragraphs for the normalised text, filtered by prefix/suffix context, with an index map back to original offsets. Exactly one match resolves (strategy "context"). Zero gives not_found, several gives ambiguous. Both fail safe: unresolved, never a guessed highlight.
- Reader UX (WI-069D): selecting text in the article raises a toolbar to highlight or add a note. Inline rendering covers single-paragraph selections only. Multi-paragraph highlights remain visible in the notebook. Content is injected as raw HTML, so DOM range wrapping was deliberately conservative.
- Notebook (WI-069C): a header-reachable panel listing the book's annotations with empty/loading/error states, delete, and filter by type/section/chapter. Notes can be edited.
- API: list/create/PATCH/DELETE under a per-book annotations route. Identity comes only from the session. Client-supplied identity is rejected. Deletes are soft (tombstones), hidden unless includeDeleted is set.
- Offline (WI-069 follow-ups, WI-083): the downloaded reader writes annotations to IndexedDB first (owner-keyed rows with local revision, clientId, serverId, dirty/tombstone flags). An outbox in annotation-sync.ts replays them against the normal API and mirrors server state back. Sync runs on boot and on the online event.
- Concurrency: creates carry a stable clientId, with a unique index per user/book/clientId, so retries and two tabs yield one row. Server revision counters give compare-and-swap on PATCH/DELETE (baseRevision, 409 with authoritative row or tombstone). Pulls include tombstones. A dirty local row is never overwritten by a pull. Reconciliation is single-flight per book with a rerun flag, and a per-owner/per-book cross-tab lock (Web Locks, with a fallback).
- Not built: export of notes (no user-facing export found; only the bookmark/notebook UI), chat-to-note saving, any knowledge graph, and any nonfiction notebook. The reading-familiar spec (not built, prototype WI-071A proposed) designs "draft a note from selected text" with an explicit user-reviewed "Save as note" and no autonomous writes. The reader knowledge graph idea (seed status, WI-074) and the nonfiction idea notebook spec (a brainstorm, parked) are only product direction; they treat notes and highlights as the signal source and ask what graph value saved notes plus search cannot give.

## What worked well
- Fail-safe anchoring philosophy: the product promise is "the annotation points to what the reader actually selected". Ambiguous or stale anchors resolve to nothing rather than a wrong highlight. Storing text plus context (not just offsets) is what lets anchors survive whitespace changes and package regeneration.
- Small, pure, unit-testable anchor module with focused tests (exact, fallback, ambiguity, stale).
- Treating annotations as user data separate from generated book artifacts means re-ingestion does not destroy notes.
- Offline hardening: owner-keyed storage, idempotent client ids, server revisions, tombstones and "dirty rows win" made sync safe under retries, lost responses and account switches. The same pattern was later applied to reading and audio progress (ADR-046). The offline test suite guards it.
- Soft delete plus revision counters gave clean conflict semantics.

## What was painful or fragile
- Highlight rendering over raw injected HTML is the weakest spot: only single-paragraph inline rendering was achieved; no browser automation harness covers the drag-selection flow, so manual checking was advised.
- Offsets are paragraph-indexed against generated reader HTML that had no stable paragraph ids. Any re-segmentation shifts indices, and recovery then relies on text search, which fails for short or repeated selections (ambiguous) and for edited text (not_found). I found no explicit re-ingestion migration or "orphaned annotation" UX: unresolved anchors appear to be just not drawn.
- Sync hardening arrived late (WI-083) as a retrofit: first version had no client ids, owner binding or revisions. Remaining gaps recorded: no real-device (iOS PWA) verification, lifecycle pulls (visibility/focus/pageshow) were initially missing, the owner header is enforced only on annotation routes.
- Whitespace-normalised matching needs an index map; this is subtle code. The hash is non-cryptographic and mostly redundant with the text.
- Annotation spoiler/boundary and chat integration were left to future work, so the notebook is isolated from chat.
- The notes feature fed the speculative graph work without defining a minimum entity set, so there is no concrete data contract for derived structures.

## Invariants that must hold
- Annotations are strictly owned by the session user; identity is never taken from the client; users never see another user's rows.
- User annotations are never stored in, or deleted by, generated book data or re-ingestion; they are excluded from portable book export.
- Anchor resolution fails safe: exact match verified against the stored text, else a unique context match, else unresolved. Never highlight a guessed location.
- A multi-paragraph or unresolvable annotation still appears in the notebook with its stored selected text.
- Creates are idempotent per owner, book and client id.
- Writes are ordered by server revision plus local compare-and-set, never by client/server clock comparison. Stale writes get an explicit conflict with the authoritative state.
- Deletes are tombstones that propagate to local mirrors. A dirty local edit is never silently discarded by a pull.
- Offline records are keyed by owner; a mid-flight account change must not read, write or push another account's rows.
- Notes and highlights are only created by explicit user action (any AI draft needs user review before saving).
- Notebook must work without AI or network (offline reader supports annotations; chat does not).

## Keep
- The hybrid anchor model (section identity, paragraph, offsets, selected text, prefix/suffix, hash) and its exact-then-context-then-unresolved resolution contract with its test cases.
- Separate user-data store; soft deletes; per-book list with type/section/chapter filters.
- clientId idempotency, revision CAS with 409-returns-authoritative-row, tombstone pulls, owner-keyed local storage, cross-tab lock with fallback, single-flight plus rerun.
- Explicit-confirmation rule for any AI-written note.
- Offline-first write path for annotations (local first, sync later).

## Drop
- The bare FNV anchor hash (low value beyond text compare) unless used for fast indexing.
- Paragraph-index plus character-offset as the primary locator when the new rebuild can produce stable block ids at ingestion.
- Retrofitted legacy-client paths (updates without baseRevision) and the two-stage "build sync later" approach; build ids, owner binding and revisions in from day one.
- Dependence on raw injected HTML plus ad hoc DOM wrapping for highlight painting.

## Rethink
- Anchoring: give every block stable content-derived ids at ingestion (or use a W3C-style text-quote plus text-position selector pair), support multi-block ranges as first-class (start anchor plus end anchor), and build a re-anchoring pass that runs after any text change, recording status (exact, moved, fuzzy, orphaned) and surfacing orphans in the notebook for user repair rather than silently hiding them. Consider fuzzy matching with a confidence score instead of only exact-substring plus context.
- Rendering: use the Custom Highlight API or an overlay layer instead of mutating HTML; add a browser-level test for selection.
- Sync: one protocol shared by annotations, progress and audio positions (the same CAS shape was implemented three times), with lifecycle pulls and cross-tab locking designed in.
- Notebook scope: define export (Markdown/JSON) early, since it is a user-trust feature that was never delivered. Define how chat can save an answer or passage as a note (explicit action, source passage anchored, spoiler boundary recorded at save time).
- Knowledge graph and nonfiction notebook: treat as derived views over annotations, not as a new store. Decide the minimum entities (passage, note, concept, question) and whether notes need tags or links before any graph work; keep deletion and privacy scoped to the user. Resolve the open question of per-book notebook versus cross-book from the start (e.g. a user-level notes table keyed by book).
- Decide the policy for whether annotations are revision-scoped to a book version, so book re-imports can remap or flag them.

## Key sources consulted (file paths only)
- /home/user/lore/AGENTS.md
- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/RUNTIME-PATH.md
- /home/user/lore/docs/decisions/INDEX.md
- /home/user/lore/docs/decisions/ADR-046-progress-sync-revisions-cas.md
- /home/user/lore/docs/architecture/offline-reader.md
- /home/user/lore/docs/work/WI-069.md
- /home/user/lore/docs/work/WI-069A.md
- /home/user/lore/docs/work/WI-069B.md
- /home/user/lore/docs/work/WI-069C.md
- /home/user/lore/docs/work/WI-069D.md
- /home/user/lore/docs/work/WI-074.md
- /home/user/lore/docs/work/WI-083.md
- /home/user/lore/docs/specs/reading-familiar.md
- /home/user/lore/docs/specs/nonfiction-idea-notebook.md
- /home/user/lore/docs/ideas/reader-knowledge-graph.md
- /home/user/lore/src/lib/annotation-anchors.ts
- /home/user/lore/src/lib/types/annotations.ts
- /home/user/lore/src/lib/server/annotations.ts
- /home/user/lore/src/lib/reader/annotations.svelte.ts
- /home/user/lore/src/lib/offline/annotation-sync.ts
- /home/user/lore/src/lib/components/NotebookPanel.svelte
- /home/user/lore/scripts/test-annotation-anchors.ts
- /home/user/lore/scripts/test-annotations.ts
- /home/user/lore/scripts/test-offline-annotations.ts

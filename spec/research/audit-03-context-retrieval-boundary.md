# Audit 03: Context assembly, retrieval and the spoiler boundary

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
Every chat turn is answered from a prompt built server-side by one of two assemblers: a character assembler and a book assembler (narrator, book and analyst personas). Both are called only from one chat route. Both read data through three modules: graph queries, a scene retriever, and a structured ingest data-access module.

- **Seven layers.** L1 is identity and rules. L2 is an overview from chapter summaries. L3 is character state (character chat) or themes (book chat). L4 is recent narrative (character chat) or an ensemble of visible characters (book chat). L5 is retrieved grounding. L6 is history. L7 is the user message.
- **Dynamic budget.** Total tokens are computed per turn from query type (keyword regexes), reader position (later chapters get more) and data availability (sparse characters get smaller windows). Totals are clamped to a range, and L2-L6 are split by per-query-type profiles. Tokens are estimated as words times 1.3.
- **Retrieve-then-allocate.** Scene embeddings are filtered by chapter, then scored as 0.7 cosine, 0.2 recency and 0.1 event importance. A reserved quote floor stops long passages from truncating attributed quotes. An events fallback runs only when retrieval is empty. Event chains are added as hints, and lines already present in an earlier layer are deduplicated. Unused budget is redistributed, but only the history window effectively benefits.
- **The boundary.** The client sends a chapter id. The server resolves it to a 1-based story-chapter number. Non-story sections (preface, part, appendix) are rejected as chat boundaries. Character chat first checks that the character has appeared and returns 403 otherwise.
- **Where the boundary is applied:**
  - Every graph query filters on `chapter_number <= N`, and visible characters filter on `first_chapter`.
  - Summaries carry a scope column. Bounded callers never see whole-book, whole-arc or NULL-chapter summaries.
  - Relationship-arc and belief labels are recomputed from the visible trajectory only (WI-087).
  - Whole-book character descriptions are excluded from the prompt.
  - Prompts carry a temporal-boundary rule, a "disregard outside knowledge" rule and a spoiler-fishing refusal directive.
- **Full-book mode.** Book chat only, via a spoilerFree=false switch. It is the only unbounded path.
- **Failure paths.** If the character assembler throws, the route falls back to a raw prompt of source text up to the chapter. Book chat has no fallback.
- **Tooling.** A context-trace script runs the real assemblers offline. It prints a per-layer breakdown, can dump the full prompt, and can compare against a snapshot. A debug header exposes layer tokens and grounding sources.

## What worked well
- **Chapter-bounded SQL by default.** One `maxChapter` parameter on every graph query is simple and auditable.
- **The scope column.** The summary scope migration, with a defensive NULL backfill, makes unbounded summaries structurally unreachable from bounded callers.
- **Serving-time label recompute.** Recomputing arc type, delta and belief status from the visible trajectory fixed four leak paths with no re-ingest. It reuses the same classifier as ingest.
- **Trace-driven debugging.** Seeing the exact assembled prompt turned "the model improvised" into "the data contained it". That proved the leaks were in the data, not the model, and context-trace is the right instrument.
- **Deterministic spoiler regression test.** It runs real migrations on a throwaway DB with synthetic books, needs no LLM, and runs in the focused test gate.
- **LLM-judge spoiler probes.** The suite includes a registry of accepted residual term bleed, which keeps the ledger honest. The judge is given in-bounds facts so it stops grading from memory of the canonical text.
- **Data-aware budgets.** Sizing by question, position and available data fixed the earlier under-filled fixed window.
- **Quote floors and per-source grounding logging.** These make retrieval behaviour explainable per turn.

## What was painful or fragile
- **Chapter indexing drift was the worst bug.** A junk table-of-contents blob counted as chapter 1, so source files, scenes, summaries, `first_chapter` and reader positions disagreed by one. A false leak was "found" (the investigator and the LLM judge both misread the edition), and the real defect was inconsistent indexing. Boundaries are only as good as a single canonical chapter index.
- **Extraction leaks from model memory.** Per-chapter extraction with bounded input still wrote future events into stored summaries for famous texts. The prompt rule was too weak. The mitigation is a lint that flags summaries naming characters before their first appearance. That lint relied on `first_chapter`, which was itself unreliable, and was meant to move to source-text grounding. It is character-only; events and objects are unchecked.
- **Whole-book fields stored as single rows.** Character description, arc labels, belief status and belief text are one row per book. Description was dropped outright (losing useful role framing). Belief text is still whole-book wording, an open residual.
- **Parametric term bleed is open and parked.** The model volunteers later-chapter vocabulary from training even when it is absent from the context. It is accepted via a registry, and there is no post-generation output filter.
- **Trust in client-supplied position.** The chat route resolves the chapter id the client sends, not the server-stored reading progress. A client can claim any chapter. This is not an authenticated spoiler boundary.
- **Chat history is client-supplied (L6).** Conversations and messages store a chapter number, but I saw no filtering of loaded history by the current position. After the reader goes back, old turns generated at a later chapter could be replayed into L6 and the history drawer. I did not verify this path end to end.
- **Explorer endpoints are unbounded unless the client passes a parameter.** The graph route needs `?chapter=`, characters need `atChapter`, and the scenes route filters only on optional `chapter_min` and `chapter_max`. Locations and arcs endpoints returned all chapters in my read, including whole-book location descriptions. Explorer views were marked non-priority, so these look open.
- **Duplicated assemblers.** Budget, surplus redistribution, token estimation and L6 helpers are copied across two files. The planned shared engine was never built, so boundary fixes must be applied twice.
- **Smaller gaps.** The spoiler-fishing detector is a small regex list. Book L5 passages lack chapter labels. Full-book retrieval zeroes the recency term. The raw fallback needed its own boundary fix. There is no post-hoc output check.
- **Eval limits.** Judge scores need human review for nuance, and the judge itself can be wrong about famous books.

## Invariants that must hold
1. Position is a single integer story-chapter index. It is derived server-side from canonical data and shared by source text, scenes, summaries, characters, quotes, progress and UI.
2. Non-story sections can never be a boundary.
3. Every data source, including every explorer or API view, takes the boundary as a required parameter. There is no unbounded default for a reader-facing call.
4. Stored whole-book labels and fields (summary scope, arc type and delta, belief status, character description) are never served raw in bounded mode. They are recomputed from visible data or omitted.
5. Bounded callers can never reach full-book or NULL-chapter summaries, and a defensive NULL path must fail closed.
6. Character availability is checked before assembly, and the fallback path obeys the same bounds as the main path.
7. Any deterministic ingest-time spoiler check uses source text as ground truth, not extraction-derived indices.
8. The boundary is enforced in code and data first, and prompts are defence in depth only.
9. A regression test using real migrations and synthetic books stays in the fast gate. Any change to assemblers, retrieval or prompts is checked with a trace.
10. Full-book mode is an explicit, user-visible opt-in on one persona only.

## Keep
- The chapter-bounded query primitives, the summary scope column and the fail-closed defaults.
- Server-side chapter resolution and story-chapters-only chronology (with preflight removing TOC and appended front or back matter, but not truncating legitimately part-structured books).
- Serving-time recompute of derived labels from the visible trajectory, with shared classifiers.
- A trace tool with per-layer tokens, a full prompt dump and snapshot compare.
- The synthetic-DB spoiler test and the judge with probes, an in-bounds fact anchor and an honest bleed registry.
- Scene embeddings with chapter-filtered retrieval, a quote floor and grounding-source logging.
- Dynamic budgeting by query, position and data availability.
- The ingest alignment self-check idea (max scene chapter equals chapter count equals max summary chapter).

## Drop
- The raw-fallback prompt path for character chat. It duplicates boundary logic and was itself a leak path.
- Duplicated assembler helpers.
- Reliance on `first_chapter` from extraction order as a boundary.
- Stored whole-book description, arc and belief fields in anything the serving path can read.
- Unparameterised explorer endpoints, and trust in a client-claimed chapter.
- Prompt-only fixes as a primary control.
- Hard-coded per-book voice profiles tied to one test book.

## Rethink
- **Boundary authority.** Derive the boundary server-side from stored reading progress, with an explicit "as of chapter N" override capped at the furthest chapter reached. Decide how going back is handled: cap by position, or by the furthest position.
- **Single boundary-aware data layer.** One module owns every read. Chat, explorer, search and any future agent go through it, and a lint or test fails any query lacking a bound. This would remove the chat versus explorer gap.
- **Position-stamped derived data.** Generate descriptions, labels and belief text as-of-chapter-N at ingest, instead of whole-book rows and runtime patching.
- **Chat history policy.** Store and filter messages by the position they were generated at, with a rule for replay after going back. Do not accept history from the client.
- **Output-side defence.** Consider a cheap post-generation check against a per-book "future terms" set (terms first appearing after N, from source text) to address parametric bleed, since prompts alone have not closed it.
- **Source-grounded ingest lint.** Check that every entity and term in a chapter-N summary appears in text up to N, for characters, events and objects.
- **One assembly engine.** A shared core with per-surface layer selection and one budget implementation.
- **Agentic gathering.** If agents issue their own queries, they must use only the bounded primitives, and that needs a test.
- **Eval design.** Feed the judge in-bounds facts and add automatic term-leak assertions against the future-terms set, so spoiler gating is not purely LLM-judged.

## Key sources consulted (file paths only)
- /home/user/lore/docs/architecture/context-assembly.md
- /home/user/lore/docs/log/2026-06-18-spoiler-leak-fixes.md
- /home/user/lore/docs/log/2026-10-27-wi-087-spoiler-label-bounds.md
- /home/user/lore/docs/specs/context-quality-regression.md
- /home/user/lore/docs/work/WI-080.md
- /home/user/lore/docs/work/WI-079.md
- /home/user/lore/docs/work/WI-087.md
- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/decisions/INDEX.md
- /home/user/lore/src/lib/server/context/assembler.ts
- /home/user/lore/src/lib/server/context/book-assembler.ts
- /home/user/lore/src/lib/server/context/spoiler-detector.ts
- /home/user/lore/src/lib/server/context/raw-fallback.ts
- /home/user/lore/src/lib/server/reading-progress.ts
- /home/user/lore/src/lib/server/conversations.ts
- /home/user/lore/src/lib/server/eval/judge.ts
- /home/user/lore/src/lib/components/ChatPanel.svelte
- /home/user/lore/src/routes/api/books/[bookId]/chat/+server.ts
- /home/user/lore/src/routes/api/books/[bookId]/graph/+server.ts
- /home/user/lore/src/routes/api/books/[bookId]/scenes/+server.ts
- /home/user/lore/src/routes/api/books/[bookId]/characters/+server.ts
- /home/user/lore/src/routes/api/books/[bookId]/locations/+server.ts
- /home/user/lore/src/routes/api/books/[bookId]/arcs/+server.ts
- /home/user/lore/scripts/test-spoiler-safety.ts
- /home/user/lore/scripts/context-trace.ts
- /home/user/lore/scripts/lint-summary-spoilers.ts
- /home/user/lore/scripts/test-context-budget.ts

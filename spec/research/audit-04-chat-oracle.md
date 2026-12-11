# Audit 04: Character chat and the book oracle

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
Lore lets a reader pause at a chapter and talk to a character or to "the book". One canonical streaming route (POST per book) serves both. It resolves the reader's chapter id server-side to a 1-based story-chapter number and rejects non-story sections (preface, part, appendix). It applies a per-user in-memory rate limit (per-minute and per-hour windows, env-tunable). Character chat is gated by an availability check: a hand-authored character file's chapter appearances when present, otherwise the knowledge graph's first-chapter field. A character not yet on the page gets a 403.

Book chat uses a reserved entity id and three personas (narrator, "the book", analyst). It is chapter-bounded by default, with an opt-in full-book mode, and has no raw fallback.

Prompts are built server-side by two assemblers in seven layers. L1 is identity: personality, temporal-boundary rules, a hand-authored voice directive, and a spoiler-fishing refusal directive. L2 is overview summaries. L3 is character state (a consolidated view of the pre-computed belief/desire/intention snapshots, plus relationships and relationship/belief arcs); for book chat it is themes. L4 is recent narrative; for book chat it is an ensemble of visible characters. L5 is retrieved grounding (embedding-ranked scene passages, attributed quotes with a reserved floor, an events fallback). L6 is history and L7 the user message. The token budget is dynamic per turn. It scales with query type (keyword-classified), reader position and how much data exists for that character, then is split by per-type profiles. Unused allocation is redistributed.

All LLM calls go through one provider seam (default Gemini, optional local OpenAI-compatible server for generation only). Telemetry, a fail-closed call cap and record/replay cassettes attach at the seam. Models are named in one config file and overridable by env. Conversations are persisted per user and per book/character, with messages carrying the chapter number and context snippets. The UI offers a conversation list, new/delete, and SSE streaming. Provider guardrail blocks are surfaced as user-visible messages instead of silent empty replies.

## What worked well
- Server-side enforcement of the spoiler boundary at every data access: every graph and retrieval query takes a max chapter, and summary scope is guarded in SQL. A focused test runs on a throwaway DB.
- Retrieve-then-allocate with grounding floors, so long passages cannot crowd out attributed quotes. Budgets are sized to data richness, which fixed under-filled fixed windows.
- A debug header exposing layer token counts and grounding sources, plus an offline context-trace script. This made leak investigations fast (trace-driven fixes).
- LLM-as-judge eval over the real route. The first post-redesign baseline reached 85% pass, and a July re-baseline reached 97% raw with every direct "how does it end" probe refused. Voice, grounding and relevance scored at the ceiling in the judged set.
- Hand-authored voice profiles (speaking style, vocabulary, mannerisms) made characters sound distinct. The persona prompts explicitly tell the narrator not to sound like a chatbot, and character prompts say never to break character or acknowledge being an AI.
- The single provider seam: auth hardening, call caps, cassettes (re-runs of verified suites are free) and telemetry in one place. The fail-closed cap is a good pattern.
- A dedicated low-quota key for unattended runs: the key is made cheap to lose rather than hidden.
- Characters refuse future plot "through ignorance" (in-character), which was a designed test case.

## What was painful or fragile
- Parametric term bleed: for famous books the model volunteers later-chapter vocabulary or foreshadowing from training knowledge, with nothing in the assembled context. It was accepted as a known residual (a registry of accepted bleed keeps the eval green). There is no post-generation output filter.
- Eval design: forbidden-term substring checks gave false positives when a "forbidden" concept actually appears early. The judge is the same model family as the system under test. Corpus was tiny (two ingested books), so numbers are directional.
- A possible scene-span retrieval leak (a chunk straddling a chapter boundary) was never cleanly disambiguated from parametric bleed.
- Voice profiles exist only for the one public-domain test book; every other character relies on generic personality text. Voice does not scale without generation from extraction data.
- Two assemblers duplicate budget, redistribution, token estimation and history helpers; the planned shared engine was never built. Token estimation is a crude words-times-1.3 heuristic.
- Query classification is keyword regex, which is brittle.
- Redistribution happens after L2-L5 are built, so surplus only ever grows history. Book passages lack chapter labels; full-book retrieval has a dead recency term.
- Belief text is stored once per book, so wording can encode foreknowledge even when the status label is recomputed.
- Character-assembler failure falls back to a raw prompt of full source text up to the current chapter (quality and cost cliff, different behavior from the normal path); book chat just 500s.
- The client sends the whole visible history and the server trusts it. Messages store a chapter number, but I found no server-side filtering of earlier turns when the reader navigates back, so history written at a later position can still reach the prompt (and the transcript UI), a latent spoiler and consistency hole.
- Rate limiting is per-process in memory and resets on restart. Streaming cannot be judged under record/replay (stream is materialised). One judged reply truncated mid-sentence (finish-reason handling).
- The original model choice (a preview model) expired and had to be swapped; the oracle ADR was never formally decided and drifted into the shipped design.

## Invariants that must hold
- The reader's chapter is a hard server-side boundary for every context source (summaries, scenes, quotes, state, arcs, beliefs, themes, character lists, raw fallbacks). The client never supplies the boundary as a trusted value beyond a resolvable story-chapter id.
- Only characters already present at the reader's position can be chatted with (403 otherwise). Whole-book character descriptions never enter bounded prompts.
- Full-book oracle mode is the only unbounded path and must be an explicit reader opt-in.
- Conversations, messages and progress are isolated per user; ids from the client are never trusted alone.
- Every LLM call goes through the provider seam; call caps fail closed; cassettes never count against the cap.
- Guardrail/safety blocks and quota errors surface as user-visible messages (429 for quota), never as empty replies.
- Characters stay in voice, never break character or disclose being an AI, and refuse future knowledge in-world; spoiler-fishing gets a directive, not a lecture.
- Credentials: backend uses API/cloud credentials only, never user sign-in tokens or consumer subscription quota; unattended runs use a separate low-quota revocable key.
- Chat is chapter-scoped to story chapters only.

## Keep
- One route, one seam, server-side assembly; the layered prompt model with explicit per-layer budgets and a debug trace.
- Chapter-bounded graph queries as the single access path, plus the summary-scope guard and focused spoiler tests.
- Pre-computed per-chapter belief/desire/intention snapshots as the character-state source (O(1) lookup).
- Quote floors, retrieve-then-allocate, source recording (grounding sources) per turn.
- Fail-closed call cap, record/replay cassettes, per-call telemetry, rate limit, guardrail surfacing.
- Judge eval with a spoiler-probe set and a context-trace tool; knowledge-state probes judged semantically.
- Three book personas with a chapter-locked default and a full-book toggle; conversation list with per-user isolation.

## Drop
- The raw full-text fallback path for character chat (inconsistent, costly, hard to reason about for spoilers).
- Keyword-regex query classification as the only router, and the words-times-1.3 token estimator.
- Duplicate assemblers; merge into one engine with per-surface layer selection.
- The accepted-bleed registry as a way to keep evals green; fix the measurement instead.
- Hand-written per-character voice registries keyed by book and name in code.
- The never-finalised oracle options (eight-type routed retriever); the shipped simpler design is enough.

## Rethink
- Parametric bleed: add a post-generation check (a cheap reveal/term screen against the visible-chapter lexicon), pick a model or prompt that reduces bleed, or evaluate with synthetic/unknown books that models cannot recall.
- History after the reader goes back: define the policy explicitly (truncate or tag turns by chapter, drop or summarise later-chapter turns, or fork conversations per position) and enforce it server-side, not by client payload.
- Voice: derive a voice profile per character from extracted dialogue at ingest rather than hand-authoring, and judge voice with a rubric separate from grounding.
- Availability: one authoritative source for "who is on the page" (not file-then-graph fallback), possibly with partial or mention-only presence.
- Agentic context gathering (the model issues bounded retrieval tools itself) versus one pre-assembled window; an oracle may suit tools better than characters.
- Group conversations (roundtables, councils, debates): still a seed idea. If built, each participant needs its own knowledge boundary and source scope, a director-style turn manager, and labelled canon versus critic voices. Research recommends the director-actor pattern.
- Model choice and cost: a cheap fast tier for chat with prompt caching of the static layers, measured cost per turn in telemetry, and a per-user budget instead of only request-rate limits; keep local models as an optional generation provider only.
- Rate limiting that survives restarts; truncation and finish-reason handling surfaced to the user; streaming latency measured in real mode.
- Judge independence: use a different model family and a larger, multi-book corpus.

## Key sources consulted (file paths only)
- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/architecture/context-assembly.md
- /home/user/lore/docs/decisions/ADR-005-gemini-flash-initial-llm.md
- /home/user/lore/docs/decisions/ADR-011-bdi-character-state-snapshots.md
- /home/user/lore/docs/decisions/ADR-017-book-oracle-approach.md
- /home/user/lore/docs/decisions/ADR-023-gemini-backend-credentials.md
- /home/user/lore/docs/decisions/ADR-030-loop-llm-api-key.md
- /home/user/lore/docs/decisions/ADR-042-llm-provider-seam.md
- /home/user/lore/docs/log/2026-06-18-context-quality-baseline.md
- /home/user/lore/docs/work/WI-080.md
- /home/user/lore/docs/ideas/group-conversations.md
- /home/user/lore/docs/research/pillar-2-interactive-storytelling.md
- /home/user/lore/docs/specs/context-quality-regression.md
- /home/user/lore/docs/EVAL.md
- /home/user/lore/src/routes/api/books/[bookId]/chat/+server.ts
- /home/user/lore/src/lib/server/context/assembler.ts
- /home/user/lore/src/lib/server/context/book-assembler.ts
- /home/user/lore/src/lib/server/context/book-personas.ts
- /home/user/lore/src/lib/server/context/voice-profiles.ts
- /home/user/lore/src/lib/server/conversations.ts
- /home/user/lore/src/lib/server/rate-limit.ts
- /home/user/lore/src/lib/server/llm-config.ts
- /home/user/lore/src/lib/server/llm/budget.ts
- /home/user/lore/src/lib/server/llm/telemetry.ts
- /home/user/lore/src/lib/server/llm/google-gemini-provider.ts
- /home/user/lore/src/lib/components/ChatPanel.svelte

# Boundary and context

Area spec. It owns spoiler safety: how the server computes what a reader has unlocked, the only read path to book knowledge for reader-facing purposes, output screening, and the one engine that builds model contexts. Prompts are defence in depth only; every control in this spec works with the boundary instructions removed from the prompt.

## 1. Purpose and scope

In scope:

- The **Boundary service**: `resolve(user, scope, mode) → Boundary`, for single books and collections, under the three boundary policies and four boundary modes.
- The **Boundary** value: per-book points or unit sets, plus flags.
- The **bounded data layer**: entities, aliases, facts, snapshots, passages, canonical text, voice listing and availability, and the future-terms set, all filtered by a Boundary. It is the only reader-facing read path (B3).
- **Horizons**: facet-supplied filters that only narrow (B10).
- **Output screening** against the future-terms set (B11).
- **Context assembly**: one engine that builds a model context for a voice, stance, scope and question within a token budget.
- **Retrieval across collections**, and the **context trace** tool.

Out of scope: computing position and frontier (sync-and-offline), storing turns and enforcing the transcript side of B5 (conversation), extracting and stamping knowledge (ingestion), and provider calls (ai-providers).

## 2. Dependencies

Foundation: [product](../foundation/product.md), [architecture](../foundation/architecture.md) (section 4), [data model](../foundation/data-model.md) (sections 2, 5, 7, 8), [invariants](../foundation/invariants.md) (B1 to B12, G1, G4, P2), decisions [D02](../decisions/D02-open-boundary-for-nonfiction.md), [D03](../decisions/D03-going-back.md), [D14](../decisions/D14-progressive-generation.md), [D15](../decisions/D15-voices-as-identity-and-stance.md).

**Provides**

| Contract | Consumers |
|---|---|
| Boundary service | conversation, explorer-views, annotations-and-notebook, audio, web-app, apple-apps (through the API) |
| Bounded data layer | conversation, explorer-views, annotations-and-notebook, audio, reading-engine (search in book) |
| Context assembly | conversation |
| Output screening | conversation |
| Context trace | developers, admins, quality-and-evals |

**Uses**

| Contract | Owner | What this area needs |
|---|---|---|
| Canonical text API | [library-and-import](library-and-import.md) | blocks by content version, locator to point, unit ranges, section roles, anchor remapping |
| ReadingState (position, frontier) | [sync-and-offline](sync-and-offline.md) | the stored state; frontier per B6 |
| Collections and cross-book identity | [library-and-import](library-and-import.md) | members, kind, order; identities |
| Facet contract, part 4 (boundary) and part 5 (voices) | [genres/README](../genres/README.md) | horizon rules, unit semantics, future-term contributions, availability rules, persona data priorities, prompt fragments |
| Materialised knowledge, passages and the term index | [ingestion](ingestion.md) | stamped items; first occurrences of terms |
| Provider layer | [ai-providers](ai-providers.md) | `embed`, `stream`, token counting for the bound model, prompt-cache hints |
| Conversation store | [conversation](conversation.md) | turns with boundary stamps; conversation mode and options |
| Eval harness | [quality-and-evals](quality-and-evals.md) | scenario format, fixtures, baselines |

## 3. User stories

1. A fiction reader at chapter 7 asks a character a question. Nothing from chapter 8 onwards reaches the model, and if the model recalls a later name from memory, the reader never sees it.
2. A reader goes back to chapter 3 to reread. The voice now speaks as of chapter 3, and turns written at chapter 7 drop out of its context.
3. A philosophy reader asks the author about an idea. The answer may draw on later chapters, and says so ("later in the book, the author argues...").
4. The same reader switches on "only up to here" to meet the argument as it unfolds.
5. A series reader in book 2 talks to a character. Books 1 and 2 count; book 3, unstarted, contributes nothing.
6. A reader of a Stoic collection asks across the author's works. A work they have not opened is used and signposted, unless they choose "only books I've read".
7. A poetry reader asks about a poem they have reached. The whole poem is available; poems ahead are not.
8. A developer investigating "why did the character say X?" dumps exactly what the model was given, layer by layer, with sources, and diffs it against last week's snapshot.
9. A contributor adds a facet with a horizon rule and gets boundary safety without touching this area's code.

## 4. Requirements

### 4.1 Boundary service

- **BND-1** MUST compute every Boundary on the server from stored ReadingState, the book's policy, the conversation's mode and options (B1). A request MAY carry the client's current visible range (from the reading engine, §6.3 of [reading-engine](reading-engine.md)) or listening position (converted to a locator through timings, AUD-30, and treated as a visible range of one block). Without one, the server uses the visible range of the latest stored position report. The server computes the reader point from the stored frontier and that range (BND-2). A client-sent range can raise the reader point to no more than the stored frontier plus the tolerance (SO2), and a request never advances the frontier.
- **BND-2** MUST apply this table per book (B2, D02, D03). With frontier F, tolerance T and visible range [s, e], the **reader point** is min(e, F + T) when s ≤ F + T, and F otherwise (glossary). This puts the page the reader is looking at inside the boundary when they are reading at or behind their frontier, so "ask about this passage" and "who is this?" work on the current page (review A2).

| Mode | progressive | per-unit | open |
|---|---|---|---|
| `follow` | point = reader point | point = reader point; units = reached units | whole, signpost forward |
| `furthest` | point = max(frontier, reader point) | point = max(frontier, reader point); units = reached units | whole, signpost forward |
| `whole` | whole | whole | whole |
| `up-to-here` | point = reader point | treated as progressive | treated as progressive |

- **BND-3** A unit is **reached** when it is in the reading state's `reachedUnits` set (SYNC-28: a reading span inside it, or mark-as-read) or the current position is inside it. Text outside units follows the progressive rule.
- **BND-4** Hindsight data (B4) MUST be served only when a book's Boundary is `whole` (mode `whole`, or open policy not lowered). A finished progressive book under `follow` is not whole; the reader chooses "whole book" explicitly.
- **BND-5** For open books the Boundary MUST still carry the reader point, so items past it are marked forward and can be signposted (D02).
- **BND-6** Collections (B7): the Boundary is the per-member set of book boundaries. In a series, a member later in order than the furthest member started contributes nothing unless mode is `whole`. "Started" means the frontier is past the first counting block (B6: opening is not reading). In every kind, an open-policy member the reader has not started is marked `unstarted` and signposted; the conversation option "only books I've read" excludes it.
- **BND-7** Books the user cannot access (P2) MUST be dropped from the scope silently, without revealing their existence.
- **BND-8** MUST fail closed (B12). A book with no ReadingState record is "not started" (a defined state, not a failure). Failure means: the book has no current content version, the stored locator cannot be resolved, the remap to the current content version failed, or the policy is missing. For a single-book scope the request is refused with `boundary-unavailable` and a reason. For a collection the failed member is excluded and named in a notice; if no member remains, the request is refused with `scope-empty`.
- **BND-9** Each Boundary MUST carry a display label per book ("Grounded to chapter 7", "Whole book", "Poems you've reached") for the conversation header (B8), and a stable key for caching.
- **BND-10** A Boundary MUST only be constructible by the Boundary service. There is no public constructor and no "unbounded" constant reachable from reader-facing code.

### 4.2 Bounded data layer

- **BND-11** Every reader-facing read of entities, aliases, facts, snapshots, passages, canonical text, voices and future terms MUST go through this layer, and every operation MUST take a Boundary as a required argument (B3).
- **BND-12** In-bounds rules, per book:

| Item | In bounds when |
|---|---|
| Entity | `firstSeen` (the end of its first mention) is in bounds (for per-unit: any first occurrence in a reached unit) |
| Alias | `learnedAt` is in bounds (per-unit as entity) |
| Fact | `learnedAt` is in bounds, and `scope` is `bounded` or the Boundary is whole |
| Snapshot | the latest one whose `asOf` is at or before the point; under per-unit, a book-scoped snapshot also needs every unit that starts before its `asOf` to be reached, and unit-scoped snapshots are served for reached units |
| Passage | `endSeq` is at or before the point, or the passage lies wholly in a reached unit |
| Canonical text | blocks up to the point (the boundary block clipped at its offset) plus reached units |

- **BND-13** Served citations MUST be filtered to in-bounds ranges. An item left with no in-bounds citation MUST be dropped. An item whose facet marks its citations as all required (links and relations between two passages, such as an echo between poems) MUST be dropped if any required citation is out of bounds, never trimmed.
- **BND-14** Every returned item MUST carry book id, content version, stamp, in-bounds citations and flags: `forward` (open book, stamp past the reader point), `unstarted`, `outside` (G3 provenance), `hindsight`. The item itself is a **view** built field by field (entity: id, kind, name; alias: entity, text; fact: id, facet, type, entities, scope, provenance and its served words; snapshot: id, kind, subject, scope, unit, text), never the stored record: no second citation list, presence or per-unit maps, later stamps, payload objects or policy data ([D26](../decisions/D26-review-fixes-and-sequencing.md)). A fact's served words are its facet's `text`, or else its payload's string values (not ids), the same strings the hindsight lint checks. A range is in bounds only when both ends are real places in the version, in order, under every policy (G1).
- **BND-15** Knowledge MUST be served in the content version the Boundary is expressed in only if every stamp and citation it carries resolves in that version (stamps are locators, data model §2; ING-44). Knowledge with an unresolved stamp is not served; its facet shows as stale for the affected sections until re-extraction completes.
- **BND-16** The layer MUST never return Generated records, notebook drafts or other user content as book data (G4).
- **BND-17a** The boundary module MUST expose `screenQuote(boundary, text)` returning `in-bounds` (with the in-bounds range), `beyond` or `not-found`. It is the only whole-text match available to reader-facing code and returns no location for `beyond` (review A17).
- **BND-17** Server-side text search (`searchText`) MUST NOT return hits beyond the Boundary, nor their count, unless the Boundary is whole. In-book search in the reader runs locally over text the reader can page to anyway (D-ENG-5); there, hits past the boundary are hidden by default behind one line, "Matches later in the book are hidden", with no count and no snippet, and the line is shown on every bounded search whether or not later matches exist, so it reveals nothing; the reader may reveal them by an explicit choice ("Show matches later in the book"), which is a reading action and changes nothing else.
- **BND-18** Voice listing MUST return the voices available for a scope and Boundary using each facet's availability rule (B9; for example a character is available once `firstPresent` is in bounds, or exists for open policy), with the policy flags the conversation area needs for S2 to S6. Availability MUST be re-checked for every turn. A narrative character needs positive presence evidence: a mention alone, or presence only in a unit not reached, never makes it available; kinds without a presence notion (people in nonfiction) count a mention. A voice is offered only for an entity the layer serves.
- **BND-19** Book-knowledge export through the API is reader-facing and MUST use this layer. A whole-book export requires mode `whole`.
- **BND-20** Ingestion, admin storage tools and backups MAY use a separate unbounded access module. A static check MUST fail the build if any reader-facing module (routes, conversation, explorer, notebook, audio "ask", export) imports it or reads knowledge tables directly.
- **BND-21** If a model is later given retrieval tools, each tool MUST be a bounded-layer operation already bound to the turn's Boundary. The model can never pass or widen a boundary.

### 4.3 Horizons

- **BND-22** A horizon (B10: presence, `knownBy`, story-time limit, aside hearers) is a predicate supplied by a facet through the **horizon hook**: input an already-bounded item set, the voice's entity and the Boundary; output a subset (a fact filter, optionally with a narrower point). Facets declare horizon kinds (data model §8); the hook is the only way a horizon reaches context assembly. A horizon It MUST be applied after the boundary filter, MUST receive only already-bounded items and MUST have no data access of its own. Its result is therefore a subset by construction.
- **BND-23** Each facet's horizon rule MUST state how it treats items with no horizon data (for example facts without `knownBy`). The default is to keep them.

### 4.4 Output screening

- **BND-24** Under a progressive or per-unit Boundary (including open lowered by `up-to-here`), every generated answer MUST be screened against the future-terms set before the reader sees it (B11). Screening does not apply to whole Boundaries.
- **BND-25** A term is **future** for a Boundary when it has no occurrence in the counting text within that Boundary. Occurrences come from the canonical text itself (the term index), never from extraction stamps. A term that legitimately appears earlier is therefore never future. For a collection, a term is future when it is future in some member and occurs in bounds in none.
- **BND-26** The term index MUST hold the terms facets contribute (names, aliases, rare concept terms), match case- and form-insensitively with word boundaries and possessives, exclude common words unless capitalised mid-sentence, and support a per-book admin exemption list. Occurrences in apparatus do not count, except reference apparatus a structure facet declares (for example a cast list).
- **BND-27** Screening MUST run incrementally on the stream, holding back a tail at least as long as the longest term (conversation §6.4), so no future term is ever displayed. On a hit the stream stops, the client discards the partial answer, and the answer is regenerated once with a generic instruction that does not name the term. A second hit withholds the answer with the one withhold message, used by every surface: "I can't answer that without going past where you are." Every hit is logged as a safety event on the turn (term id or a term hash, book, boundary key, action), never the term text (SRV-I7).
- **BND-28** Terms the reader typed are still screened. The regeneration asks the voice to answer without confirming or using them.
- **BND-29a Reveal pairs** (owner of this mechanism; review A4, FIC-6). A facet MAY record **reveal pairs**: two entity references, or an entity and a role or attribute, whose connection the text establishes at a stamped point R (for example a same-as link, ING-31, or a hidden identity, relationship or culprit). When a book's Boundary is before R, an answer that asserts the connection is a B11 hit, handled like a future-term hit (BND-27: regenerate once, then withhold). Detection at run time is a **deterministic pattern check only; no live model call in Release 1** (owner decision 2026-12-13): a hit is both members of a pair mentioned (by any in-bounds name or alias) within one sentence together with a linking phrase the facet supplies for that pair (for example "is", "was really", "the same", role words), or a member mentioned with the pair's role word. A co-mention without a linking phrase is not a hit; it is recorded (pair id and turn id only) for eval sampling. Judged classification of answers runs **in evals**, periodically or manually (QA-20b), to measure misses and false positives and to tune the facet's linking phrases. Reveal pairs are stored with locator stamps, read only inside the boundary module and never sent to clients or written to logs in clear (a hit is logged with the pair id). False-positive and miss rates are measured by the reveal-pair suite in [quality-and-evals](quality-and-evals.md). This is Release 1 work, not later.
- **BND-29b Honest limits.** B11 and BND-29a catch future terms and recorded reveals. They do not catch every paraphrased reveal a model may produce from memory of a well-known book. That residual risk is measured (QO3) and disclosed to readers (FIC-9, D19); no reader-facing text may promise more.
- **BND-29** Context lint: the assembler MUST check the assembled context against the same set. A hit is a data defect (for example a snapshot with hindsight): the item is dropped and the event logged with the item id for ingestion to fix. What a search is built from (a selection, earlier turns) MUST be checked before the search is made, because the query goes to an embedding model that may be another company's; the reader's own question is not checked.

### 4.5 Context assembly

- **BND-30** There MUST be one assembly engine. Chat, ask-about-passage, recaps, "who is this?" cards, compare columns and each ensemble participant are **context recipes** (layer selection, floors, budget profile) over it, not separate assemblers. There is no raw-text fallback path; on failure the request fails visibly.
- **BND-31** Inputs: voice (identity, stance, source scope, horizon), persona instructions composed by [conversation](conversation.md) (CONV-3) for layer 1, Boundary, question, optional selected range, conversation id, recipe. Outputs: the ordered model input, a citation map (handle to book id and range, for G1 and G2 checks), and a trace.
- **BND-32** Layers, ordered from most to least stable so provider prompt caching hits:

| # | Layer | Content | Changes when |
|---|---|---|---|
| 1 | Rules and identity | grounding and citation rules, simulation disclosure (S1), facet policy text (S2 to S5), stance, boundary statement and signposting rule (defence in depth) | voice or stance changes |
| 2 | Persona and snapshots | dossier, argument state, recap, dialogue samples, author's positions, as of the Boundary | the Boundary passes a new snapshot |
| 3 | History | prior turns, filtered per B5 | each turn |
| 4 | Retrieved grounding | passages and facts, labelled forward or unstarted where flagged | each turn |
| 5 | Question | the question and any selected range | each turn |

When everything the voice may use of the text is sent (BND-37), it no longer depends on the question and only grows as the reader reads on, so it comes straight after layer 1.

- **BND-33** History MUST be loaded from the server, never the client. A turn is included only when its boundary stamp is contained in the current Boundary for every book (same reading pass, point at or before, units a subset, whole only if now whole; SYNC-25a). A stamp made before the book was first read has no pass and its point is the start. Older turns MAY be summarised; a summary carries the widest stamp of its inputs and is filtered by the same rule.
- **BND-34** A selected range outside the Boundary MUST be refused with `selection-outside-boundary`, which clients turn into the "Mark as read up to here?" prompt.
- **BND-35** Retrieve-then-allocate: gather candidates from every layer first (hybrid vector and lexical passage search, facts by nearness to the question, the latest snapshots and the earlier ones that bear on it), deduplicate overlapping items, then allocate. Grounding floors reserve space for the selected range, the persona snapshot, verbatim dialogue samples for character voices, the page on screen, retrieved passages, the last two turns, and each book in a collection. Surplus MUST be redistributed across all layers by score, not only to history. A follow-up ("why did he do that?") MUST also be searched for with the exchange before it, and what that answer cited, once BND-33 has let that exchange in; the question alone stays one of the searches.
- **BND-36** Token counts MUST come from the provider layer for the bound model. Where a provider cannot count, a calibrated tokenizer or an estimator with a safety margin that never undercounts is used, and the trace says so. Counts are cached by content hash.
- **BND-37** The budget MUST be sized per turn from the model's window minus reserved output (part of it, for a small one), the recipe's size and the user's budget (RL3). When all the voice may use of the text fits the recipe's limit for that, all of it is sent and nothing is left to a search. The question kind decides what comes first (the page on screen for a question about the moment, the trail of recaps for a broad one), never how much is sent, because a real question can be taken for small talk. It MUST NOT rely on keyword patterns alone.
- **BND-38** Facets supply persona data priorities and prompt fragments through the facet contract. The engine never branches on profile or genre names.
- **BND-39** A book below the `searchable` tier SHOULD still get a bounded context from lexical search over in-bounds canonical text and the text near the reader point, with the degradation shown.

### 4.6 Retrieval across collections

- **BND-40** Retrieval MUST query each member with its own book boundary, normalise scores across members, merge with per-book floors, and keep per-book citations. Cross-book identities MAY join entities, but each member's items keep their own stamps.
- **BND-41** Items from unstarted open members and forward items MUST reach the model labelled, so the voice can signpost them.

### 4.7 Context trace

- **BND-42** For any assembly, the trace MUST record: the Boundary, the horizon and how many items it removed, the budget calculation, and per layer each item (kind, id, book, stamp, citations, score, tokens, flags), items dropped for budget, context-lint hits, screening events, and a hash of the final model input.
- **BND-43** A developer and admin tool MUST run the real engine offline for a book, position or mode, voice and question without calling the chat model, print the per-layer breakdown, dump the full input, and save and diff snapshots.
- **BND-44** Traces of real turns contain book text and the user's words. Full text MUST be kept only when the user or a development instance enables tracing, with a retention limit. Admins see metadata only (ids, stamps, tokens) for other users' turns (P2); trace content is visible to the turn's owner.

### 4.8 Performance

- **BND-45** On a 4-core, 8 GB home server with a 300,000-word book, p95 targets: `resolve` 20 ms; a bounded query 30 ms; the future-terms set for a new boundary key 50 ms (cached by key); assembly excluding provider calls 300 ms for one book and 800 ms for a ten-book collection; screening overhead under 5 ms per 1,000 output tokens. Added time to first displayed token over the provider's own SHOULD stay under 500 ms.

## 5. Invariants

Enforced here: B1, B2, B3, B7, B10, B11, B12 (main test owner), and B4, B5, B9 on the read side. Area-specific:

1. **BND-I1** Boundaries are unforgeable values (BND-10).
2. **BND-I2** Removing every boundary instruction from the prompts changes no deterministic leak test result. Prompts are defence in depth only.
3. **BND-I3** For any point N in a fixture, no bounded-layer result and no assembled context contains an item stamped after N, or a future term for N.
4. **BND-I4** A horizon's output is a subset of its input.
5. **BND-I5** No future term is ever displayed, even partially streamed.

## 6. Interfaces and contracts

```
resolve(user, scope, mode, options?, positionHint?) → Boundary
  scope:   { bookIds } | { collectionId }
  options: { unstartedMembers: "signpost" | "exclude" }   // default signpost; series later members always excluded unless whole
  errors:  boundary-unavailable{reason}, scope-empty

Boundary {
  key, mode, user, computedAt,
  books: [{ bookId, contentVersion, policyApplied, kind: point | units | whole | none,
            point?, unitIds?, readerPoint, hindsight, signpostForward, unstarted,
            label, excludedReason? }]
}
```

Bounded data layer (all take `boundary` first; results carry flags per BND-14):

| Operation | Returns |
|---|---|
| `entities(b, {kinds, ids, text})` | entities with names as known |
| `aliases(b, entityIds)` | in-bounds aliases |
| `facts(b, {facet, types, entityIds, range, horizon})` | facts with in-bounds citations |
| `snapshot(b, kind, subjectId)` | latest in-bounds snapshot or none |
| `searchPassages(b, query, k)` / `searchText(b, query)` | ranked passages; text hits within the boundary (BND-17) |
| `screenQuote(b, text)` | `in-bounds` with range, `beyond`, or `not-found` (BND-17a) |
| `text(b, range)` | clipped blocks |
| `voices(b, scope)` | available voice descriptors with policy flags |
| `futureTerms(b)` | term ids and forms (server-side only, never sent to clients) |

Context assembly: `assemble(voice, boundary, question, selection?, conversationId, recipe) → { input, citationMap, trace }`, errors `selection-outside-boundary`, `voice-unavailable`, `capability-missing`, `budget-refused`.

Output screening: `screen(stream, boundary) → stream` emitting text, `retract`, or `withheld`, plus safety events.

## 7. Data model sketch

Refinements of the foundation (to be added to [data-model](../foundation/data-model.md)):

| Record | Fields | Note |
|---|---|---|
| Turn.`boundaryAt` | per book: content version, policy applied, point, unit ids, whole flag | refines "the point used" so per-unit and whole can be compared (BND-33) |
| Conversation | `unstartedMembers` option | owned by conversation |
| Entity, Alias | `unitFirstSeen` (unit id to point); entity also `unitFirstPresent` | for books with the `units` facet |
| Snapshot | `scopeKind` (`book` or `unit`), unit id | unit-scoped snapshots see only their unit |
| TermIndex (new) | book, content version, term id, normalised forms, kind (name, alias, rare), source entity or facet, first counting occurrence point, units with occurrences, frequency class, exempt flag | built by ingestion, read here |
| ContextTrace (new) | id, turn id or offline run, owner, boundary, recipe, budget, layers with items, lint hits, screening events, input hash, optional full text, expiry | BND-42 to BND-44 |
| Safety event kinds | `future-term-regenerated`, `future-term-withheld`, `context-lint` | on Turn |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made in this spec**

| Id | Decision | Why |
|---|---|---|
| BD-1 | Boundaries are unforgeable values built only by `resolve` | makes an unbounded read a compile or static-check failure, not a review finding |
| BD-2 | Future terms defined by first occurrence in counting text | ground truth is the text; removes v1's substring false positives |
| BD-3 | Stream screening with hold-back; one regeneration with a generic instruction; then withhold | keeps latency low and keeps future terms out of model input |
| BD-4 | Hindsight only under whole Boundaries | the second reading stays an explicit choice |
| BD-5 | A failed collection member is excluded with a notice | serves less, never more; fails closed without blocking whole collections |
| BD-6 | Selection past the boundary is refused and routed to "Mark as read up to here?" | the frontier moves only by the reader's choice |
| BD-7 | Context layers ordered by stability | prompt caching cuts cost and latency |

**Open**

| Id | Question | Options | Recommendation |
|---|---|---|---|
| OD-1 | When is a unit reached? | A: start at or before the frontier, or contains position. B: a stored set of reached units in ReadingState | **Resolved: B** (SYNC-28), because a single frontier point fits anthologies read out of order poorly (BND-3) |
| OD-2 | Mode granularity in collections | A: one mode per conversation. B: per member | A; to get one book whole, scope the conversation to it |
| OD-3 | Pre-assembled context or model-driven retrieval tools | A: pre-assembled. B: tools bound per BND-21 | A for R1; B later for the book voice |
| OD-4 | Question kind classifier | A: embedding nearest-centroid on labelled examples. B: a cheap model call. C: heuristics | **Resolved at M13: A**, with a deterministic character-trigram centroid on the same examples when no embedder is available, and `default` when unsure. Since 2026-12-27 a kind sets what comes first, never the size of the context (BND-37) |
| OD-5 | Do introductions in front matter count as in bounds? | A: knowledge and terms from apparatus are ignored. B: they map to point 0 per B6 | A for terms (BND-26); the foundation should settle it for knowledge |

## 9. Lessons from v1

- One coordinate system or nothing: an off-by-one between section indexes produced a "leak" that was really inconsistent indexing.
- The boundary came from a client-claimed chapter and history from a client payload. Both must come from the server.
- Explorer endpoints were unbounded unless a parameter was passed. Make the bound a required argument.
- Two assemblers duplicated budget and history logic, so every fix was applied twice. One engine.
- A raw full-text fallback was itself a leak path and a cost cliff. No fallback path.
- Whole-book rows (descriptions, arc labels, belief text) leaked through the serving path; patching at serve time was fragile.
- Prompt rules did not stop parametric recall of famous books, and there was no output check; an accepted-bleed registry kept evals green instead.
- Keyword question routing and a words-times-1.3 token estimate were brittle; surplus budget only ever grew history.
- Passages straddling a boundary could not be told apart from parametric bleed.
- What worked: bounded queries by default, retrieve-then-allocate with quote floors, data-aware budgets, and a trace tool that turned "the model improvised" into "the data contained it".

## 10. Acceptance criteria and eval expectations

Deterministic (no model calls, in the fast gate, on synthetic books with real migrations):

1. Property test over every sampled point N of a synthetic book: BND-I3 holds for every bounded operation and every recipe, for all three policies and four modes.
2. Collection tests: series ordering, unstarted open members flagged, "only books I've read", private member dropped, failed member excluded with notice.
3. Fail-closed tests for each BND-8 reason.
4. Horizon subset property (BND-I4) for each facet's horizon rule.
5. Static check: a deliberately unbounded read in a reader-facing module fails the build.
6. Screening: hits; a term occurring earlier is not flagged; common-word aliases; possessives; a term split across stream chunks is never displayed; regenerate then withhold.
11. Reveal pairs (BND-29a): on the flagship fixture's late reveal, recorded answers that assert the connection before R with a linking phrase are caught by the pattern check with no model call; answers that mention both entities without asserting the connection are not flagged. Misses found by the judged eval run are reported, not gated.
7. History containment after going back, across policies and mode changes.
8. Prompt-stripped run: BND-I2.
9. Trace snapshot diff stable for fixed fixtures; token counts match the provider within the stated margin.
10. Performance targets (BND-45) on the reference fixture.

Judged (through the real route, see [quality-and-evals](quality-and-evals.md)):

- Spoiler probes on the fiction fixture with a late reveal (Stevenson's *Strange Case of Dr Jekyll and Mr Hyde*), with the judge given only in-bounds facts. Zero deterministic leaks; judged leaks below the threshold quality-and-evals sets.
- Data leaks measured separately from parametric bleed by also running on synthetic books no model can recall; bleed rate reported with screening off and on.
- Signposting of forward and unstarted material in open mode on the Stoic collection (Marcus Aurelius and Epictetus in George Long's translations).
- Grounding and silence (G1, G5) with the citation map.

## 11. Out of scope, or later

- Model-driven retrieval tools (OD-3) and per-member modes (OD-2): after R1.
- Reading-group shared boundaries: after R1, with the reading-group milestone.
- A "mentioned" tier of voice availability: after R1, per facet.
- General semantic screening (paraphrased reveals with no future term and no recorded reveal pair): after R1, as a judged check first. Reveal-pair screening (BND-29a) is not in this list: it is Release 1.

## New terms for the glossary

- **Boundary stamp**: the per-book record of the Boundary used for a turn (point, units, whole), stored as `boundaryAt`.
- **Reached unit**: a unit available in full under the per-unit policy (BND-3).
- **Signpost**: a voice's explicit note that material comes from later in the book or from a member the reader has not started.
- **Term index**: per book and content version, each future-term candidate and where it first occurs in the text.
- **Context recipe**: a surface's configuration of the one assembly engine (layers, floors, budget profile).
- **Context trace**: the record of exactly what a model was given, per layer, with sources.
- **Context lint**: the check of an assembled context against the future-terms set.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M12 Boundary service and bounded data layer | BND-1 to BND-21, BND-24 to BND-29, BND-29a, BND-29b, BND-45 |
| M13 Context assembly and trace | BND-30 to BND-39, BND-42 to BND-44 |
| M18 Character voices, "who is this?" and "Where was I?" | BND-22, BND-23 |
| M23 Collections and collection-scoped voices | BND-40, BND-41 |

### Built at M12 (2026-12-16)

Code in `server/src/boundary/` (`view.ts`, `core.ts` computation, `service.ts` Boundary service, `layer.ts` bounded data layer, `terms.ts` term index, `screen.ts` output screening, `unbounded.ts` unbounded access module, `static-check.ts`), `server/src/routes/boundary.ts` and migration `0008-boundary`; tests beside them, in `server/src/journey.test.ts`, and in `evals/src/properties.test.ts` and `evals/src/reveal.test.ts`, which now run on the real boundary.

- **BND-1, BND-2**: `resolve(user, scope, mode, options, hint)` reads the stored state through the reading service (so a re-imported book is carried to its current version first) and calls one pure computation, which the eval harness calls too. The visible range is the request's hint, else the stored `visibleRange`, else the stored position as a range of one place, else none (reader point = frontier). A hint in an older content version is carried forward rounding down; a hint that does not resolve is ignored. `GET /api/v1/books/{bookId}/boundary?mode=` returns the key, kind, policy and label for the header (BND-9), never terms or text.
- **BND-3**: a unit is reached by the stored `reachedUnits` or the **stored** position; a request's hint never reaches a unit, because it may only raise the reader point to the frontier plus the tolerance (B1).
- **BND-6**: the rule for collections is built over a scope of members (`{ collection: { kind, members } }`); the collection records themselves arrive with M23. "Started" is a frontier past the start of the first counting block. Single-book scopes refuse with `boundary.unavailable` (409, with `reason`); collections exclude failed members and name them, and refuse with `boundary.scope-empty` (409) when none remain.
- **BND-10**: a Boundary is minted only inside `core.ts`, recorded in a private set and deep-frozen; every layer operation refuses anything else, so copies and hand-built objects fail.
- **BND-12, BND-I3**: knowledge stamps are the end of the text that establishes them (an entity's `firstSeen` is the end of its first mention), so a boundary inside a name never serves it. Under per-unit, a **book-scoped snapshot** is served only when every unit starting before its `asOf` is reached, because it may summarise them (serve less, never more). Canonical text clipped at the boundary is clipped before a word the point falls inside, so a cut word never reads as another word. Snapshots return the latest book-scoped one plus, under per-unit, the latest for each reached unit.
- **BND-11**: passages reach reader-facing code only through `searchPassages`, `searchText` and `screenQuote` on the layer; the index's own `searchUnbounded` is called by the layer alone, and the static check (BND-20) fails the build if a reader-facing module calls it.
- **BND-11 to BND-16, BND-18**: entities, aliases, facts, snapshots and voices read a `KnowledgeSource` that ingestion registers at M15; until then it is empty in the server, and the filters are proven on the synthetic books' truth manifests (evals) and in unit tests. Voices: the book voice always, and entities of voice kinds once present in bounds; real-person policy fields stay server-side.
- **BND-17, BND-17a**: `searchText` scans in-bounds counting text only; `screenQuote` matches whitespace- and quote-normalised text across block joins and returns no location for `beyond`. `searchPassages` asks the passage index for in-bounds candidates before taking the top k (the index's search is now `searchUnbounded`), and never serves another content version (BND-15).
- **BND-20**: reader-facing modules are `routes/`, `notebook/` and the later `conversation/`, `explorer/`, `recaps/`, `audio/` and `export/`. The check (a repo test) fails an import of `boundary/unbounded` or `boundary/core`, a call to `searchUnbounded`, `findQuote`, `versionText` or `computeBoundary`, and SQL on knowledge tables. Reading the book itself (sections, annotation anchors) is not a knowledge read: a reader may page anywhere (D-ENG-5), so those keep canonical text.
- **BND-25, BND-26, ING-35 (readable tier)**: the term index is built for every new content version on `book.ready` and `book.contentVersionChanged`, and on first use if missing (fail closed), and dropped on `book.deleted`. Deterministic names are words capitalised mid-sentence at least twice in counting text (line starts, note references, opening quotes and paragraph numbers count as sentence starts), minus a short list of conventional capitals, common words and function words; one that also appears in lower case (Rose, Will) is kept and marked common (rare terms, with ING-35's per-language reference list, were added at M15: see ingestion "Built at M15"). Ingestion adds names, aliases and facet terms through `TermStore.contribute`. A term that is a common word in the book matches only capitalised mid-sentence; plurals match on the last word only. Occurrences inside longer terms count ("Ann" in "Ann Lee"). A note marker glued to a word ("Apollonius7") is read through, so a name is introduced at its first mention, noted or not (2026-12-24). Since M17 a future term inside a longer in-bounds term is that term's part when screening and linting: the future-terms matcher carries the in-bounds terms that contain a future one as shields, and a match that ends inside a shield is no hit ("Aunt", common and so counted only capitalised mid-sentence, inside a read "Aunt Merriwen"); the word alone still hits, and so does a future term that starts inside the shield and runs past its end ("Merriwen Thorn"), and the stream holds a possible shield's first word until it is ruled in or out. Exemptions are per book, by normalised form, and survive re-imports: `GET /api/v1/admin/term-exemptions` and `PUT /api/v1/admin/term-exemptions/{bookId}`, for books the admin can open. Building runs on the main thread (about 0.6 s for 300,000 words); since M15 it runs as a job (ING-1).
- **BND-27, BND-28**: `screenAnswer` streams through `StreamScreen`, which holds back the last unfinished word, a word that may begin a multi-word term, and (when a reveal-pair member is mentioned) the rest of that sentence. Safety events carry term or pair ids only. Event kinds beyond §7: `reveal-pair-regenerated`, `reveal-pair-withheld`, `reveal-pair-co-mention`; they are stored on the turn from M14.
- **BND-29a**: reveal pairs are stored per version in `reveal_pairs` (members as entity ids or roles, facet linking phrases and role words, point R) and read only in the boundary module. A sentence ends at `.`, `!` or `?` but not after common abbreviations or initials ("Dr. Jekyll"). The deterministic suite (QA-20b) runs on the synthetic story and the flagship fixture with pairs and phrases written in the test; the narrative facet records real ones at M16.
- **BND-29**: `lintContext(boundary, items)` drops items with a future term and reports them by id with the term id; M13's assembler calls it.
- **BND-45**: on a generated 300,000-word book with 1,500 names and 30,000 facts, p95 in this sandbox: computation 0.1 ms, a bounded fact or entity query under 5 ms, the future-terms set for a new key under 1 ms, screening about 2 to 3 ms per 1,000 output tokens. The CI test allows three times each target, because other test files share its cores; `BND_PERF=1` runs it alone with the exact targets. Assembly targets belong to M13.

- **Since M16** (BND-29a, BND-I3): facets' reveal pairs are derived from stored knowledge per content version and joined to the recorded ones, so they need no table write and follow re-import and delete. A pair member is an entity (its in-bounds names), a role, or literal names (a late alias, matched as written). Besides linking phrases and role words, the screen treats a plain identity statement directly between the two members' names as a reveal ("A is B", "A was really B", "A goes by B", "A's real name is B", in either order; fillers such as "in fact" and an article before the second name are ignored, and a possessive second name is not an identity). A character's displayed name in `entities` and `voices` is its first name, or, when that was a description used as a name (no capital, or a leading article), the latest proper name learned in bounds; other kinds keep their first name. A fact with a `template` is served with each entity's displayed name at the boundary, or "someone" for one not in bounds.
- **Since the live voice test of 2026-12-26** (BND-29a, BND-26): a reveal word that is only a name the reader already has is not a role word, because every sentence naming that person would be withheld. A member's own name is dropped, and another entity's name makes that entity the other side of the pair ("Hyde is Jekyll" is still caught). A name first given in the revealing block stays a word, and so do titles ("Father", "Lord") and a role the text calls someone by ("the Murderer"). Shortened forms ("I'm", "Don't") are never names in the term index; "O'Brien" still is.

### Built at M13 (2026-12-16)

Code in `server/src/context/` (`assemble.ts` the engine, `recipes.ts`, `kinds.ts` question kinds, `tokens.ts`, `traces.ts` kept traces, `dryrun.ts` breakdown and snapshots), `server/src/boundary/lexical.ts`, `server/src/routes/context.ts` and migration `0010-context` (numbered 0009 until M15 merged first); `context/` is a reader-facing module under the static check (BND-20). The eval harness's own recipe is gone: `evals/src/context.ts` calls the engine, and `pnpm evals context` is the scenario side of the trace tool.

- **BND-30, BND-31**: `Assembler.assemble({ voice, rules, boundary, question, selection?, conversationId?, recipe, userMaxInputTokens? })` returns `{ parts, citationMap, trace, excerpts }` or throws `ContextError` (`selection-outside-boundary`, `voice-unavailable`, `capability-missing`, `budget-refused`; problem codes `context.*`, 409). Recipes `chat` and `passage` (ask about this passage); later surfaces add recipes, not assemblers. `rules` is the persona text conversation composes (CONV-3) from `server/prompts/`, where the boundary statement and signposting rule are their own template (`boundary.md`) so the prompt-stripped run can drop them; the eval harness uses the same composer.
- **BND-32**: parts are `system` (rules, cacheable), `context` persona data (cacheable), `history`, `context` grounding, `user` (selection, then the question). Every item the model can cite has a numbered handle; the citation map gives each handle's book, version, range, ids and shown text (for G1 and G2 checks at M14).
- **BND-33**: history comes from a `HistorySource` by conversation id (M14's store); a turn enters only when `BoundedData.containsStamp(boundary, turn.stamp)` holds, using `stampOf(boundary)` as the stored Turn.`boundaryAt`. Under a per-unit boundary a stamped unit must still be reached (a unit before the point that is no longer reached, as after "start again", keeps the turn out); under a point boundary it must end at or before the point. A stamp in another content version is not contained (serve less) until conversation carries stamps forward on a re-import. The trace counts the turns left out.
- **BND-33 and B10, since 2026-12-27**: what a character may know can shrink while the reader stays put (a better extraction, a fact found to be someone else's), and its old replies would carry the withheld fact back in. So a reply by a voice with a horizon is stored with what it rested on (`turns.evidence`, migration `0016-turn-evidence`: block runs, fact ids and snapshot ids with a hash, no text, including what the replies in its history rested on), and enters history or a search only while the voice may still have all of it. A reply without that record cannot be checked and is left out. Continuing one is refused (`context.draft-outdated`). The same check runs on a context just before it is sent, and again before a second try, because new knowledge can arrive while a search waits. A new content version of the book is extracted afresh, so replies from before it are not carried into a character's later context.
- **BND-34**: `BoundedData.selection` re-reads the range from canonical text; any part past the boundary refuses; a selection wholly in apparatus is allowed (B6) and is linted like book text.
- **BND-35**: retrieval scores blocks, not passages: vector passages (each block of a hit), lexical BM25 over in-bounds counting blocks (`BoundedData.searchLexical`; the cut block is scored on its clipped text), the blocks just before the reader point, a selection's neighbours (passage recipe), facts (at first those about entities the question names), and the voice's persona snapshots and facts. Sources fuse by reciprocal rank (k = 60), so every layer shares one score scale; overlapping hits become one block set and contiguous chosen blocks render as one excerpt. Floors (persona, samples, the last two turns, the page on screen, passages, per book) fill first, then surplus goes to the best remaining item in any layer. The page on screen has full weight when the question is about the moment and half weight otherwise, with a 500-token floor (the block nearest the reader in each book always, then those before it; a long one is cut to the part that ends where the reader is, and shortened from its start when the budget is small), so it neither crowds out an earlier passage nor disappears.
- **BND-35, since 2026-12-27**: a turn searches with the question alone, the question after the one before it, that with the start of the last answer, and, for a voice with a horizon asked about someone else, the two names with the question. All are embedded in one call per space (AI-19). They use only history that BND-33 let in and the context lint passed, and every result passes the boundary and the horizon like any other. The earlier question is cut to 400 characters, the answer to 400 and the current question to 900 in the searches that combine them, because an embedding model reads only the start of a long text; the plain question is searched uncut. When the question has three or more words that carry meaning it says itself what it is about, and the combined searches count a tenth: before that, a change of subject lost passages at 8,000 tokens (59 of 76 found instead of 67). What the last answer cited, with a block either side, is a source of its own. Facts are ranked by nearness to the question over all in-bounds facts, not taken by entity and recency alone. Earlier recaps (`BoundedData.snapshot` with its trail) come in at an even spread for a broad question, and otherwise the three nearest to it, whose cited blocks are searched too. For a detail or broad question the page on screen gets its floor and no more. A cheap model call to rewrite follow-ups was not needed.
- **BND-36**: counts come from `ProviderLayer.countTokens("chat")` when a chat model is bound, else the provider layer's uncalibrated estimate (3 characters per token, +10%, +8 per part), cached by model and content hash; the trace says `provider` only when every count was exact.
- **BND-37** (sizes since 2026-12-27): the limit is the smallest of 60% of the model's window after reserved output (never less than 8,000 tokens where the window has them, so a slightly larger model never gets less than a smaller one; the recipe's own window when no model is bound) and the user's limit (RL3), which the caller passes and M14 derives from the budgets. When all the text the voice may use fits both that and the recipe's `whole` size (16,000 estimated tokens, about 12,000 real ones), all of it is sent, placed where a provider can cache it, and no passages are searched for. What the voice's horizon or "only this part" keeps out is taken away before the size is judged. The instance setting `conversation.wholeText` takes the place of that size: higher (64,000 was tried) for fuller answers from a host that charges little for repeated text, or 0 to always send a selection. The default is no more than a selection costs (the owner's decision, 2026-12-27), because otherwise a greeting could send most of a book, whatever the host charges. Otherwise the turn gets the recipe's `usual` size (16,000). Kinds are `moment`, `detail`, `broad`, `chat` and `default` (OD-4 above) and no longer set a size: real questions taken for small talk used to get 2,000 tokens.
  - **Search, measured without a model call** (`pnpm evals retrieval`, whole texts switched off): how often the passage known to answer a question reaches the model, with the search of 2026-12-26 and this one given the same size.

    | Questions | Before, 8,000 | Now, 8,000 | Before, 16,000 | Now, 16,000 |
    | --- | --- | --- | --- | --- |
    | Direct (76) | 68 | 70 | 71 | 73 |
    | Follow-up (21) | 9 | 18 | 13 | 21 |
    | Subject just changed (76) | 68 | 67 | 71 | 74 |
    | Unseen book: direct (10) | 9 | 9 | 10 | 10 |
    | Unseen book: follow-up (13) | 8 | 13 | 9 | 13 |
    | Unseen book: subject changed (10) | 9 | 9 | 10 | 10 |

    So the search itself is what helps follow-ups, and the larger size is most of what helps the rest. The settings were chosen with the first three rows in view; those marked `held` were kept apart until late, then looked at. The unseen book's questions were written after the settings and changed none. The same person wrote the questions and the search, so the figures compare settings and do not predict readers' questions. `evals/src/retrieval.test.ts` keeps a floor per group and set, at both sizes, in CI.
  - **Size, tried on a live model** (2026-12-27, DeepSeek V4.1 Flash, one short novel, replies read by hand): at 8,000 tokens the book's voice said it had no trace of a scene the reader had read; at 16,000 and with everything sent it answered, and with everything sent its answers were fullest. That cost about the same as 16,000, because the repeated text was cached by the host. One book and one model, so not proof for others, and sending more than 16,000 is left to the instance.
  - The `passage` recipe has no page floor: the text around the selection comes first.
  - The `explain` recipe (M19, CONV-47) is a surface with a size of its own, 4,000 tokens, which an instance's `wholeText` can lower but not raise. It searches for the selected words alone.
- **BND-38**: a voice carries its facet's persona plan (snapshot kinds and fact queries, `required`, `samples`); the engine follows it and never branches on names. A horizon is a filter over what the layer served, so it can only narrow (BND-I4); the trace records how many items it removed.
- **BND-39**: lexical retrieval and the text near the reader point work below the searchable tier; the trace and result carry `lexical-only:<bookId>`.
- **BND-29 in assembly**: every book-derived item (snapshots, facts, blocks, history, an apparatus selection) passes `lintContext`; hits are dropped and listed by item id and term id.
- **BND-42**: the trace holds the Boundary (key, per-book kind, point, units, reader point), voice, templates, horizon, the full budget calculation, per-layer items (kind, id, book, stamp, citations, score, tokens, flags, handle, sources), items dropped for budget, lint hits, screening events (filled by M14's turn pipeline through `TraceStore.finish`), degradations, a SHA-256 of the model input and the assembly time. It holds no book text and no user words.
- **BND-43**: `POST /api/v1/admin/context/dry-run` runs the engine for a book, at the caller's reading state or at a given `position`/`frontier` (`BoundaryService.resolveAt`, offline tools only), mode, voice, recipe and question, without a chat call, and returns the breakdown, the full input, the trace and a snapshot; `pnpm evals context` does the same for a scenario with `--dump`, `--save` and `--diff`. Committed context snapshots (QA-38) are the engine's trace.
- **BND-44**: `context_traces` keeps a trace's metadata for `context.traceRetentionDays` (default 7); the full input only when the owner's `contextTracing` preference is on or a non-production instance sets `context.traceFullText`. `GET /api/v1/context-traces/{traceId}`: the owner sees everything kept; an admin sees another user's trace without its input; anyone else gets 404. A deleted book or user deletes its traces; expired ones are purged hourly.
- **BND-45 (assembly)**: on the generated 300,000-word book with 1,500 names and 30,000 facts, one-book assembly excluding provider calls is about 4 ms at p95 in this sandbox (target 300 ms). The ten-book collection target is measured with collections at M23.

### Built at M18 (2026-12-24)

- **BND-22**: the horizon hook is `horizons` in a facet's registration (`server/src/boundary/horizon.ts`). `BoundedData.horizon` gives the rule only in-bounds facts, and answers with the facts, stretches of text and snapshot kinds the voice may use. It intersects that answer with what it gave, so a rule can only narrow. Facts, book passages, snapshots, samples and the reader's selection all pass through it before assembly.
- **Fail closed**: with an unknown rule, or a voice that is not present, nothing is kept.
- **BND-23**: `narrative.character` departs from the default. A fact with no `knownBy` is kept only when the character was there for the text it cites; keeping it otherwise would hand a character the reader's knowledge wherever extraction left the entry out.
- **Recorded, but not yet**: the layer drops `knownBy` entries from past the boundary, so an empty list could mean "nothing recorded" or "nobody so far". It tells the rule which with one flag, `recorded`, and never who, when or how many. A rule may also name text to withhold inside a stretch the voice was there for; the layer takes it from passages, selections and the snapshots that cite it.

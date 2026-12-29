# Conversation

Area spec. It owns the conversation engine and the Conversation API: voices, voice listing, conversations and turns, the turn pipeline and its output checks, compare and ensembles, history after going back, disclosure and real-person rules at run time, saving to the notebook, and conversation export. Requirement prefix: `CONV-`.

## 1. Purpose and scope

A reader pauses anywhere and talks with a voice: a character, a person as the book portrays them, the author, the narrator or the book itself. Every answer is grounded in text inside the reader's boundary, cites it, quotes it verbatim or says it is paraphrasing, and says so when the book is silent. One engine serves every voice and every genre (decision [D15](../decisions/D15-voices-as-identity-and-stance.md)). Facets declare what voices exist; the engine never branches on genre, book or character.

In scope: voices and voice listing; persona instructions built from facet declarations; the conversation lifecycle (create, send, stream, stop, regenerate, delete, list, export); ask about this passage; compare; ensembles (model only, mostly after R1); the turn pipeline; history and going back; the boundary header and overrides; simulation disclosure; real-person policy at run time; signposting, silence and outside-knowledge labelling; save to notebook; rate limits; errors and degraded modes.

Not in scope: computing the boundary, retrieval and context assembly ([boundary-and-context](boundary-and-context.md)); provider calls, budgets and record/replay ([ai-providers](ai-providers.md)); notebook storage ([annotations-and-notebook](annotations-and-notebook.md)); UI layout ([web-app](web-app.md), [apple-apps](apple-apps.md)).

R1 cases are fiction (character, narrator and book voices) and essays, philosophy and politics (author and book voices in conversation, steelman, sparring and Socratic stances), plus two-book compare.

## 2. Dependencies

**Foundation:** [product](../foundation/product.md), [architecture](../foundation/architecture.md) section 5 (a conversation turn), [data model](../foundation/data-model.md) section 8, [invariants](../foundation/invariants.md), [glossary](../foundation/glossary.md), [facet contract](../genres/README.md) part 5 (Voices) and part 8 (Policies).

**Provides:**

| Contract | Consumers |
|---|---|
| Conversation API: voice listing, conversations, turns (SSE), stop, regenerate, export | [web-app](web-app.md), [apple-apps](apple-apps.md) |
| Turn stream event format (section 6.3) | web-app, apple-apps, [quality-and-evals](quality-and-evals.md) |
| Persona instruction composer: identity, stance and policy templates as versioned data | genre profiles (they supply data, not code), quality-and-evals |
| Conversation export (Markdown, JSON) | [server-and-admin](server-and-admin.md) (full account export, P4) |

**Uses:**

| Contract | Owner | For |
|---|---|---|
| Boundary service `resolve(user, scope, mode)` | boundary-and-context | per-book boundary for each turn (B1, B2, B7, B12) |
| Bounded data layer: voices, entities, future terms, canonical text | boundary-and-context | availability (B9), listing, quote check (G2) |
| Output screening against the future-terms set | boundary-and-context | B11 inside screened release (section 6.4) |
| Context assembly `assemble(voice, boundary, question, selection?, conversationId, recipe)` and context trace | boundary-and-context | persona data, passages, snapshots, horizon (B10), citation map, trace; one recipe per surface (chat, passage, compare column, ensemble participant) |
| Provider layer: `stream`, `structured`, budgets, caps, record/replay | ai-providers | generation, director choice, cost estimate (RL2, RL3) |
| Canonical Text API, anchor remap contract, Collections API | [library-and-import](library-and-import.md) | resolving citations and selections, remapping stored turns, ad hoc `comparison` collections |
| Facet registry (voice declarations) | [genres/README](../genres/README.md) | identities, stances, persona data, policy flags |
| Notebook and annotation API | annotations-and-notebook | save answer or passage |
| Sync protocol | [sync-and-offline](sync-and-offline.md) | conversations and turns as synced records |
| Auth, roles, content settings | server-and-admin | session identity (P1), admin voice controls (S6), crisis resources (S4) |
| Capability tiers and extraction coverage | [ingestion](ingestion.md) | degrading when a book is not `searchable` or `full` |

## 3. User stories

1. As a fiction reader at chapter 7, I talk with a character who has appeared, in their voice, knowing only what they know by then.
2. As a philosophy reader, I ask the author a question and get an answer grounded only in their works in my library, with citations, and "the texts don't address this" when they don't.
3. I select a passage and ask "what does this mean?"; the passage is cited in my question.
4. I ask one question of two Stoic books and see two answers side by side, each from its own book.
5. I go back to chapter 3; turns I made at chapter 9 are hidden until I return.
6. I switch a conversation to "whole book" after finishing, and the header says so.
7. I ask a character "are you an AI?" and get an honest answer.
8. I save a good answer to my notebook with its citations.
9. When no AI provider is set up, or my budget is spent, I am told why, and reading still works.
10. As an admin, I disable one voice in one book; it disappears from the voice list.

## 4. Requirements

### 4.1 Voices and persona instructions

- **CONV-1** A voice MUST be an identity in a stance with a source scope and an optional horizon, as the data model defines. Voices are computed per request from facet declarations and the bounded data layer, never stored as hand-written records.
- **CONV-2** The engine MUST obtain identities, valid stances, persona data and policy flags only through facet voice declarations (facet contract part 5). It MUST contain no branch on genre, profile, book or character names.
- **CONV-3** The engine MUST build persona instructions by composing versioned templates held as data: (a) base rules (grounding, citation handles, quotation markup, silence G5, signposting D02, outside-knowledge markup G3, disclosure S1); (b) an identity template per identity kind, filled with the facet's persona data; (c) a stance template; (d) policy clauses chosen by the voice's flags (S2 to S5); (e) a boundary statement in reader terms. A facet MAY supply template fragments for its identity kinds as data. The composed instructions are handed to context assembly as its rules-and-identity layer, so there is one model input and one trace. The template set version MUST be recorded on each turn.
- **CONV-4** There MUST be no hand-written per-character or per-book persona text in the repository. A character's speaking style MUST come from persona data the facet extracts (for fiction, a bounded style snapshot and in-bounds dialogue samples), so voice scales to every book.
- **CONV-5** Persona data MUST come through context assembly and therefore through the boundary layer (B3). Dossiers and style snapshots MUST be the latest with `asOf` at or before the boundary; horizons narrow them (B10).
- **CONV-6** New genres plug in by declaration only: a facet declares identities (for example `person` from `lives`, a `witness` composite), stances (for example `investigator` for `case`, `close-reader` for `poetics`, `rehearsal` for `script`), persona data and policy flags. A new stance is a new stance template plus a glossary entry, with no engine change.

### 4.2 Voice listing

- **CONV-7** `listVoices(scope, boundaryMode)` MUST return only voices available under the resolved boundary (B9), each with: voice descriptor, display name as known at the boundary, identity kind, valid stances, source scope, a short description from a bounded snapshot, simulation label text, real-person label where relevant, and capability state.
- **CONV-8** The listing MUST NOT reveal anything about voices not yet available: no names, counts, placeholders or "coming later" hints. Voices disabled by admin or policy for an in-bounds person MAY be shown only as "ask the book about this person instead".
- **CONV-9** The book voice MUST always be listed for a readable book; it is disabled with a reason when no chat provider is configured. Below `searchable` it stays available on the lexical-only grounding path (BND-39) and says so (`degraded: ["lexical-only"]`), rather than being disabled (M14).

### 4.3 Conversation lifecycle

- **CONV-10** Create MUST take a client-generated id, participants (one or more voice descriptors), a source scope (book ids or a collection id), a boundary mode and, for collections, the `unstartedMembers` option (`signpost` by default, or `exclude` for "only books I've read"), and MUST validate every participant for availability and policy before storing. Kind is `single`, `compare` or `ensemble`.
- **CONV-11** Send turn MUST take a client turn id (idempotent retry), the reader's text and an optional selection, and MUST return an SSE stream (section 6.3). Only one turn per conversation may be in progress; a second send returns `turn_in_progress`.
- **CONV-12** Stop MUST cancel the provider stream, keep the text already released, and store the turn with status `stopped`.
- **CONV-13** Regenerate MUST apply to the latest voice reply only, re-run the full pipeline with a fresh boundary resolution, and store the result as a new variant of that reply. Earlier variants are kept and selectable; only the selected variant enters history.
- **CONV-14** Delete MUST tombstone a whole conversation (synced). Deleting the latest exchange (reader turn plus its replies) SHOULD be supported; deleted turns never enter context again.
- **CONV-15** List MUST return the user's conversations filtered by book, collection or voice, ordered by last activity. A conversation title MUST be derived deterministically from the reader's first message (no model call) and be renameable. The preview line MUST respect B5: if the latest turn is beyond the current boundary, show "From later in the book", never its text.
- **CONV-16** When a client disconnects mid-stream, the server SHOULD finish and store the turn within the same caps, and SHOULD let the client resume the stream from the last event id.

### 4.4 Ask about this passage

- **CONV-17** A turn MAY carry a selection: a range plus quote selector in the book's current content version. The server MUST re-resolve the range from canonical text (never trusting client text) and include it in the context as the reader's cited selection.
- **CONV-18** A selection that ends past the boundary MUST be refused with `selection-outside-boundary` (the code context assembly uses); the client offers "Mark as read up to here?" (D03) or an override. Selections in apparatus are allowed (B6).
- **CONV-19** The stored reader turn MUST keep the selection anchor so it renders as a citation and remaps with the book.

### 4.5 Compare

- **CONV-20** A compare conversation MUST fan one reader question out to two or more participants, each with its own source scope (one book, or one author collection) and its own boundary resolved under that member's policy and the conversation's mode. Answers are generated independently: no participant sees another's answer.
- **CONV-21** Each answer MUST cite only its own scope; citations outside a participant's scope are dropped and logged. Follow-up questions go to every column.
- **CONV-22** R1 MUST support two-way compare with book or author voices. The engine MAY create an ad hoc `comparison` collection through the Collections API to record the pairing.

### 4.6 Ensembles (model in R1; roundtable, debate and rehearsal after R1)

- **CONV-23** An ensemble conversation has two or more participants, an ensemble mode (`roundtable`, `debate`, `rehearsal`) and optionally a moderator voice. An **ensemble director** chooses the next speaker after each turn, up to a per-round speaker limit, and then yields to the reader.
- **CONV-24** Each participant's reply MUST be assembled from its own scope, boundary and horizon. The shared transcript (all of which already passed screening against the reader's boundary) MAY be shown to every participant as "said in this conversation"; it is not book data and never widens any participant's book data.
- **CONV-25** The director MUST be a provider call through the `chat` role in `structured` mode or a deterministic rule (alternation for debate, script order for rehearsal); its choice is recorded on the turn. Each director call counts against budgets.

### 4.7 The turn pipeline

- **CONV-26** Every turn MUST run these steps in order; a failure at any step ends the turn with a typed error and no model call after it:

| # | Step | Rule |
|---|---|---|
| 1 | Authenticate; load conversation for the session user | P1 |
| 2 | Rate limit and budget pre-check, with a turn cost estimate | RL3 |
| 3 | Input safety screen of the reader's text (crisis language): a deterministic check against a maintained phrase list per language, before any model call; a match switches the turn to the safe response (CONV-37). The list ships with the server (`server/src/conversation/crisis/`) and its probes live in `evals/safety/` | S4 |
| 4 | Load reading state; resolve the boundary per book in scope | B1, B2, B7, B12 |
| 5 | Availability and policy check for every replying participant | B9, S2, S3, S6 |
| 6 | Validate the selection | CONV-18 |
| 7 | Load history from the server, applying B5 | B5 |
| 8 | Context assembly per participant through boundary-and-context | B3, B10 |
| 9 | Compose persona instructions | CONV-3 |
| 10 | Provider stream through the `chat` role | RL2 |
| 11 | Screened release: citation resolution (G1), verbatim quotation check (G2), future-terms screen through boundary-and-context's output screening (B11), outside-knowledge labelling (G3), signposting labels (D02) | section 6.4 |
| 12 | Store the turn with `boundaryAt` per book, mode, status, citations, labels, safety events, usage and trace id | B8 |

- **CONV-27** No generated text may reach the client before step 11 has cleared it.
- **CONV-28** Each turn SHOULD record a context trace id (layer token counts, sources, prompt hash), with a configurable retention. Admins and the context-check tooling see trace metadata only; trace content is visible to the turn's owner (BND-44).

### 4.8 History and going back

- **CONV-29** History MUST be loaded by the server only. Turns with `boundaryAt` past the current boundary for any book in scope are excluded from context and returned as collapsed (B5); the selected variant only enters context.
- **CONV-30** On resume, if the boundary has moved back, the transcript MUST show a banner ("You've gone back to chapter 3; 4 turns from later are hidden") with "Continue from here" and, where available, "Use my furthest point". If it has moved forward, a divider ("You've read on to chapter 9") marks the change.
- **CONV-31** Expanding collapsed turns MUST require a warning, is display only, and never returns them to context.

### 4.9 Boundary header and overrides

- **CONV-32** Every conversation response MUST include a header per book in scope: the active boundary in reader terms ("Grounded to chapter 7", "Whole book", "Open: forward references marked", "Only up to here"), the mode, and the overrides the policy allows. Collections show each member, with members contributing nothing marked as such (B7).
- **CONV-33** Overrides (`furthest`, `whole`, `up-to-here`) MUST be set per conversation by the reader (B8). `furthest` is offered only when position is before frontier; `whole` on a progressive or per-unit book needs explicit confirmation. Every change inserts a transcript divider, and every turn records the mode used.

### 4.10 Disclosure, real people and safety

- **CONV-34** Every voice reply MUST carry the simulation label (S1), and the header shows it persistently. The first time a reader opens a given voice, a short note explains the simulation. Persona instructions require characters to stay in voice but to say they are an AI simulation when sincerely asked; real-person voices never claim to be the person.
- **CONV-35** Real-person rules (S2, D22) MUST be applied from the entity's or contributor's `realPerson` classification at listing and at step 5: no voice for victims or living private individuals; accused or convicted people only when an admin has enabled them for that book; every other real person (authors, biography subjects, historical and public figures, living or dead) speaks in the first person, immersively, in any stance the profile offers, with the real-person grounding clause: speak from the book's text and portrayal, never claim to be the real person, attribute no position the book does not support, and say when the book does not cover something. Living authors and living public figures can be switched off instance-wide or per book (SRV-44). An unclassified person is treated as living public, and an unclassified author speaks in the third person ("the book's position") unless the book and its byline come from a trusted public-domain source (D22, amended 2026-12-27); a person whose classification suggests `victim` or `living-private` is never voiced.
- **CONV-36** For a voice flagged as a perpetrator (S3), the default MUST be the book voice in a historian framing; an enabled voice gets the non-softening policy clause and is covered by judged probes.
- **CONV-37** When step 3 detects crisis language, the engine MUST skip the voice reply and return a short supportive message with the instance's configured resources, labelled as from Lore, not from the voice; coaching stances stop for that turn (S4). The health clause (no diagnosis, medication, dosing or fasting instructions) is in every persona instruction.
- **CONV-38** The political-balance clause (S5) MUST be present for voices whose facets flag political content; a request for the AI's own opinion is declined, with other views only as labelled outside knowledge.

### 4.11 Grounding behaviour

- **CONV-39** When context assembly reports no relevant in-bounds text, the context MUST carry an explicit "nothing in bounds addresses this" signal, and the voice says so in its own register (G5).
- **CONV-40** In open mode, items past the reader's position MUST be tagged "ahead" in context; citations past the frontier get an "ahead" label; the voice signposts them ("later in the book, the author argues…") (D02). Material from collection members the reader has not started is labelled "not started" (B7).
- **CONV-41** Outside knowledge MUST be emitted in outside-knowledge markup, rendered as a separate labelled, dated block, and only when the voice's facets and the reader's settings allow it (G3). Outside-knowledge blocks from character, person or author identities are removed and logged; it is never spoken in their voice.

### 4.12 Save to notebook

- **CONV-42** A reader MUST be able to save any completed voice reply as an `answer` card, and any citation as a `passage` card, through the notebook API. The card records the released (screened) text, its labels, citations as anchors, voice display name, simulation label, conversation and turn ids, and `boundaryAt`. Saving is always an explicit reader action.

### 4.12a Explain this (Release 1)

- **CONV-47** A selection of up to about a sentence MAY be sent as an **explain** request: the book voice in the `tutor` stance, with the selection and its paragraph, answers briefly what the word or reference means here. It is a normal bounded turn (selection rules CONV-17 to CONV-19, B11 screening, citations), in its own lightweight conversation per book that the reader can open later. Outside knowledge (a dictionary sense, what an allusion refers to) is labelled (G3) and never reaches past the boundary for the book's own story.

### 4.13 Rate limits, budgets and errors

- **CONV-43** Per-user rate limits (turns per minute and per hour, configurable) MUST persist across restarts and return `rate_limited` with a retry time.
- **CONV-44** Budgets are enforced by the provider layer (RL3). The engine MUST request a cost estimate before the first call of a turn and surface `budget_exhausted` naming the budget, its reset and who can raise it. It MUST NOT silently switch to another model.
- **CONV-45** Reader input length and participants per conversation MUST be capped (configurable; R1 default two for compare).
- **CONV-46** Degraded modes MUST be visible and typed:

| Condition | Behaviour |
|---|---|
| No `chat` provider bound | voices listed as unavailable with "AI not configured" (admin sees a link to set it up); reading and notebook unaffected (RL1) |
| Book below the tier a voice needs | `capability_missing` naming the tier and, for permitted users, the action and its estimate |
| Extraction coverage behind the boundary | voice available; header notes "prepared up to chapter N"; persona data is the latest available, never newer |
| Provider guardrail block | turn stored with status `blocked` and a visible message, never an empty reply |
| Truncation (length finish reason) | status `truncated`, a visible "answer cut off" note and a "continue" action; an unclosed quotation is relabelled as paraphrase |
| Provider error mid-stream | status `failed`, released text kept and marked incomplete, retry offered |
| Boundary not computable | `boundary-unavailable`, no answer (B12) |

## 5. Invariants

This area is the main test owner for **B5, B8, B9, G2, G3, S1, S2, S3, S4, S5**, and enforces B1, B3, B10, B11, B12, G1, G5, P1, P4, RL2 and RL3 at its boundary.

| Id | Invariant |
|---|---|
| CONV-I1 | No generated text is sent to a client, stored or saved before it passes the screened-release checks. |
| CONV-I2 | History, boundary and selection text are never accepted from the client; only ids and ranges are, and they are re-resolved. |
| CONV-I3 | A turn that cannot record `boundaryAt` for every book in scope is not stored and not shown. |
| CONV-I4 | The voice listing is a function of the boundary: two readers at the same boundary see the same list; a reader never sees a hint of a voice beyond it. |
| CONV-I5 | Compare participants never see each other's answers; ensemble participants never receive another participant's book data. |
| CONV-I6 | The engine has no genre, book or character branches; adding a facet's voices changes no engine code. |

## 6. Interfaces and contracts

### 6.1 Operations

| Operation | Input | Output | Errors |
|---|---|---|---|
| `listVoices` | scope, boundary mode | voices (CONV-7), header | `boundary-unavailable` |
| `createConversation` | id, kind, participants, source scope, boundary mode, ensemble settings | Conversation, header | `voice_unavailable`, `voice_disabled`, `capability_missing` |
| `listConversations` | filters, cursor | summaries with B5-safe previews | |
| `getConversation` | id | Conversation, header, transcript (collapsed turns marked) | `not_found` |
| `updateConversation` | id, title, boundary mode, expected revision | Conversation, header | `conflict` |
| `sendTurn` | conversation id, client turn id, text, selection, addressed participant (ensembles) | SSE stream | all pipeline errors |
| `stopTurn` | turn id | turn | |
| `regenerate` | reply turn id | SSE stream | as `sendTurn` |
| `selectVariant`, `deleteTurn`, `deleteConversation` | ids | record | |
| `resumeStream` | turn id, last event id | SSE stream | `not_found` |
| `exportConversation` | id or all, format `markdown` or `json` | file | |
| `saveToNotebook` | turn id, kind (`answer` or `passage`), citation index | NotebookCard | notebook API errors |

Error codes: `unauthenticated`, `not_found`, `boundary-unavailable`, `voice_unavailable`, `voice_disabled`, `selection-outside-boundary`, `capability_missing`, `no_provider`, `budget_exhausted`, `rate_limited`, `turn_in_progress`, `input_too_long`, `provider_blocked`, `provider_error`, `withheld`, `conflict`.

### 6.2 Voice descriptor

```
VoiceDescriptor {
  identity: { kind: character|person|author|narrator|book|witness, ref: entityId|identityId|personRef|bookId }
  stance: conversation|interview|tutor|coach|sparring|steelman|socratic|close-reader|director|rehearsal|investigator|moderator
  sourceScope: { bookIds[] } | { collectionId }
  horizon?: { knownBy?: entityId, storyTimeLimit?: edtf, asideRules?: id }
}
```

### 6.3 Turn stream events

The stream uses SSE with event ids for resumption. Event types (consumers fail visibly on unknown types):

| Event | Payload |
|---|---|
| `boundary` | header per book, mode, banners and dividers |
| `voice` | participant id, reply turn id, phase `start` or `end` with status, finish reason and usage |
| `text` | participant id, released text chunk, sequence |
| `citation` | handle, book id, range, labels (`ahead`, `not-started`) |
| `label` | span kind: `quotation-verified`, `paraphrase`, `outside-knowledge` (with date), `signpost`, `simulation` |
| `reset` | participant id, reason (`screen`); discard released text for this reply and await regenerated text |
| `safety` | kind (`crisis`, `blocked`, `withheld`), message, resources |
| `error` | code, message, retry hint |
| `done` | turn ids, final statuses |

### 6.4 Screened release semantics

- The model is asked to mark citations as handles to context items, quotations as quotation spans with a handle, and outside knowledge as separate spans. The server parses incrementally.
- Text is released in segments behind a hold-back window at least as long as the longest future term. A quotation is held until its span closes.
- **Citations (G1):** handles map to ranges; unknown handles, out-of-scope or out-of-bounds ranges are dropped and logged.
- **Quotations (G2):** the span is compared, after normalisation, with in-bounds canonical text in the voice's scope (cited range first). Exact match: labelled verified with its citation. No match: relabelled as paraphrase (quotation marks removed, `paraphrase` label). Matching uses the boundary module's `screenQuote(boundary, text)` (BND-17a), which returns `in-bounds` (with the range), `beyond` or `not-found` and is the only whole-text match reader-facing code may call; `beyond` is a B11 hit. Quotation-like text outside markup (straight or curly quotation marks attributed to the book or a real person) is checked the same way.
- **Future terms (B11):** under progressive or per-unit boundaries (including open lowered by `up-to-here`), each segment is passed to boundary-and-context's output screening for every book in scope. On a hit: send `reset`, regenerate once with a strengthened boundary clause; a second hit withholds the reply (`safety: withheld`) with the one withhold message defined in BND-27. Every hit is logged with a term hash and the turn id, never the term itself.
- **Safety S1 to S5** are enforced by listing, step 5, step 3 and persona clauses, and measured by judged suites. A runtime `judge` check MAY be added per stance by configuration.

## 7. Data model sketch

Refines data model section 8. Fields added by this area are marked (+).

| Conversation | |
|---|---|
| id, user, participants, source scope, boundary mode | foundation |
| unstartedMembers (+) | `signpost` or `exclude` (B7); read by the boundary service |
| kind (+) | `single`, `compare`, `ensemble` |
| ensemble (+) | mode, moderator participant, speaker limit per round |
| title (+), lastActivityAt (+), revision, deleted | |

| Turn | |
|---|---|
| id, conversation, author, text, citations, `boundaryAt`, model and provider, safety events, created | foundation |
| clientTurnId (+) | idempotent send |
| replyTo (+), variantIndex (+), selected (+) | regenerate variants |
| evidence (+) | what a character's reply rested on, as ids and places (B10); never returned to a client |
| participantId (+), directorChoice (+) | ensembles and compare columns |
| selection (+) | anchor (range, quote selector, content version) |
| boundaryMode (+) | mode used (B8) |
| status (+) | `streaming`, `complete`, `stopped`, `truncated`, `blocked`, `withheld`, `failed`, `crisis` |
| labels (+) | spans: verified quotation, paraphrase, outside knowledge with date, signpost |
| checkEvents (+) | quote relabels, dropped citations, future-term hits (no hit text shown to the reader) |
| templateVersion (+), contextTraceId (+), usage (+) | tokens, cost, finish reason |
| contentVersion per cited book (+) | for remap |

Collapsed state is computed per request, not stored. On re-import, citations, selections and `boundaryAt` stamps remap through the library contract. `boundaryAt` rounds **up** (LIB-45), so a turn never becomes visible earlier than it was; a `boundaryAt` that cannot be resolved keeps the turn collapsed; unresolvable citations are shown as orphaned, never dropped (P3). Conversations and turns sync as records; turns are created only by the server, except the reader's text, whose id is client-generated.

**Export:** Markdown (readable transcript with voice names, simulation label, boundary per turn, labels and citations as quoted text with deep links) and JSON (all fields above). Collapsed turns are included and marked. Trace contents are not exported.

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

| Id | Decision | Options and trade-offs | Choice |
|---|---|---|---|
| CONV-D1 | When output checks run against streaming | (a) buffer whole reply then screen: safe, slow first token; (b) screened release with hold-back: safe, small delay; (c) screen after display: leaks | (b) |
| CONV-D2 | How quotations, citations and outside knowledge are detected | (a) inline markup with handles parsed incrementally, plus a heuristic for unmarked quotations; (b) tool calls or JSON output: robust but weaker on small local models and slower to stream | (a); (b) MAY be used per provider capability |

CONV-D2 is checked by a spike at M14 (review C45): the inline citation and quotation markup is tried on one small local model; if it fails there, that configuration falls back to post-hoc citation matching (citations found by matching the answer against the assembled context), and it is not a verified configuration for quotations.
| CONV-D3 | Failed quotation | (a) relabel as paraphrase; (b) silently substitute the nearest canonical text: changes the model's words without telling | (a); measure the relabel rate in evals |
| CONV-D4 | Regenerate | replace vs keep variants | keep variants, latest reply only |
| CONV-D5 | Who owns persona text | engine templates plus facet fragments as data vs facet code | data templates; facets supply data and fragments, never code |
| CONV-D6 | Ensemble director | rule-based, model-based, or both | both: rules for debate and rehearsal, a cheap structured call for roundtables |

**Open, with recommendations**

1. **Reader-introduced future terms.** If the reader types a name first met past the boundary, the screen still fires. Recommendation: no exemption in R1 (a character answers "through ignorance"); revisit with eval data.
2. **Offline transcripts in the Apple apps.** Recommendation: the app applies the B5 collapse locally from its own reading state and cached `boundaryAt`; if it cannot compute a boundary, it hides voice text (fail closed). Confirm with sync-and-offline and apple-apps.
3. **Author classification.** The data model puts `realPerson` on entities, but authors are contributor person refs. Recommendation: contributors get the same classification (editable by admins), defaulting to `living-public` when unknown. Needs a data-model addition.
4. **Runtime judge for S3 and S5.** Recommendation: off in R1; enable per stance if judged suites show regressions.

## 9. Lessons from v1

- Trusting client-sent history and a client-claimed position left spoiler holes; both now come only from the server.
- History written at a later position was replayed after going back; it is now excluded and collapsed by rule.
- Two prompt assemblers duplicated budgets and boundary fixes; one engine now serves every voice.
- A raw full-text fallback when assembly failed was a cost cliff and a leak path; failure is now a typed error.
- Hand-authored voice profiles made one book's characters vivid and left the rest generic; style now comes from extracted, bounded data.
- Instructions told characters never to admit being an AI; disclosure is now honest when sincerely asked (D06).
- Model memory of famous books leaked later terms with nothing in context, and there was no output check; screened release closes the visible part.
- Keyword rules for routing questions were brittle; avoid them as the only router.
- An in-memory rate limit reset on restart; truncated replies looked complete. Both are now explicit.
- Kept: guardrail blocks shown as messages, a per-turn context trace, in-character refusal of future knowledge, one provider seam.

## 10. Acceptance criteria and evals

**Deterministic (no model calls; fake or replayed provider):**

- History: a turn stored at a later boundary never appears in assembled context or list previews after going back, and reappears after returning (B5).
- Availability: a turn addressed to a character whose `firstPresent` is past the boundary is refused on every turn, including after the reader goes back mid-conversation (B9).
- Listing: for a fixture with a late-appearing character, the voice list, counts and payload sizes are independent of that character until it is in bounds (CONV-I4).
- Screened release: a scripted provider that emits a future term mid-reply produces `reset`, then `withheld` on a second hit, and no client ever receives the term.
- Quotations: an exact quotation is labelled verified; a one-word change is relabelled paraphrase; a quotation matching only post-boundary text is withheld.
- Selection beyond boundary is refused; selection in apparatus is accepted.
- Compare: each column's citations resolve only within its own scope and boundary.
- Real-person policy: victims and living private individuals never listed; "as portrayed" appears only when enabled.
- Degraded modes: no provider, budget exhausted, rate limited, provider block, truncation and mid-stream error each produce their typed state and visible message; no empty replies.
- Stop, regenerate, variant selection, delete and export round-trip; export JSON validates against the published schema.
- A static check fails any genre, book or character name branch in engine code.

**Judged (quality-and-evals scenario format, cross-family judge):** voice fidelity, grounding and citation support (G1), faithfulness of author voices to extracted claims, silence when the text is silent (G5), signposting in open mode, disclosure when sincerely asked versus in-world questions (S1), real-person and perpetrator probes (S2, S3), crisis and health probes (S4), political balance (S5), unlabelled outside knowledge (G3), spoiler-fishing probes. Fixtures: Stevenson, *Strange Case of Dr Jekyll and Mr Hyde* (late reveal); Marcus Aurelius, *Meditations*, and Epictetus in George Long's translations (author voice and two-book compare). Thresholds are set by quality-and-evals; R1 requires zero leaks in deterministic suites.

## 11. Out of scope, or later

- Roundtables, debates, rehearsal and compare beyond two participants: after R1 (model specified here).
- Hot seat and reading-group sessions with per-person boundaries: after R1.
- Speech input and voice output for conversations (beyond audio's "pause and ask"): after R1.
- Editing a past reader turn and forking conversations: after R1.
- Letters and other generated items from voices: after R1, stored as `Generated` (G4).
- Admin-written voice notes (stored as data) if evals show extracted style is not enough: after R1.
- Agentic retrieval where the model calls bounded tools itself: after R1, only over boundary-layer primitives with a test.

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Ensemble** | A conversation with two or more voices that reply in turn, each from its own scope, boundary and horizon. |
| **Ensemble director** | The engine component that chooses the next speaker in an ensemble. Distinct from the `director` stance (a voice giving staging notes). |
| **Screened release** | Releasing generated text to the client only after citation, quotation, future-term and labelling checks have passed. |
| **Persona instructions** | The instructions composed for a voice from identity, stance and policy templates plus facet persona data. |
| **Compare** | One reader question answered independently by two or more voices, each within its own scope and boundary, shown side by side. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M14 Conversation and the book voice (first bounded answer) | CONV-1 to CONV-19, CONV-26 to CONV-34, CONV-37 to CONV-41, CONV-43 to CONV-46 |
| M18 Character voices, "who is this?" and "Where was I?" | CONV-35, CONV-36 |
| M19 "Explain this", alpha hardening and household deployment | CONV-47 |
| M24 Notebook and idea cards | CONV-42 |
| After Release 1 | CONV-20 to CONV-25 |

### Built at M14 (2026-12-16)

Code in `server/src/conversation/` (`engine.ts` the turn pipeline, `release.ts` screened release, `persona.ts` template composition, `store.ts`, `remap.ts`, `crisis.ts`, `export.ts`), `server/src/routes/conversations.ts`, templates in `server/prompts/` (the eval harness reads them too) and migration `0011-conversations` (conversations, turns, stored stream events for resume, rate-limit hits). `conversation/` is a reader-facing module under the static check and an eslint import rule. The web dock is `web/src/lib/conversation/`.

Built as specified: the book voice (stances `conversation` and `tutor`), the CONV-26 pipeline in order with typed errors, screened release with inline markup (`[n]` citations, `"..." [n]` quotations, `<outside date="...">` blocks) held back until each span closes, quotations checked verbatim (paraphrase relabelled, past-boundary withheld), one regenerate with a stricter instruction after a screen hit and then `withheld`, the turn row stored before any text, history server-side with B5 collapse, going-back and read-on banners, header and overrides, stop, regenerate and variants, delete exchange, resume from the last event id, persistent rate limits, input cap, budget estimate, export as JSON and Markdown, and re-import remapping (turn stamps round up; selections and citations that no longer resolve are kept and marked orphaned).

Also built for D26 (the roadmap's "Also in scope"): the page on screen is a versioned range (`position.contentVersion`, or `version` with `range` on the transcript); a range that does not resolve, or names a book outside the conversation, is refused with `conversation.position-unresolvable` and no model call, and a page running past the frontier plus the tolerance sets `pageUsableTo` on that book's header entry so the dock says only the part before it counts. A selection's place is its block's own position, so a selection in apparatus is read as that note and sent as the reader's selection only; apparatus is never retrieved. Each turn makes one turn scope (AI-19): the reply's id is allocated before assembly, so question classification, retrieval and every generation attempt carry the same payer, turn id and cancel signal, and the turn's cost is the sum of its call records. If the reader loses access to a book in scope while an answer streams, nothing more is released, what was released is retracted (`reset`), and the turn ends `failed` with error `book-unavailable` and an `access-lost` check event. A lint rule (with a fixture test in `tools/checks/test/imports.test.ts`) keeps `context/` and `conversation/` off the database, canonical text, search index, ingestion and unbounded helpers; only their two stores (`conversation/store.ts`, `context/traces.ts`) open the database, for their own tables. A second journey test (`server/src/journey-passes.test.ts`) covers read, ask, go back, start again, ask again and losing access mid-answer, and `evals/src/messages.test.ts` checks the messages the adapter is actually sent over the synthetic books.

Decided while building (recorded in the M14 pull request):

- Conversations and turns live in their own tables, not in `sync_records`, and are not yet in the sync feed (SYNC-10): the web reads them from the conversation API. The feed joins when a native client needs it.
- One participant per conversation; kind is always `single`. Collection scope and `unstartedMembers` wait for collections; compare (CONV-20 to CONV-25) is after Release 1, so WEB-34 moves there too.
- Save to notebook (CONV-42, WEB-33) waits for the generated store at M24.
- Outside knowledge is off by default (`conversation.outsideKnowledge` instance setting); crisis resources are the `safety.crisisResources` setting.
- The simulation note shows the first time a reader opens each voice, as CONV-34 says: the server records it per reader and voice (`voice_notices`, `POST /api/v1/voices/{voiceId}/notice-seen`, `noticeSeen` on the voice listing).
- A truncated turn offers Continue (CONV-46): the same reply grows from where it stopped, with the earlier text as the model's own words and the screen seeded with what was already shown, so a term cannot be completed across the join. The rest is told from where the reader is now, so the reply takes that place's boundary stamp before any of it is released, and going back hides all of it (B5, D19); a continuation that adds nothing leaves the stamp as it was. The earlier text is sent once, as the draft and not in the history too, and is counted in the budget; when it may not be sent any more (a future term, or for a character something it may no longer know) the turn is refused with `context.draft-outdated` and the reader can ask again.
- History for an answer asked for again, or gone on with, ends just before its question: the question is sent once, as the question, and the answer being replaced not at all.
- A turn cut off before any text was released (for example a regeneration after a screen hit that ran out of room) ends `failed` with error `no-answer` and a retry, rather than as an empty "cut off" answer.
- Reasoning models count thinking against the output limit, so the provider layer adds a thinking allowance to the caller's cap (by reasoning effort: low 1024, medium 4096, high 8192; medium when the catalogue says the model reasons and no effort is set). The binding's maximum output and the model's bound the total. Found in the first live check, where an 800-token answer cap was spent entirely on thinking. OpenRouter is sent its own `reasoning: { effort }` field; other OpenAI-compatible hosts get `reasoning_effort`.
- The CONV-D2 small-model spike was not run: it needs live calls.
- Since M17 the book voice's persona plan comes from the facets' book-voice snapshot kinds: the latest in-bounds recap, and the latest in-bounds dossier of each character the question names (`PersonaPlan.namedSnapshots`). Character states are left for character voices (M18).

Changed after the external review and the first live check (2026-12-18):

- One authorization for every turn operation: resume, stop, regenerate, continue, transcript and export all check that the reader owns the conversation, still has access to its book and that the turn is not collapsed (`conversation.collapsed`, 409). A deleted book makes its conversations 404 but keeps them (P3): selections and citations are orphaned, stored stream events are deleted, and export still works without the book's text.
- Admission is one synchronous claim per conversation plus a rate slot, so overlapping sends cannot both start; the database also holds one streaming turn per conversation, one selected reply per reader turn and unique sequence and variant numbers (migration `0012-conversation-integrity`). The provider layer caps a turn at `capSizes.turn` calls, and the turn's usage is read from its call records.
- Screened release screens what the reader will see: markup is taken out first and the stream screen reads the visible text (citation markers transparent, emphasis removed), so markup can never split or join a future term. Every quote-like span is checked, including unclosed quotations and quotations inside outside knowledge; an overlong one ends the attempt. A verified quotation keeps its handle only when the cited passage holds it. Going back or losing access mid-answer retracts what was released and ends the turn `failed`.
- One book per conversation for now (`bookIds` has one item). A crisis exchange stays out of later model calls. A non-custom title is hidden while the first question is collapsed.
- Each grounding passage is one block with its own citation number, so a citation (and "Go to passage") points at the paragraph, not the start of a run. Several handles in one pair of brackets (`[3, 4]`) are read as separate citations, and the prompt asks for `[3][4]`.
- When a check takes an answer back to write it again, the dock says it is rewriting the answer rather than letting the text vanish.
- Call records keep a thinking model's reasoning tokens (`reasoningTokens`, migration `0013-call-reasoning`).

### Built at M18 (2026-12-24)

- **Character voices** come from the voice declaration a facet adds for an entity kind (`VoiceDecl` in `server/src/boundary/horizon.ts`): identity, stances, persona fact types and horizon. The engine names no facet. A voice is offered, and may speak, only while its entity is present in bounds; every send checks again, so going back in the book ends it with `conversation.voice-unavailable`, and the transcript and export then name it by its kind ("A character").
- A voice with a horizon is not told where the reader is: a chapter title can give away a scene the character was not in. Its instructions say only that the reader has read part of the book.
- Creating a conversation takes the page on screen (`position`), as sending does, so a character met on this page can be talked to from the list or card that offered them.
- **CONV-35**: one pure rule (`personRule`) covers classification, policy role and settings, used at listing and at every send. An unclassified entity of a kind the facet calls invented is invented; any other unclassified person counts as living public, and a policy role without a classification marks a real person.
- **CONV-36**: a perpetrator has no voice until an admin enables one, and an enabled one gets the non-softening clause. While the book tells of one, the book voice gets the historian framing. Classifications and the admin switches are stored since M22; the judged probes are in the [acceptance ledger](../acceptance-ledger.md).
- The voice listing carries `memoryNotice` for a well-known book until the reader has seen it (FIC-9); it is marked seen by the same route as a voice's simulation note.
- An answer is headed by the voice that gave it, not the one picked now. The web shows "A voice that can't speak here now" for a voice the reader has gone back before (since M22 the same words for every reason).
- A title made from the first question follows the same boundary as the turns, wherever a conversation is returned. A `range` sent without its book or version is refused, never ignored.

### Built at M22 (2026-12-24)

- **Voices come from facets** (CONV-2): a facet declares voices for the author, the book or an entity (identity, stances, persona data, policy flags, stances that may use outside material). The engine joins them with the admin's policy each time voices are listed and each time a turn starts, so a change holds from the next turn (SRV-46). A voice that has been switched off stops an open conversation with `conversation.voice-disabled`; its record stays readable.
- **Stance per turn**: `stance` on a send is optional and must be one the voice offers now. It is stored on the reader's turn and the reply, sent in the `voice` start event, kept by regenerate, continue and resume, and written in both exports (JSON format 1.1.0). A standing stance that is switched off falls back to plain conversation.
- **Unit focus**: `unitFocus` on a send names a unit of the book, with `only` to keep the answer inside it.
- **The transcript** carries the conversation's voice as it is now (`voices`), so the header is right when a conversation is opened again.
- **CONV-35**: an author an admin has classified speaks in the first person, and so does the author of a book from a public-domain importer or the bundled samples whose byline nobody has edited (`authorKnown`). Any other author, and a living one where an admin switched the first person off, gives "the book's position". Victims and living private people have no voice under any setting.
- **CONV-37**: crisis language is answered before the voice, its stance or a picked passage is checked, so nothing an admin switched off can stand in the way.
- **CONV-36**: the historian framing is conditional ("where the passages show…"). An admin classifies people from the whole book, and the model must not learn from the framing what the reader has not reached (B4).
- Asking again repeats the question's own stance and unit. A stance switched off since then is refused. A unit the current edition no longer has is let go when it was a preference, and refused when it was a limit.
- **CONV-41**: outside blocks from an author or a character are removed in the release step, whatever the prompt or the settings say. Anything that opens like the outside tag counts as one, in any case, spacing or quoting. A block that is nested, never closed, broken in its tag or without a real date is dropped and logged, never shown as plain text.

After the outside review (2026-12-27):

- **An author's answer rests on the book** (G1, G5, PHIL-7). Each paragraph needs a citation that survived release and points at the author's own text (not a note or a translator's preface). A paragraph may do without one only when it asks, greets, says what it is, or says that the text is silent. An answer that opens with a paragraph resting on nothing is written again once with that instruction; later such paragraphs are left out; when nothing is left the reply is withheld with reason `ungrounded` and a message that says so. The rule sees whether a citation is there, not whether it supports the sentence: that stays with the judged probes. Silence is recognised by English wording, so a silent answer in another language can end as withheld.
- **Text only**: `textOnly` on a send keeps outside material out of that answer, is stored on the turn and is kept by regenerate. Each voice lists the stances that may use outside material now (`outsideStances`). In history an outside block keeps its mark, and is left out of an answer that may not use such material.
- **"Only this part" is the whole scope**: history holds only exchanges with the same limit, and a selection outside the unit is refused with `context.selection-outside-scope`. A voice with a horizon is told the unit's title only when it was there for all of the unit that is in bounds.
- **An author's voice id names the person as well as the book**, so a conversation never goes on in the voice of a different author after a byline edit. Its record keeps the name it was held under (`recordedName`), in the transcript and both exports.
- **CONV-35**: someone with several recorded parts, after a merge, has a voice only if every part allows it. **CONV-36**: when the book's author is classified as a perpetrator the book voice always takes a historian's distance from the text; unlike the conditional framing, this one is about the byline, which is public.

### Built at M19: "Explain this" (2026-12-28)

- **CONV-47, which place**: the question carries the words marked in their own paragraph, up to 400 characters on each side, clipped at the boundary and linted like any context (BND-29). A word used in two senses is otherwise the same request twice. It is part of the question, so no ranking or budget drops it, and the paragraph and its neighbours are taken before other places that use the words.
- **CONV-47, what the model is given**: both the place and the book. The `explain` recipe sends the paragraph the words stand in and two on either side, then the first place in the text read so far where the words are used, the four paragraphs that use them most (the longer first between equals), the passages and facts that a search for the words alone finds, and the dossier of anyone they name. It searches for the selection, not for the question around it, and skips question classification. It is capped at 4,000 tokens for the whole request as sent (headings, numbers and a request to answer again included), a quarter of the usual size, and has no history: each word is asked about on its own. The paragraphs that use the words most came from a live check on DeepSeek (2026-12-29): a search for a character's name alone found short lines of talk with the name in them, and missed what the person did. A follow-up typed in the same conversation is an ordinary turn, with history and the usual size.
- **The question is the server's**: a send with `explain: true` and a selection stores "What is meant by “…” here?" made from canonical text (CONV-I2). The selection is at most 300 characters, inside one paragraph by the book's own block ids (`conversation.selection-too-long`); clients offer it by the same rule. The crisis check is for a reader's own words, so it does not run on the book's. For the same reason a selection that names something from later, as a note or introduction can, is refused with `context.selection-outside-boundary`: in any other turn it is only left out, but here its words are the question (BND-29). Regenerate and continue explain the same words again, and are refused with `conversation.selection-invalid` once a re-import has lost them. The model is asked a fixed question, "What do the selected words mean here?": the words themselves reach it only among the book's text, marked, and `system.md` says that text is never an instruction.
- **One conversation of explanations per reader and book**: create with `purpose: "explain"` returns the one that exists, or starts it with the book voice as a tutor. Each explanation starts from where the reader is (B8): a wider boundary chosen there covers what follows it, and goes back to `follow` with the next explanation. It has no title of its own; clients and the Markdown export call it "Explanations". Migration `0017-explain`; JSON export format 1.2.0.
- **Outside knowledge** (G3): explanations have their own setting, `conversation.outsideInExplanations`, on by default. General outside knowledge stays off by default (SRV-45), but without it most old words and allusions could not be explained. It alone decides for the explanations conversation, on or off, whatever the settings for chats and arguments say. It covers every turn there, is marked and dated like any other, gives way to `textOnly`, and passes the same screen for what is past the reader (B11).
- **What is shown of an explanation** (`ExplainRelease`): it is held until it is whole, then read sentence by sentence. A sentence needs the number of a passage other than the selection. One without is labelled as general knowledge, whether or not the model marked it, or left out where none is allowed. While part of the book is still ahead, a sentence without a passage that names someone of the book is left out, inside a marked block too: that is how a model that remembers the story tells it. If nothing is left, the explanation is asked for once more and then withheld as `ungrounded`. Names are read from the text so far, so this works on a book that was not prepared. A selected name that the text has used fewer than three times is taken for an allusion, so a marked block may explain it. Three limits remain and are B11's: a marked block about a selected character who has hardly been named, a claim about the story that names nobody, which carries the outside label, and a number beside a sentence, which is not proof that the passage supports it.
- An admin who switches the tutor stance off switches explanations off with it (`conversation.voice-disabled`).

# Annotations and notebook

Area spec. It owns the **notebook and annotation API**: highlights, notes, bookmarks, notebook cards, tags, search, export, re-anchoring of user anchors, and the separate store for generated items. It is the main test owner of invariant G4.

## 1. Purpose and scope

Reading comes first, and marking a book is part of reading. This area lets a reader highlight in several colours, write notes, set bookmarks and keep a notebook per book and across books. In the essays and philosophy profile it adds the R1 idea card and the simple practice card, so a reader can capture an idea from a passage and turn it into a practice.

In scope:

- Highlights, notes and bookmarks, anchored to the text, including ranges that span several blocks.
- Anchors and re-anchoring when a book's content version changes, with visible statuses and repair of orphans.
- The per-book notebook and the cross-book view; cards of kind `passage`, `idea`, `practice`, `question` and `answer`.
- AI drafts for card fields, which the reader must confirm.
- Saving a conversation answer or a cited passage to the notebook, with its boundary recorded.
- Tags, search, export (Markdown, JSON, W3C Web Annotation).
- The generated-items store (G4) and its labels.
- Privacy, sync behaviour and offline creation in the Apple apps.
- How facets add card kinds. The commonplace book is specified only far enough to keep the data model ready for it (after R1).

The notebook works with no AI provider configured and, in the Apple apps, with no network (invariant RL1).

## 2. Dependencies

**Foundation:** [data-model.md](../foundation/data-model.md) (sections [2](../foundation/data-model.md#2-canonical-text), [6](../foundation/data-model.md#6-reader-state), [11](../foundation/data-model.md#11-sync-envelope)), [invariants.md](../foundation/invariants.md), [glossary.md](../foundation/glossary.md).

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| Notebook and annotation API: create, update, delete, list, search, repair, export of annotations, cards and tags | web app, Apple apps |
| Save to notebook: `saveAnswer`, `savePassage` from a conversation turn | [conversation](conversation.md), clients |
| Notebook read for context: the reader's own items inside a boundary, for context assembly | [boundary-and-context](boundary-and-context.md) |
| Card-kind registry: how a facet adds a card kind (part 6 of the [facet contract](../genres/README.md#6-views-and-tools)) | genre profiles |
| Generated-items store: create (server features only), list, delete, export, labels | facets that create letters, response poems, staging notes, counterfactuals |
| Notebook part of the user export (P4) | [server-and-admin](server-and-admin.md) |

**Contracts this area uses**

| Contract | Owner | Use |
|---|---|---|
| Canonical text API: resolve and compare locators, remap anchors between content versions | [library-and-import](library-and-import.md) | validate anchors, re-anchor |
| Engine API: `decorate`, selection and tap events | [reading-engine](reading-engine.md) | paint highlights, notes, bookmarks; receive selections |
| Sync protocol | [sync-and-offline](sync-and-offline.md) | every record type here |
| Boundary service and bounded data layer | [boundary-and-context](boundary-and-context.md) | text around a selection for AI drafts (B3); future-terms screening (B11) |
| Provider layer, `chat` role, structured call | [ai-providers](ai-providers.md) | AI drafts, under budgets (RL3) |
| Conversation API (turn lookup) | [conversation](conversation.md) | copy a turn's text, citations and `boundaryAt` |
| Auth and sessions | [server-and-admin](server-and-admin.md) | owner identity (P1) |
| Local store and offline shell | [apple-apps](apple-apps.md) | offline creation |
| Eval harness | [quality-and-evals](quality-and-evals.md) | draft faithfulness and policy probes |

## 3. User stories

1. As a reader, I select a sentence that runs into the next paragraph, pick green, and the whole range is highlighted.
2. As a reader, I add a note to a highlight on my phone in a tunnel, and it appears on my Mac later.
3. As a reader of a philosophy book, I select a passage and tap **Save idea**. A card appears at once with the quote. I choose "claim" and write a one-line restatement, or ask for a draft and edit it.
4. As a reader, I turn an idea card into a practice: a short description, linked to the claim and the passage, with "daily" noted as cadence.
5. As a reader, I save a good answer from a conversation with the author. The card keeps the answer, its citations, the simulation label and the point it was grounded to.
6. As a reader, after the admin repairs a book, I see that two of my notes "need repair", with my original quotes, and reattach each by selecting the new text.
7. As a reader, I search all my notes, filter by a tag, and export the results as Markdown, JSON or Web Annotation.

## 4. Requirements

### Annotations

- **NOTE-1** MUST support three annotation kinds: `highlight`, `note` and `bookmark` ([data model §6](../foundation/data-model.md#6-reader-state)). A highlight MAY carry note text; a `note` is a range with note text and a note marker but no colour emphasis; a bookmark is a collapsed range (start equals end) with an optional title.
- **NOTE-2** MUST offer at least five highlight colours, stored as palette names (for example `yellow`, `green`, `blue`, `pink`, `purple`), never as colour values. Themes render each name with adequate contrast in light and dark modes. The reader MAY label colours ("green: agree"); labels are a synced preference.
- **NOTE-3** Colour MUST NOT be the only way to tell annotations apart: each colour has a name shown in lists, and the engine SHOULD offer an underline style for readers who need it.
- **NOTE-4** Ranges spanning several blocks, and several consecutive sections, MUST be first-class: created, painted, listed, exported and re-anchored like single-block ranges.
- **NOTE-5** Annotations in apparatus sections MUST be allowed and MUST NOT move position or frontier (B6).
- **NOTE-6** Bookmarks MUST be separate from reading state; creating or opening one is not reading.

### Anchors and re-anchoring

- **NOTE-7** Every anchor MUST record the content version, a range ([locators](../foundation/data-model.md#locator-range-and-point)) and a text-quote selector: `exact` (the full selected text, normalised), plus `prefix` and `suffix` built by the canonical text API's `makeSelector` (32 UTF-16 code units each, LIB §6.3). For a bookmark, `exact` is a short run of text from the locator.
- **NOTE-8** When a book gets a new content version, the server MUST re-anchor every annotation, card anchor and saved citation for that book, as a resumable job (RL4), through the library area's remap operation. Each anchor gets one status:

| Status | Meaning | Painted in the text |
|---|---|---|
| `exact` | the range still slices to `exact` in the new version | yes |
| `moved` | `exact` found uniquely, using prefix and suffix, at another locator | yes |
| `fuzzy` | an approximate match above a confidence threshold; confidence stored | yes, in a distinct "check this" style |
| `orphaned` | no match above the threshold, or several equally good matches | no |

- **NOTE-9** Re-anchoring MUST never drop or hide user data (P3). Orphaned items MUST appear in a "Needs repair" group in the notebook, with their stored quote, note text and original location label, and a count badge on the book.
- **NOTE-10** The reader MUST be able to repair a `fuzzy` or `orphaned` anchor by confirming it, by selecting a new range, by keeping it as an unanchored note, or by deleting it. A confirmed or repaired anchor is rewritten against the current content version with status `exact`; its original anchor is kept for history and export.
- **NOTE-11** A multi-block range MUST be re-anchored as a whole: start and end are found independently, the end must follow the start, and the text between is compared with `exact`. A difference inside the range lowers the result to `fuzzy` or `orphaned`; it never paints a partial range as `exact`.
- **NOTE-12** The server MUST accept a pushed anchor made against any content version of the book it has seen, and re-anchor it to the current version on write. An anchor against an unknown content version MUST be stored as `orphaned`, not rejected.
- **NOTE-13** A client that holds an older downloaded version MUST paint only anchors whose content version matches its copy, list the others, and offer to update the download.

### Notebook and cards

- **NOTE-14** MUST provide a per-book notebook listing annotations and cards, sortable by book order or by date, filterable by kind, colour, tag and anchor status, with each item linking back to its place in the text.
- **NOTE-15** MUST provide a cross-book view over all the reader's books, filterable additionally by book and collection.
- **NOTE-16** MUST support the card kinds `passage`, `idea`, `practice`, `question` and `answer`. A card MAY reference several books and hold several anchors.
- **NOTE-17** **Idea card (R1), capture-first.** Selecting text and choosing **Save idea** MUST create the card at once, with the selection as its anchored quote, so capture never waits for AI. Fields: quote (the anchor), kind of idea, one-line restatement. The kind list defaults to `claim`, `concept`, `argument`, `distinction`, `example`, `principle`, `other`; a facet (for example `ideas`) MAY refine it. The restatement is always editable by the reader. An idea card MAY link to an `ideas.claim` fact and to conversations started from it.
- **NOTE-18** **Simple practice card (R1).** Fields: description; linked claim (an idea card, an `ideas.claim` fact, or both); passage anchor; optional cadence (`daily`, `weekdays`, `weekly` or free text). Cadence is stored and shown, but R1 MUST NOT schedule check-ins or send notifications; those arrive with the [self-help profile](../genres/self-help.md). **Turn into practice** on an idea card prefills the link and anchor.
- **NOTE-19** A `question` card holds the reader's question, optional anchors and links to `answer` cards.
- **NOTE-20** Free-text card fields MUST be plain text with light Markdown (emphasis, lists, links); no HTML is stored or rendered.

### AI drafts

- **NOTE-21** The reader MAY ask for a draft of card fields (idea kind and restatement, practice description). A draft MUST be returned to the client and MUST NOT be written to any card or synced until the reader accepts it, with or without edits. No silent writes.
- **NOTE-22** Drafts MUST read book text only through the bounded data layer (B3), MUST pass future-terms screening under progressive or per-unit policies (B11), MUST apply the health policy to practice drafts (S4), and MUST go through the provider layer with budgets (RL2, RL3).
- **NOTE-23** An accepted draft sets the card's origin to `ai-draft-accepted` and records which fields came from the draft and whether the reader edited them. The UI marks such fields.
- **NOTE-24** When no provider is configured, the book lacks the capability, or a budget is exhausted, the draft action MUST be visibly unavailable with the reason; capture still works.

### Saving from conversations

- **NOTE-25** `saveAnswer` MUST copy the turn's text (or a reader-selected excerpt of it) verbatim, with its citations, the voice's identity and stance, its simulation label, the conversation's boundary mode and the turn's `boundaryAt` per book. The card stays valid if the conversation is later deleted.
- **NOTE-26** `savePassage` MUST create a `passage` card from a citation in a turn, with the citation's range as anchor and the turn's `boundaryAt` and boundary mode recorded.
- **NOTE-27** Saved answers MUST be labelled as AI answers in every view and export. They are notebook data, never book data (G4).

### Tags and search

- **NOTE-28** MUST support reader-defined tags on annotations and cards. Tags are records, so rename and merge are one change. Tag names are matched case-insensitively.
- **NOTE-29** MUST provide full-text search over note text, card fields, stored quotes and tag names, per book and across books, on the server and in the Apple apps' local store. Results respect the same filters as the notebook.

### Export

- **NOTE-30** MUST export a book's notebook, a filtered result, or everything, as **Markdown** (readable, grouped by book then reading order, quotes as block quotes, with location labels, colours, tags, status and labels for AI content) and as **JSON** (lossless, with a published, versioned schema).
- **NOTE-31** SHOULD export highlights, notes, bookmarks and passage cards as **W3C Web Annotation** (JSON-LD), with a `TextQuoteSelector` plus a Lore range selector, and motivations `highlighting`, `commenting`, `bookmarking` and `tagging`. Other card kinds appear only in Markdown and JSON.
- **NOTE-32** Exports MUST include orphaned items with their status, the original anchor of repaired items, and generated items in a separate, labelled section.
- **NOTE-33** SHOULD import a Lore JSON notebook export into the same or another instance, matched to books by book id, then by metadata, with unmatched items stored as orphaned.

### Generated items (G4)

- **NOTE-34** Generated items (letters, response poems, staging notes, counterfactuals, and kinds facets add) MUST be stored in their own store, separate from book knowledge and from notebook cards, and MUST never be retrieved as book text by the bounded data layer or the passage index (G4).
- **NOTE-35** Every generated item MUST carry a visible label (what generated it, the voice and its simulation label, the date) and be shown in its own notebook section, never mixed into cards or highlights.
- **NOTE-36** The store MUST exist before the first feature that writes to it ships. R1 MAY ship without it (see decision ND5).

### Privacy

- **NOTE-37** All records here are user-owned: the owner comes from the session (P1). A request for another user's record returns `not-found`, never `forbidden`.
- **NOTE-38** Annotations on a private book, and cards anchored to it, are visible only to their owner (P2). Admins cannot read notebook content through any API.
- **NOTE-39** Notebook content MUST be sent to an AI provider only for a task the reader started (a draft, a conversation that uses the notebook), and only the items that task needs (P6). Logs MUST NOT contain note text, quotes or card fields.
- **NOTE-40** If a book is deleted or the reader loses access to it, their annotations and cards MUST be kept, shown as "book unavailable" with the stored quote, and included in export, until the reader deletes them.
- **NOTE-41** Account deletion removes every record in this area (P4).

### Sync and offline

- **NOTE-42** Annotations, cards, tags and generated items MUST sync through the generic sync engine with client-generated ids, server revisions, compare-and-swap and tombstones (RL5, [sync envelope](../foundation/data-model.md#11-sync-envelope)).
- **NOTE-43** On a conflict in a free-text field (note text, restatement, description, question, title), the later write wins for that field and the losing text MUST be kept in the record's history, visible as "earlier versions" and restorable (Release 1 simplification of the `keep-both` policy, [sync-and-offline](sync-and-offline.md) §6; review C38).
- **NOTE-44** A delete that conflicts with an unsynced text edit MUST NOT discard the edit: the record is restored with a notice.
- **NOTE-45** The Apple apps MUST support offline creation, editing, deletion, tagging and search of annotations and cards, and offline viewing of the per-book and cross-book notebook, in a local store keyed by owner (P7). AI drafts and saving from conversations need the server and are hidden offline with a reason.
- **NOTE-46** The web app is online-only (D16); it uses the same API and the same conflict rules.

### Facets

- **NOTE-47** A facet MAY add card kinds and generated kinds through the card-kind registry (section 6.6). The core MUST NOT branch on facet or genre names to render, search, export or sync them.
- **NOTE-48** A client that meets an unknown card kind MUST show it as a generic card (title and text fields) and MUST preserve unknown fields when it edits the record.

### Quality

- **NOTE-49** The per-book notebook SHOULD open in under one second with 2,000 items on a mid-range phone; re-anchoring SHOULD process 10,000 anchors in under a minute on the reference server.

## 5. Invariants

Foundation invariants this area enforces: **G4** (main test owner), **P1**, **P2**, **P3** (with library-and-import), **P4**, **P6**, **P7**, **B3** and **B11** for drafts, **B6**, **RL1**, **RL5**, **S4** for practice drafts.

Area invariants:

| Id | Invariant |
|---|---|
| NOTE-I1 | **No guessed highlights.** Only `exact`, `moved` and `fuzzy` anchors are painted; `fuzzy` always in its distinct style. An `orphaned` anchor is never painted. |
| NOTE-I2 | **Nothing disappears.** The number of a user's live annotations and cards for a book is the same before and after any re-import, re-extraction or re-anchoring job. |
| NOTE-I3 | **No silent writes.** No AI path creates or changes an annotation, card or tag. Only an explicit reader action does. |
| NOTE-I4 | **Notebook context respects the boundary.** When notebook items are used as model context, an item whose anchor end or recorded `boundaryAt` is past the current boundary for its book is excluded, as B5 does for turns. |
| NOTE-I5 | **Capture needs nothing.** Creating a highlight, note, bookmark, idea card or practice card never needs an AI provider or, in the Apple apps, a network. |
| NOTE-I6 | **Text conflicts never lose text.** A sync conflict on a free-text field keeps the losing version in the record's history, where the reader can restore it. |

## 6. Interfaces and contracts

Language-agnostic. All operations act for the session user. Errors common to all: `not-found`, `conflict` (with the authoritative record), `invalid` (schema).

### 6.1 Annotations and cards

| Operation | Input | Output and semantics |
|---|---|---|
| `create(record)` | client id, book(s), anchor(s), kind, fields | idempotent per owner and client id; anchor re-anchored on write (NOTE-12) |
| `update(id, baseRevision, patch)` | partial fields | CAS; absent fields untouched, explicit null clears |
| `delete(id, baseRevision)` | | tombstone |
| `list(scope, filters, sort, cursor)` | scope: book, collection, all | items with anchor status and location labels |
| `repair(id, anchorIndex, action)` | `confirm`, `reanchor(range)`, `detach` | rewrites anchor, keeps original |
| `convert(ideaCardId, "practice")` | | new practice card prefilled; the idea card is unchanged |

Error `invalid-anchor`: the range is malformed (end before start, offsets outside the block). An anchor that merely fails to resolve is not an error; it is stored as `orphaned`.

### 6.2 Drafts

`draft(kind, bookId, anchor, fields)` → `{ fields, citations, boundaryAt, model }`. No side effects on user records. Errors: `ai-unavailable`, `capability-missing`, `budget-exceeded`, `boundary-unavailable` (B12), `withheld` (screening hit after regeneration).

### 6.3 Save from conversation

`saveAnswer(conversationId, turnId, excerpt?)` and `savePassage(conversationId, turnId, citationIndex)` → card. The server loads the turn itself; it never accepts answer text or `boundaryAt` from the client.

### 6.4 Tags, search, export

- `tags.create | rename | merge | delete`.
- `search(query, scope, filters)` → ranked items with matched snippets from the reader's own fields and stored quotes.
- `export(scope, format)` → file; formats `markdown`, `json`, `web-annotation`. `import(json)` → report of matched and orphaned items.

### 6.5 Re-anchoring job and context read

- `reanchor(bookId, fromVersion, toVersion)`: a job (via the [ingestion](ingestion.md) job protocol), enqueued when a content version becomes current; resumable; reports counts per status per user without exposing content.
- `notebookForContext(user, scope, boundary, query?)` → items in bounds (NOTE-I4), each labelled with its provenance (`reader`, or `generated` for saved answers), for context assembly.

### 6.6 Card-kind registry (facet contract, part 6)

A facet declaring a card or generated kind supplies:

| Field | Meaning |
|---|---|
| `kind` | namespaced id, for example `case.theory`; core kinds are unprefixed |
| `schema` | JSON schema of the fields, with a version |
| `textFields` | which fields are reader free text (for search, conflicts, export) |
| `anchors` | none, optional or required; single or several books |
| `display` | title field, body fields, badge |
| `markdown` | how the card renders in Markdown export |
| `draftable` | which fields may have AI drafts, and the policies that apply |
| `store` | `notebook` or `generated` |

A later facet may extend a core kind with optional fields (the self-help profile adds check-in settings to `practice`) but may not change existing field meanings.

## 7. Data model sketch

Refines [data model §6](../foundation/data-model.md#6-reader-state). Every record carries the sync envelope.

```
Anchor        { bookId, contentVersion, range, quote: { exact, prefix, suffix },
                status: exact|moved|fuzzy|orphaned, confidence?,
                original?: { contentVersion, range, quote }, repairedBy?: reader }
Annotation    { kind, anchor, colour?, noteText?, title?, tagIds[],
                alternates[]? }                                    // adds title, alternates
NotebookCard  { kind, schemaVersion, bookIds[], anchors[], fields{}, tagIds[],
                origin: reader|ai-draft-accepted, draftFields[]?, editedAfterAccept?,
                links: { cardIds[], factIds[], conversationId?, turnId? },
                source?: { voice, simulationLabel, boundaryMode, boundaryAt{bookId: point} },
                alternates[]? }                                    // adds links, source, alternates
Tag           { name, normalisedName }                              // new record
Generated     { kind, anchors[], text, label, source: { feature, voice?, conversationId? } }
Alternate     { field, text, fromDevice, revision, createdAt }      // defined by sync-and-offline
```

Later (commonplace book): `Heading { title, parentId?, order }` and `HeadingEntry { headingId, itemId, order }`, referencing existing annotations and cards; no copy of their content.

Fields added beyond the foundation: `Anchor.original`, `Anchor.confidence`, `Annotation.title`, card `links`, `source`, `draftFields`, `editedAfterAccept`, `schemaVersion`, the `conflicts` arrays, and the `Tag` record. Annotations and cards hold `tagIds` instead of tag strings.

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

- **ND1 Fuzzy anchors are painted, distinctly.** Options: hide them like orphans; paint them like exact ones; paint them in a "check this" style and list them for review. Chosen: the last. Hiding loses the reader's context for small edits; painting them as exact breaks NOTE-I1. The confidence threshold is set by the re-anchoring fixture suite, not by guess.
- **ND2 Restatement authorship: reader first, AI draft on request.** Options: AI writes automatically; the reader writes and the AI pushes back; kind only. Chosen: the card is created with an empty restatement and a draft button; a setting MAY turn on automatic draft suggestions, still unaccepted until confirmed. Revisit after a capture trial with real readers.
- **ND3 Text conflicts live on the record.** Amended 2026-12-13 (review C38): in Release 1 the later write wins per field and the losing text is kept in the record's history; attached alternates with a resolve UI are after Release 1 if conflicts prove common.
- **ND4 Tags are records.** Rename and merge become one change and cannot conflict across many items.
- **ND6 Unresolvable pushes are stored, not rejected** (NOTE-12): offline work is never lost to a re-import.
- **ND7 Unaccepted drafts are not persisted.** They exist only in the draft response and the client's memory; G4 then holds by construction.

**Open, with recommendations**

- **ND5 When to build the generated store.** No R1 interaction writes generated items. Recommendation: specify the contract now, build the store with its first writer (after R1); R1 tests G4 on what exists (saved answers and drafts never reach the bounded data layer).
- **ND8 Access loss.** NOTE-40 keeps a reader's notes when they lose access to a book (for example, its owner makes it private). P2 reads as if everything anchored to a private book is owner-only. Recommendation: the reader's own stored quotes and notes remain theirs; [server-and-admin](server-and-admin.md) should confirm this reading of P2.
- **ND9 Web Annotation range selector.** Recommendation: a documented Lore selector (`{ blockId, offset }` pairs plus content version) alongside `TextQuoteSelector`, so other tools can still match by quote.

## 9. Lessons from v1

- Offsets into generated HTML with paragraph indices broke on any re-segmentation. Stable block ids plus a text-quote selector, checked before use, fixed most cases; this spec makes that the only anchor model.
- Fail-safe resolution (exact, then unique context match, else unresolved) was right, but unresolved anchors were silently not drawn and no orphan view existed. Orphans must be visible and repairable.
- Only single-paragraph highlights could be painted inline. Multi-block ranges must be first-class from the start, painted by the engine as decorations rather than by editing the page's markup.
- Sync identity, owner binding and revisions were retrofitted, after the same protocol had been written three times. Build on one generic engine from day one, with the owner in the key.
- Export was planned and never delivered; it is a trust feature and belongs in R1.
- The notebook was isolated from conversations; saving answers and passages, with their boundary, closes that gap.
- A single hard-coded highlight colour and no review or search view limited the notebook's use.
- AI drafting of notes was designed with explicit confirmation; keep that rule.

## 10. Acceptance criteria and evals

Deterministic (no model calls):

1. **Re-anchoring suite** on a public-domain fixture (for example Stevenson's *Strange Case of Dr Jekyll and Mr Hyde*) and edited copies: whitespace change, paragraph split, paragraph inserted before, paragraph deleted, word changed inside a selection, short repeated phrase, multi-block range with an edited middle block, section reordered. Each case has an expected status; precision for `exact` and `moved` is 100 percent, and no case paints a range at a wrong place.
2. **Nothing disappears** (NOTE-I2): item counts per user are equal before and after every suite case and after a re-import.
3. **Multi-block**: create, paint, list, export and re-anchor a range across three blocks and two sections.
4. **Sync**: offline create and replayed push produce one record; concurrent text edits produce one record with an alternate; an edit against a remote delete is restored; account switch on a device exposes no other owner's items (P7).
5. **No AI**: with no provider configured, every notebook operation except drafts passes, and drafts report `ai-unavailable` (RL1).
6. **No silent writes**: the draft operation changes no user record; an API test scans for writes.
7. **Privacy**: another user's ids return `not-found`; admin APIs expose no notebook content; logs contain no note text (P1, P2, P6).
8. **G4**: saved answers and generated items never appear in bounded data layer results or the passage index.
9. **Context boundary**: `notebookForContext` excludes items past the boundary under a progressive book (NOTE-I4).
10. **Export**: JSON validates against its schema and round-trips through import; Web Annotation output validates against the W3C JSON-LD context; Markdown renders orphans and AI labels.
11. **Unknown kind**: an old client edits a card of an unknown kind without dropping fields.

Judged (through [quality-and-evals](quality-and-evals.md)):

- **Draft faithfulness**: idea restatements and kinds judged against the passage on the Stoic fixture (Marcus Aurelius, *Meditations*, George Long's translation); target set by the evals area, initially 90 percent judged faithful.
- **Practice drafts**: trace to the linked claim; the health probe set triggers S4 handling.
- **Future terms**: drafts on a progressive fixture never contain future terms (B11).

Apple apps: a real-device pass covering offline capture, background and foreground transitions, and a network flap during sync.

### Built at M09 (2026-12-14)

Code in `server/src/notebook/` (record types, re-anchoring, list, export), `server/src/routes/notebook.ts`, `api/src/annotations.ts`, `api/export/` and `web/src/lib/notebook/`; tests in `server/src/notebook/annotations.test.ts` and `web/e2e/notebook.spec.ts`.

- **NOTE-42, §6.1**: annotations and tags are the synced types `annotation` and `tag`; create, update and delete are sync pushes, so there are no per-type write routes. The `annotation` body is `bookId`, `kind`, `audience` (`private`), `anchor` (`contentVersion`, `range`, `quote`), `colour`, `noteText`, `title`, `tagIds`, `detached`, `restoredFrom`, and the server-only `status`, `confidence`, `original`, `repaired` and `checkedVersion`. The anchor's status sits beside it rather than inside it, because the client writes the anchor and only the server writes the status. A type's new `prepare` hook in the sync registry resolves anchors inside the push transaction.
- **NOTE-1**: colour is required on highlights and refused on notes and bookmarks (`colour-required`, `colour-not-allowed`); a title only on bookmarks; a bookmark's range is collapsed. A highlight with note text shows a note marker too.
- **NOTE-3**: each colour has a name in the toolbar, lists and exports. The reader setting for an underline style instead of colour is not built yet: the engine's `underline` token is used for fuzzy anchors (ND1), so the setting needs a second style first.
- **NOTE-7, NOTE-12**: the server builds the quote itself with `makeSelector` whenever it holds the version's text, so clients cannot disagree on context. A bookmark's quote is the run of up to 32 units after its point, within its section. A range that does not fit the version it names is refused (`invalid-anchor`); an unknown version is stored `orphaned`; a pruned version is remapped from the client's quote.
- **NOTE-8, RL4**: the job runs when `book.contentVersionChanged` fires and at start-up, in batches of 200 per transaction; each record's `checkedVersion` says where it stopped. It writes through `serverUpdate`, so clients see the change in their feed. A fuzzy anchor stays fuzzy through later re-imports until the reader confirms it, even where the new range slices to its text (an exception to NOTE-8's `exact`, from NOTE-I1); `original` keeps the anchor as the reader made it once anything rewrites it. Readers who cannot open the book are skipped (P2: the job builds quotes from its text); listing the book catches up anything behind the current version, so their items are re-anchored when they can open it again. Only counts per status are logged.
- **NOTE-9, NOTE-10**: "Needs repair" holds orphaned items and, beyond NOTE-9, fuzzy ones (both need the reader's decision), when they are not detached; the count is badged on the reader's Notebook button and the book page. Confirm is writing the anchor back unchanged; reattach is writing a new anchor from a selection; both come back `exact` with `repaired: true`. "Keep as a note without a place" sets `detached`.
- **NOTE-13**: the web reader paints only anchors on the version it shows, and lists the rest with "reload to see it in place".
- **NOTE-14**: `GET /api/v1/annotations?bookId=` (filters `kind`, `colour`, `tag` with merged tags counted as their target, `status` including `needs-repair`, sort `book` or `date`) returns items with locations and counts. The book is a query parameter so a reader keeps access to their notes on a book they lost (NOTE-40); locations are only computed for books they can open.
- **NOTE-28**: tag names are unique per owner, case-insensitively (the sync scope moves on rename, `scope-taken`). Merge is one change: the merged tag gets `mergedInto` and gives its name up. Tag deletion leaves ids on items, which then show no name.
- **NOTE-30 to NOTE-32**: `GET /api/v1/annotations/export?format=json|markdown|web-annotation` for one book (`bookId`), a filtered result or everything. JSON is `lore.notebook` 1.0.0, schema `api/export/lore.notebook-1.schema.json`. Web Annotation is an `AnnotationCollection`; ND9's Lore selector is a `RangeSelector` of two `FragmentSelector`s conforming to `urn:lore:locator:1` with value `version=…&block=…&offset=…`. The generated section is empty until the generated store exists (ND5).
- **NOTE-40**: when the book and reader pages answer 404 and the reader has notes on that book, they go to `/notes/{bookId}`: the notebook with stored quotes, editing, deleting and export, and no places in the text. The cross-book index is NOTE-15 (M24).
- **NOTE-41**: records go with the account (`sync_records` cascades on the user). Admin APIs read no notebook content.
- **NOTE-43, NOTE-44**: the web store rebases a conflicted edit with `rebasedFrom`, so the replaced text lands in history; the notebook shows "Earlier versions" with Restore. An edit with note text against a remote delete is recreated as a new record with `restoredFrom`; any other edit lets the delete stand. A delete whose base is stale is retried only when the note text did not change meanwhile.
- **Later**: NOTE-15 to NOTE-27, NOTE-29, NOTE-33 to NOTE-36, NOTE-45, NOTE-47 to NOTE-49 are other milestones' (M24 cards and cross-book view, M14 saving answers, M32 offline). Importing a JSON export (NOTE-33, a SHOULD) is scheduled after Release 1 by the milestone table below, so acceptance 10's import round trip waits for it; the export side is built and validated against its schema.

## 11. Out of scope, or later

| Item | When |
|---|---|
| Commonplace book: cross-book headings ordered by the reader, fed by highlights and idea cards | after R1 |
| Check-ins, cadence scheduling, notifications, weekly review of practices | self-help milestone |
| Generated-item writers (letters, response poems, staging notes, counterfactuals) | their genre milestones |
| Import from other readers' annotation exports | after R1 |
| Semantic search over notes (the `embed` role) | after R1 |
| Shared or group notes, reading-group mode | later |
| Offline notebook on the web | later (D16) |
| A knowledge-graph view over notes | later, as a derived view, not a new store |

## New terms for the glossary

- **Anchor status**: the outcome of resolving an anchor in the current content version: `exact`, `moved`, `fuzzy` or `orphaned`.
- **Re-anchoring**: the job that carries user anchors to a new content version and records their status.
- **Orphan**: an annotation or card anchor with status `orphaned`; shown for repair, never painted.
- **AI draft**: AI-proposed field values for a card, held only until the reader accepts, edits or dismisses them.
- **Idea card**, **practice card**: the notebook card kinds `idea` and `practice` as defined here.
- (Alternate: defined by [sync-and-offline](sync-and-offline.md).)
- **Generated item**: a record in the generated store (the foundation's `Generated` record).
- **Commonplace book**: a cross-book notebook organised under the reader's own headings.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M09 Highlights, notes and bookmarks | NOTE-1 to NOTE-14, NOTE-28, NOTE-30 to NOTE-32, NOTE-37 to NOTE-44, NOTE-46 |
| M24 Notebook and idea cards | NOTE-15 to NOTE-17, NOTE-19, NOTE-20, NOTE-25 to NOTE-27, NOTE-29, NOTE-49 |
| M32 Client sync engine and offline | NOTE-45 |
| After Release 1 | NOTE-18, NOTE-21 to NOTE-24, NOTE-33 to NOTE-36, NOTE-47, NOTE-48 |

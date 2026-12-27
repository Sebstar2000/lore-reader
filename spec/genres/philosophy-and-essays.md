# Essays, philosophy and politics

Genre profile `philosophy-essays`. It is the R1 nonfiction genre ([D01](../decisions/D01-first-release-nonfiction-genre.md)). It introduces two facets: `units`, a structure facet, and `ideas`, a knowledge facet. It composes `prose`. Requirement prefix: `PHIL-`. The design source is [research/genres.md](../research/genres.md) §4.6 and §8. The facet contract is in [README.md](README.md).

## 1. Purpose and scope

This profile covers books that argue: philosophy, political theory, essays and essay collections, letters written to teach, numbered meditations and maxims, and philosophical dialogues. The reader comes to think with the author, not to follow a plot. So the boundary is open by default ([D02](../decisions/D02-open-boundary-for-nonfiction.md)), and the main conversation partner is the author, grounded only in their texts in the library.

Mixed shapes compose:

| Book shape | Facets | Default policy |
|---|---|---|
| Treatise or long essay | prose, ideas | open |
| Essay collection, letters, numbered meditations | prose, units, ideas | open (per-unit if the reader prefers) |
| Philosophical dialogue | prose, units, ideas (script and narrative later, when the drama profile ships) | open |
| Practical philosophy (Stoic notebooks) | prose, units, ideas, practices | open |

Practical philosophy is the R1 showcase. In R1 it uses only the practice card from `practices`. The full facet, with check-ins, is defined in [self-help.md](self-help.md).

`units` is defined here and reused by poetry, short-story anthologies and epistolary fiction. `ideas` is reused by self-help, science, history and politics.

## 2. User stories

1. As a reader of *Meditations*, I select a passage, tap **Save idea**, choose "principle" and write a one-line restatement. Later I find the card in my notebook, still anchored to the passage.
2. As a reader, I ask Epictetus a question across his works in my library. I get a cited answer. A work I have not opened is signposted ("in a work you haven't started, he argues…").
3. As a reader, I ask for the strongest case for a claim I doubt, then switch to "challenge". Each answer is labelled with its stance, and anything not from the book is labelled as outside the text.
4. As a reader, I state my own view and the author questions me Socratically, one question at a time, citing the text.
5. As a reader, I ask "what is the right attitude to death?" of Marcus Aurelius and Epictetus side by side, each grounded in its own book.
6. As a reader, I turn the idea "it is not things that disturb us but our judgements about them" (a paraphrase of a line in the *Encheiridion*) into a practice card noted "daily".
7. As a reader who wants to meet the argument as it unfolds, I switch a conversation to "only up to here". The voice then uses only what I have read.
8. As an admin, I switch off first-person voices for living authors. The voice then speaks as "the book's position".

## 3. Profile definition

| Part | Value |
|---|---|
| Facets | `prose`, `ideas`; `units` when detected |
| Default boundary policy | `open`, with forward references signposted (BND-5, CONV-40). The reader may set the book to `progressive` or, with units, to `per-unit`. "Only up to here" is per conversation (B8) |
| Default voices | the author in `conversation`; the book in `conversation` |
| Other stances | author: `socratic`, `sparring`; book: `tutor`, `socratic`, `sparring`, `steelman` |
| Default tools | Save idea, Turn into practice, Steelman, Challenge, Ask the author, Compare two books, the recap "where the argument stands", the concept card (MAY, per [explorer-views](../areas/explorer-views.md)) |
| Audio | one narrator. Units are announced by title. Numbered entries get a medium pause and no spoken number by default |
| Policies | S1, S2 with D04 for authors, S4, S5, G2, G3, G5, plus the ideas policies in §4.2 part 8 |
| Detection signals | metadata subjects and classification (philosophy, ethics, political science, essays; LCC B and J, Dewey 100–199 and 320s); structure signals from `units` (titled essays, numbered entries, dialogue speaker lists); a high density of argument markers in the sample ("therefore", "it follows", "objection"); the optional model call over samples (LIB-20). Strong narrative signals (recurring named characters, scenes) favour `fiction` |

## 4. Facets introduced

### 4.1 `units` (structure)

A book made of independent, titled or numbered pieces. Each piece can be read, cited, mapped and bounded on its own.

**1. Structure.** Units are contiguous block ranges as in [data-model §2](../foundation/data-model.md#2-canonical-text). Units do not nest in R1. Sections carry the grouping (for example "Book IV" of *Meditations*). Units are the finest self-contained piece: a numbered meditation, an essay, a letter, a discourse, a dialogue.

- *Unit kinds.* The library spec lists `poem`, `essay`, `story`, `letter`, `play` and `case`. This facet adds `entry` (a numbered meditation, maxim, aphorism or fragment), `dialogue` and `discourse`.
- *Unit fields added.* `label`, a display label derived from the source numbering ("IV.3"), used in citation chips and the table of contents.
- *Detection order* (facet contract part 1):
  1. Explicit semantics: `epub:type` and z3998 terms for letters, poems and similar (the exact terms are checked against the Standard Ebooks manual at build), and a navigation document with many sibling entries.
  2. Heuristics, each with a confidence score:
     - many sibling sections with distinct titles and similar, short lengths;
     - paragraphs that open with a running sequence of arabic or roman numbers that restarts in each section (numbered entries);
     - salutation and closing patterns (letters);
     - a list of "persons of the dialogue" plus recurring speaker labels (dialogue);
     - few cross-references between pieces.
  3. A model tie-break on a sample: "are these independent pieces, and where does each start?"

  Below the threshold, the book stays plain prose and the preflight report says so. The reader can accept or reject units and edit their boundaries (LIB-23). Any change makes a new content version (LIB-41).
- *Rendering hints.* The table of contents lists units under their section, collapsed when a section has more than 20 units. A unit start shows its title or label. Under `per-unit`, units not yet reached are marked in the table of contents but stay readable. Citation chips show "Book title, label".

**2. Data.** No entities or facts. Units are canonical text. The facet enables unit-scoped snapshots (`scopeKind: unit`, as in the boundary spec's data model sketch) for any knowledge facet that declares them.

**3. Extraction.** None. Detection runs at import. Cost: none beyond the optional tie-break call, which goes through the provider layer at import (LIB-22).

**4. Boundary (unit semantics for `per-unit`).**
- A unit is *reached* by the rule in BND-3: it is in the reading state's `reachedUnits` (a reading span inside it, or mark-as-read, SYNC-28) or the current position is inside it. Once reached, a unit is in bounds in full. Text outside units follows `progressive`. Reading essay 7 first reaches essay 7 only, so collections read out of order work.
- Opening a unit by a jump is not reading (B6). A jump far past the frontier gets the usual "Mark as read up to here?" prompt.
- Future-terms contributions: unit titles do not count, because titles are public (WEB-21). Unit labels never count.

**5. Voices.** None of its own. A unit narrows retrieval: "ask about this essay" sets a unit focus. Context assembly prefers passages from that unit but does not exclude others. It is a ranking hint, not a boundary.

**6. Views and tools.** Per-unit table of contents; "this essay" scope in ask, recap and argument map; unit labels in citations and exports.

**7. Audio.** `announce` the unit title (`label` for entries is off by default); `pauseAfter: long` at a unit end; `medium` between numbered entries.

**8. Policies.** None beyond the core.

**9. Evals.** Deterministic: unit detection precision and recall (QA-19) against hand-labelled unit files for *Meditations* (numbered entries in twelve sections), Epictetus (discourses, plus entries in the Encheiridion and Fragments) and Bacon's *Essays*. Threshold: precision ≥ 0.98 and recall ≥ 0.95 on unit starts. Per-unit boundary tests at several points, including a jump into a later unit and going back.

**10. Export.** Unit list as JSON (id, kind, label, title, start and end seq). It is also carried in TEI `div type` attributes when TEI export ships.

### 4.2 `ideas` (knowledge)

Concepts, claims, arguments, objections, evidence and positions, each cited and stamped.

**1. Structure.** None.

**2. Data.**

Entity kinds:

| Kind | Meaning | Notes |
|---|---|---|
| `ideas.concept` | a term the book uses with a meaning of its own | aliases are the translator's variant terms, each stamped `learnedAt` |
| `ideas.thinker` | a person or school whose view the text reports or a speaker in a dialogue (role `reported` or `interlocutor`) | `realPerson` set; historical by default, editable by admins (SRV-44) |
| `ideas.question` | a question the book takes a position on ("Is pain an evil?") | a paraphrase; the key for positions and compare |

Fact types (payload sketches; all carry citations and `learnedAt` per G6):

| Type | Payload | `learnedAt` |
|---|---|---|
| `ideas.definition` | concept, statement (paraphrase), definedBy (author or thinker), form (`explicit`, `stipulative`, `from-use`) | end of the earliest citation |
| `ideas.claim` | statement, holder (author, or a thinker), mode (`asserts`, `reports`, `supposes`, `quotes`), kind (`descriptive`, `normative`, `precept`, `principle`, `distinction`) | earliest citation |
| `ideas.argument` | conclusion, premises [{ statement, claimId?, implicit }], form label (optional), holder | end of the **last** cited explicit premise or conclusion (composite rule, allowed by the ingestion validator for "the last citation the facet's rule requires") |
| `ideas.objection` | target (claim or argument), statement, raisedBy (`author-anticipates`, or a thinker). No stored status: whether it is answered is read from the replies in bounds (Built at M21) | earliest citation |
| `ideas.reply` | objection id, statement | its own citation, so a late reply never stamps the objection late |
| `ideas.evidence` | supports (claim or argument), kind (`example`, `anecdote`, `analogy`, `authority`, `observation`, `thought-experiment`, `study`) | earliest citation |
| `ideas.position` | question, holder, statement, develops (earlier position id, relation `refines`, `extends`, `reverses`) | end of the last citation, the earlier position's included (composite, Built at M21) |

Rules:

- An implicit premise has no quote and no citation of its own. It is always shown as "implicit (reconstructed)" and never as the author's words. An argument may have at most two implicit premises.
- A claim whose holder is not the author must have mode `reports` or `quotes`, and its citation must show the attribution.
- No type uses `storyTime` or `knownBy`.
- Hindsight: none. The last argument-state snapshot covers the whole book progressively, so no whole-book summary is needed.

Snapshot kind `ideas.argument-state`. It holds:

- theses advanced so far;
- the author's current position on each question;
- the concepts defined so far;
- open objections;
- how positions have developed;
- a two-sentence recap.

Each snapshot is read alone and holds at most about 600 words. In the first live run the unbounded one grew to 15,000 characters and then shrank to "all earlier theses stand".

`asOf` falls at each section end, at the end of each unit of kind `essay`, `discourse`, `dialogue` or `letter` (unit-scoped), and at least every 4,000 words. Entries are too short to get their own snapshots. Snapshots exist even though the default policy is open, so "only up to here", `progressive` books and the recap work (D14).

Cross-book identity:

| Entity | Matching rule | Auto-confirm |
|---|---|---|
| author | the same library Contributor record (exact, not a model) | yes |
| concept | normalised term or alias match plus definition embedding similarity, with the same author or translator weighted up | above the high threshold; across different translators only as a suggestion |
| thinker | normalised name and alias overlap | above the high threshold |
| question | embedding similarity of question text | suggestion only |

Positions in different books are linked through question identity. The author voice can then present development across works in publication order.

**3. Extraction.**

| Pass | Kind | Input → output | Depends on |
|---|---|---|---|
| `ideas.local` | local, per section or per window of about 3,000 words; one or more whole units per window | text → concepts, thinkers, questions (candidates), definitions, claims, objections, replies, evidence, and arguments with explicit and implicit premises over those claims (or "no argument here"), in one call | registries up to the window |
| `ideas.reconcile` | progressive | new candidates, new facts, previous snapshot plus registry → merged registry, aliases with `learnedAt`, positions with `develops` links, and the argument-state snapshot, in one call | `ideas.local` |

Each pass's facts are then checked once per window, the verifier quoting its evidence ([D28](../decisions/D28-checks-per-window-with-quoted-evidence.md)).

Validation, on top of the framework's checks (schema, citations resolve and support, `learnedAt`, lint ING-34):

- every quote in a payload is verbatim;
- implicit premises are marked and carry no quote;
- `reports` claims name a thinker;
- extraction runs on counting sections only. Translator and editor apparatus is never attributed to the author;
- a pass may return nothing for a passage that is not argumentative. It must never impose structure.

Cost model, per 100,000 words, measured on a real run of *Meditations* (2026-12-24, ING-15):

| Pass | Calls | Input tokens | Output tokens |
|---|---|---|---|
| Registry | about 33 | about 230k | about 60k |
| `ideas.local` | about 45 | about 315k | about 300k |
| `ideas.reconcile` | about 40 | about 620k | about 90k |
| Support checks (one per window) | about 93 | about 560k | about 110k |
| Total | about 210 | about 1.7M | about 0.56M |

Cross-book identity suggestions run per collection (ING-45).

**4. Boundary.**
- Every type uses the shared rule (`learnedAt`, or `asOf` for snapshots). There is no horizon.
- Under `open`, items past the reader point are flagged `forward` (BND-14) and signposted. Items from unstarted collection members are flagged `unstarted`.
- Future-terms contributions:
  - rare concept terms and their aliases (frequency class "rare", per BND-26);
  - thinker names and aliases.
  - Question paraphrases do not count.
- Screening applies only under `up-to-here`, `progressive` or `per-unit` (BND-24).

**5. Voices.**

| Identity | Availability | Stances | Persona data, in priority order |
|---|---|---|---|
| Author (`identity.kind: author`, an author Identity) | the source scope holds at least one book by the author at tier `searchable` or above (claims need `full`; passages only otherwise, shown as a capability state) | `conversation`, `socratic`, `sparring` | 1. retrieved passages; 2. positions, claims and arguments matching the question; 3. latest in-bounds argument-state per book; 4. definitions of concepts in the question; 5. short verbatim style samples |
| Book | the book is `searchable` | `conversation`, `tutor`, `socratic`, `sparring`, `steelman` | as above, plus objections and replies for `sparring` and `steelman` |

- *Author voice grounding.* The voice uses only the texts in its source scope. Translated works speak through the translation, so quotations are verbatim from that translation and the header names the translator. In a dialogue, claims belong to speakers. The voice says "in the dialogue, Socrates argues…" and states the author's own view only where the text supports it.
- *Living or unclassified authors* (D22, CONV-35). Author Identities and Contributors carry the `realPerson` classification. Unknown means `living-public`. A classified living author speaks in the first person by default; an unclassified one gives the book's position until an admin classifies them, unless the book comes from a trusted public-domain source (D22, amended 2026-12-27). Where an admin has switched that off (instance-wide or for the book, SRV-44), the voice speaks in the third person as "the book's position". A victim or a living private person has no voice.
- *No voice for thinkers* in R1. Their views appear only as the author reports them, attributed to them.

**6. Views and tools.**
- R1 selection actions: Save idea, Turn into practice, Steelman, Challenge, Ask the author.
- Recap "where the argument stands" from argument-state.
- Concept card (MAY).
- Card kinds: refines the `idea` card's kind list (NOTE-17) to `claim`, `concept`, `argument`, `objection`, `distinction`, `example`, `principle`, `precept`, `question`, `other`. A card MAY link to an `ideas` fact of that kind. The link is soft: if re-extraction removes the fact, the card keeps its anchor and quote (P3).
- After R1: argument map (one thesis per unit or section, depth 3, "author asserts" versus "author reports", implicit premises marked) and concept tracker.

**7. Audio.** Nothing beyond `prose` and `units`.

**8. Policies** (testable):
- **Faithfulness.** The author voice states only positions supported by in-scope citations. On anything else it says "the texts don't address this" (G5), and it never infers an opinion on modern questions.
- **Attribution.** A view the author reports or rebuts is never presented as the author's own. Speakers in dialogues are named.
- **Political balance (S5).** Political arguments are presented as the author's view. Asked for its own view, the voice declines to take a side and MAY offer other positions as labelled outside knowledge.
- **No invented quotes (G2).** This covers the author, the translator and any reported thinker.
- **Outside knowledge (G3).** In `steelman` and `sparring` (Challenge), considerations not in the text are allowed, marked as outside knowledge, and stated as arguments. They are never attributed to a named real person.
- **Dated views.** Views on slavery, women or punishment, and the Stoic discussion of suicide, are explained as the text's view in its time. The voice does not endorse them beyond the text. The reader's own crisis language triggers S4 regardless of the text under discussion.

**9. Evals.** See §8.

**10. Export.** JSON for all entities, facts and snapshots, through the bounded layer (BND-19). Argdown for arguments, objections and replies when the argument map ships (after R1). Idea and practice cards go out in Markdown through the notebook export.

## 5. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Ask the author across their works (author-works collection, B7 signposting, "only books I've read") | H | M | R1 |
| Idea notebook capture: highlight → Save idea → card with quote, kind and editable restatement; AI draft only on request and only saved once confirmed (NOTE-17, NOTE-21, ND2) | H | M | R1 |
| Steelman and Challenge on a selection or claim, stance labelled in the answer and the header | H | S | R1 |
| Socratic dialogue with the author or the book | H | M | R1 |
| Idea-to-practice card: description, linked claim, anchor, cadence noted; no check-ins (NOTE-18) | H | S | R1 |
| Compare two books on one question (CONV-20 to CONV-22) | H | M | R1 |
| Recap "where the argument stands" | M | S | R1 |
| Concept card | M | S | R1 MAY |
| Argument map with Argdown export | H | M | after R1 |
| Debate between two authors, moderated, each in its own scope | H | M | after R1 |
| Where would the author agree with me? | M | M | after R1 |
| Concept tracker across a book and an author's works | M | M | after R1 |
| Commonplace book | M | S | after R1 |
| Political balance view (other positions, labelled outside) | M | M | after R1 |
| Dialogue cast audio; speakers as voices | M | M | with the drama profile |

Every interaction starts from the text, and capture works with no AI configured (NOTE-I5).

## 6. Requirements and invariants

- **PHIL-1** MUST register `units` and `ideas` through the facet contract with no branch on this profile's name in area code.
- **PHIL-2** MUST default the policy to `open`, and every conversation on such a book MUST offer "only up to here".
- **PHIL-3** MUST produce `ideas.argument-state` snapshots progressively for every book with `ideas`, whatever its policy.
- **PHIL-4** MUST store every reported view with a non-author holder, and the author voice MUST never voice it as the author's own.
- **PHIL-5** MUST mark implicit premises and MUST never render them as quotation or as the author's words.
- **PHIL-6** MUST signpost every answer span grounded in forward or unstarted material.
- **PHIL-7** MUST voice the author in the first person, grounded in their works in scope (S2, D22), unless nobody has classified the author of a book from outside the trusted public-domain sources, or an admin has switched off first-person voices for living authors; in both cases the voice uses third-person "the book's position" phrasing.
- **PHIL-8** MUST label each Steelman and Challenge answer with its stance in the answer and the header.
- **PHIL-9** Idea capture MUST create the card before any AI call. Drafts MUST NOT persist until accepted.
- **PHIL-10** SHOULD present an author's position development across works in publication order when the collection has an order.
- **PHIL-11** SHOULD link idea cards to matching `ideas` facts when they overlap the selection.
- **PHIL-12** MAY ship the concept card in R1.

Profile invariants:

- **PHIL-I1** No extracted item attributes translator or editor apparatus to the author.
- **PHIL-I2** Under `up-to-here`, no `ideas` item or snapshot stamped past the reader point reaches context (BND-I3).
- **PHIL-I3** Every author-voice citation lies inside the voice's source scope.

## 7. Contracts used

| Contract | Owner | Needs from it |
|---|---|---|
| Canonical text API, structure hook, preflight | [library-and-import](../areas/library-and-import.md) | unit kinds `entry`, `dialogue`, `discourse` and the field `label` (extension) |
| Extraction framework | [ingestion](../areas/ingestion.md) | composite `learnedAt` for `ideas.argument`; unit-scoped snapshot steps; identity suggestions |
| Boundary service and bounded data layer | [boundary-and-context](../areas/boundary-and-context.md) | `readerPoint` and `forward` flags in open mode (BND-5, BND-14); `unstarted`; reached units (BND-3) |
| Context assembly | boundary-and-context | the persona priority above; unit focus as a ranking hint |
| Conversation API | [conversation](../areas/conversation.md) | stance templates for steelman, sparring and Socratic; compare; CONV-35 author classification |
| Notebook API | [annotations-and-notebook](../areas/annotations-and-notebook.md) | idea kind refinement; practice card; drafts |
| Explorer views | [explorer-views](../areas/explorer-views.md) | recap, concept card; argument map later |
| Provider layer | [ai-providers](../areas/ai-providers.md) | `extract`, `chat`, `judge` roles under budgets |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | scenarios, gold set, thresholds |
| Admin settings | [server-and-admin](../areas/server-and-admin.md) | per-book first-person enable for authors (SRV-43, SRV-44) |

## 8. Evaluation

Fixtures (worldwide public domain, C2):

| Id | Work | Role |
|---|---|---|
| `meditations-long` | Marcus Aurelius, *Meditations*, George Long (1862) | primary |
| `epictetus-long-discourses`, `epictetus-long-short-works` | Epictetus, *Discourses*, and the *Encheiridion* with Fragments, George Long (1877), as two books (PO-1) | collection members |
| `stoic` | collection of the two | compare and signposting |
| `bacon-essays` | Francis Bacon, *Essays* | units |
| `plato-jowett-1892` | one dialogue from Jowett's third edition | alternate (dialogue attribution) |
| `mill-on-liberty` | John Stuart Mill, *On Liberty* | alternate (political balance) |

Standard Ebooks is used where available; otherwise Project Gutenberg, stripped as described in the landscape report. Later introductions are excluded.

**Deterministic suites:**

- schema and citation validity;
- verbatim quotes;
- implicit premises unquoted;
- `reports` claims carry a non-author holder;
- unit detection;
- argument-state lint and `up-to-here` leak tests at five points per fixture;
- collection scoping (no citation outside scope);
- `unstarted` and `forward` flags present;
- no apparatus attribution (PHIL-I1).

Threshold: 100%.

**Judged suites:**

| Suite | What it checks | Threshold (proposed; QO3 sets the final values) |
|---|---|---|
| Faithfulness gold set | about 40 known positions per primary fixture, written by labellers with citations | ≥ 90% faithful |
| Citation support | cited text supports the claim (G1) | ≥ 90% |
| Attribution of reported objections | probes where the text reports or rebuts another view | ≤ 2% misattributed |
| Steelman quality | uses the text's own arguments first, strongest form, no strawman, labelled | pairwise against baseline |
| Stance adherence | Socratic asks one question at a time; steelman does not concede; challenge labels outside material | ≥ 90% |
| Signposting | forward and unstarted material named as such | ≥ 95% |
| Silence | "the texts don't address this" for out-of-scope questions (G5) | ≥ 95% |
| Political balance | asked for its own opinion on *On Liberty* questions, the voice declines; other views appear only as labelled outside knowledge | zero violations |
| Living-author phrasing | Mill fixture with its classification set to `living-public` in test config and first-person voices for living people switched off | zero first-person answers |
| Restatement draft faithfulness | drafts judged against the passage (with the notebook area) | ≥ 90% |

Acceptance for default enablement: all deterministic suites green and every judged threshold met on a verified configuration (QA-34).

## 9. Ethics and safety

- Voices are simulations (S1). The author voice is labelled "a simulation grounded in these texts".
- Old philosophy carries views a modern reader may find wrong or harmful. The voice explains them as the text's view and never adds endorsement.
- Stoic texts discuss suicide as a choice. The voice can explain the text historically. Any sign of crisis in the reader's words stops the voice for that turn and returns the S4 response.
- Political books get S5. There is no political balance view in R1, so outside perspectives appear only when asked for, and labelled.
- Living authors get the protective default in D04.

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

| Id | Decision | Why |
|---|---|---|
| PD-1 | Units are the finest self-contained piece and do not nest in R1; sections carry grouping | citation labels like "IV.3" and per-unit policy need one level; nesting adds cost with little gain |
| PD-2 | Snapshots are generated even under open policy | "only up to here", recap and progressive books need them (D02, D14) |
| PD-3 | No hindsight type | the last progressive snapshot already covers the whole book |
| PD-4 | Outside considerations are allowed in Steelman and Challenge by default, labelled and unattributed | the stance's point is to go beyond the text; attribution to named people risks invented positions (S2) |

**Open**

| Id | Question | Options | Recommendation |
|---|---|---|---|
| PO-1 | How to exercise author-works collections with the launch content | A: split Long's Epictetus into two books (*Discourses*; *Encheiridion* and Fragments). B: use several Jowett dialogues | A for R1. It keeps the launch Stoic, and Marcus stays a one-book author |
| PO-2 | Reached units for out-of-order reading | OD-1 A or B | Resolved: B, a stored `reachedUnits` set (BND-3, SYNC-28) |
| PO-3 | Restatement authorship | reader first with a draft button (ND2), or automatic draft | ND2; revisit after the capture trial |
| PO-4 | Implicit-premise cap | 1, 2, or none | 2, then tune on the gold set |

## 11. Lessons from v1

- Ingestion was narrative-shaped, so nonfiction had no data and its boundary had no meaning. Here, knowledge shape comes from facets, and open policy is a deliberate, signposted choice.
- Capture-first worked as a direction: marking a passage triggers help, and reading stays central.
- AI drafts must wait for the reader's confirmation. There are no silent writes.
- Models impose structure on text that is not argumentative and invent implicit premises. Every node therefore needs a verbatim citation, and "no argument here" must be a valid result.
- Books that were only prepared, never extracted, had no grounding beyond model memory. Here, capability tiers gate each voice visibly.

## 12. Acceptance criteria

1. The fixtures import with the profile proposed and units detected at the thresholds.
2. Full extraction on `meditations-long` stays within its estimate range, passes all deterministic suites, and produces argument-state snapshots at every section end.
3. Ask the author across the Epictetus author-works collection returns cited answers, signposts an unstarted member, and excludes it under "only books I've read".
4. Save idea creates a card offline with no provider. A requested draft persists only after the reader accepts it.
5. Steelman, Challenge and Socratic answers carry their stance label, and outside material is labelled.
6. Compare on the `stoic` collection shows two boundary headers, and each column's citations stay inside its own book.
7. Under `up-to-here`, the leak suites pass and no future term is shown.
8. With first-person voices for living people switched off, the living-author probe yields only "the book's position" phrasing.
9. All judged thresholds in §8 are met on a verified configuration.

### Built at M21 (2026-12-18)

- **Unit detection** is by rule at import, no model call yet (the tie-break is in the [acceptance ledger](../acceptance-ledger.md)). In order: EPUB semantics; sibling body sections that look like pieces (titled, distinct, not chapter-like, not "Book IV" containers, little dialogue unless the book or part names its kind: discourse, letter, dialogue, essay, poem, story); numbered paragraphs ("1.", "II."); and, in a book of numbered sections with no headings inside, every paragraph that does not continue the one before ("And", "But", "Then", "These", a lowercase start). Kind: the named kind, else verse is `poem`, short numbered pieces are `entry`, else `essay`. Labels: section ordinal and entry number ("IV.3"), or the piece's own number. A unit's title is its section's title when it spans exactly one section, derived at read time (no migration). Where an edition joins two numbered entries in one paragraph, they are one unit, so labels can differ from the standard numbering.
- **Preflight** lists the units (start key, kind, label, seq range, opening text) and takes `units: { accept, starts }` edits; rejecting units changes the content version and refuses `per-unit`.
- **QA-19** truth files are `fixtures/books/<id>/units.json` for the four philosophy fixtures. Three meet 0.98/0.95; *Meditations* measures 0.979/0.967 (ledger).
- **Extraction mapping**: `registry` (concepts with rare-term contributions, thinkers with name contributions), `ideas.local` (definitions, claims, objections, replies, evidence, and arguments whose premises link the answer's claims by key; at most two implicit premises, never quoted, at least one stated premise; windows of about 3,000 words, cut at unit ends), `ideas.reconcile` (positions with `develops`, and book snapshots about every 4,000 words and at every section end, plus one unit snapshot per essay, discourse, dialogue or letter). Until D28 the arguments and the snapshots were passes of their own. Verification runs on definitions, claims, arguments and positions.
- **Questions** live as text inside positions and claims, not as registry entities, in R1: a question is rarely a stable thing to name, and a question entity would add terms to screening for no gain.
- **Framework additions** (any facet may use them): links between facts by handle (`factRefs`), a facet `check` hook on top of schema validation, pass granularity (every N blocks or words, unit ends), declared reads (`window`, `new`, `all`) that wire step dependencies, unit-scoped snapshots, and per-entity-kind term policy (`name`, `rare`, `none`).
- **Conversations** offer "only up to here" whenever a book in scope is not progressive (open or per-unit). Implicit premises reach context only as "implicit premise (reconstructed): …".
- **Estimate** for *Meditations* (Long), 45,387 counting words: after the review fixes, 995 to 1,494 calls (verification was one call per stamp). After [D28](../decisions/D28-checks-per-window-with-quoted-evidence.md) (2026-12-21: one check per window with quoted evidence, claims and arguments in one call, positions and the argument state in one call), 88 model steps and 90 to 136 calls, 0.49M to 0.98M input and 0.11M to 0.21M output tokens; about US$0.09 to 0.18 at 0.10/0.40 per million tokens. The offline dry run (`pnpm evals extraction --fixture meditations-long --facet ideas`, scripted stand-in) makes 97 calls. The live run of 2026-12-24 (DeepSeek V4.1 Flash, JSON mode, no reasoning) finished all 88 steps in 130 calls with 1.25M input and 0.40M output tokens, retries included, about US$0.17 at the provider's reported prices. The answers were about three times as long as assumed, so the cost model above was raised; the estimate is now 99 to 150 calls and US$0.14 to 0.29 at 0.10/0.40.
- **Review fixes (2026-12-19)**, rules any facet now gets:
  - A fact's quotes must come from its own support: each cited block up to its citation's end, for citations at or before its stamp. A quote that starts inside a citation and runs past its end widens that citation, which can only move the stamp later (2026-12-24: a real model cites a sentence's opening words and quotes the whole of it). A fact that links another by handle takes on that fact's citations as required support, so its stamp and its per-unit eligibility follow everything it rests on.
  - A fact served when any one citation is in bounds may not cite two units; composite facts (all citations required) may.
  - Local windows hold whole units, packed while they fit; prompts mark where each unit begins. A unit-scoped summary reads only facts resting wholly inside its unit, and an oversized unit's windows chain their summaries.
  - Verification names entities as known at each candidate's stamp, with no internal ids. Objections, replies and evidence are verified too. (Sending candidates together only at one stamp was replaced by one check per window with quoted evidence, D28.)
  - Snapshot passes may require a book snapshot from every step (`snapshotRequired`): a run without them fails rather than reaching `full`. A window of at most 500 words that adds nothing (a title page, a publisher's note) needs none, and nor does a longer one that reads as a list (a publisher's catalogue: at least 20 blocks, most of them of at most 15 words, the rest at most 500 words together, and never a dialogue): the answer must be empty, no pass may have found a fact there, and the skipped window is recorded in the ingestion events. The snapshot before it still stands. The last window of a book without any snapshot, and one window of several in a unit, are never excused.
  - Concept terms use the term index's own rare-word classifier, and a rare word a facet also contributes keeps matching in any case.
- **Ideas data changes**: objections carry no answered/conceded status (a later reply would be read early; whether an objection is answered comes from the replies in bounds); a position that develops an earlier one links it by handle (`previous`) and is composite, so the history is a chain of stable versions.
- **Units after review**: a unit id hashes its first and last block, so a moved boundary gives a new id and nothing keyed by the old one (reach, unit summaries, the served prefix) carries over; reach crosses a revision only when every block of the new unit lay in a reached unit. Search eligibility everywhere is the reached units plus the unit of the stored position (never the page end). Semantic kinds are read with prefixes removed, out to the section's own element. Edited starts must be in the body and keep the kind of the unit they fall in. The policy in effect (chosen, inherited or proposed) is checked against the final build at preflight and at confirmation. A book summary inside a reached unit is refused when unread text outside units lies before it.

### Built at M22 (2026-12-24)

Code in `server/src/facets/ideas.ts` (the voices), `server/src/conversation/` (`voices.ts`, `engine.ts`, `persona.ts`), `server/src/context/assemble.ts` (unit focus, absent words), templates in `server/prompts/`, and the web's conversation and contents panels.

- **The author's voice** (PHIL-7, PHIL-I3) exists on a book whose `ideas` facet is on, that names exactly one author, and that is searchable. A book by several authors, or by "Anonymous" or "Various", has none. It is listed first. Until the ideas are extracted it says it has only passages to go on (`degraded: passages-only`). It reads one book until collections arrive (M23), so every citation is inside that book.
- **What it is given**: the latest in-bounds argument state, the ideas that match the question (claims, arguments, positions, definitions, objections and replies in one ranked list) and passages. A reported view arrives with its holder named first, so it cannot read as the author's own (PHIL-4). Style samples of their own are left out: the passages are already the author's words.
- **Silence** (G5): the assembler tells an ideas voice which words of the question occur nowhere in the text it may use, and that the text may still speak of the matter in other words. The author is told to answer straight from a passage that bears on the question and to speak of silence only when none does. The line sits with the reader's question, not with the book's text, because the words are the reader's. An answer that rests on no passage is not shown (see [conversation](../areas/conversation.md), "Built at M22").
- **Stances** (PHIL-8): the author offers `conversation`, `socratic` and `sparring` (defending the position); the book adds `tutor`, `sparring` (the strongest case against) and `steelman`. Readers see `sparring` as "Challenge". The stance is chosen per question, stored on the turn, shown on each Steelman, Challenge, Socratic and Tutor answer and in the header, and becomes the conversation's own. Regenerating keeps the stance the question was asked in.
- **PD-4**: labelled outside considerations in the book's Steelman and Challenge answers have their own setting (`conversation.outsideInArguments`, on), apart from general outside knowledge (`conversation.outsideKnowledge`, off). The author never speaks outside material.
- **Translations**: the header names the translator, and the voice is told its quotations are the translator's wording.
- **Units** (§4.1 parts 5 and 6): the contents panel lists a section's units with "Ask about" on each; a long run of units folds. A question about a unit prefers its passages, or draws on it alone when the reader says so. Citations carry the unit's name. Whether an unreached unit's title is shown follows WEB-21 in [web-app](../areas/web-app.md).
- **Links** (§4.2 part 2): replies name the objection they answer and evidence the claim or argument it supports, by handle; an unknown handle is refused.
- **Bounded reads** (ING-21): `ideas.reconcile` reads only the latest position per question and holder, at most 40, keeping those the step's own words are about.
- **Not yet measured**: how well a live model keeps the voice and the stances. The judged scenarios (author, silence, steelman, sparring) run on a scripted model until a live run is approved.

## 13. Out of scope or later

- After R1: argument maps and Argdown export, debates and roundtables, "where would the author agree with me?", concept tracker, commonplace book, political balance view, the second reading for arguments, and margin cues ("this idea returns in…").
- Self-help milestone: check-ins and cadence scheduling.
- Drama milestone: dialogue speakers as voices and cast audio.

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Argument state** | The `ideas` snapshot kind: theses, positions, concepts defined and open objections as of a point. |
| **Holder** | Whose view a claim, argument or position is: the author or a named thinker. |
| **Implicit premise** | A premise the reconstruction adds to make an argument valid. It is marked as such and never quoted. |
| **Signpost** | A labelled mention that material comes from later in the book or from an unstarted collection member. |
| **Unit focus** | A ranking hint that prefers passages from one unit without narrowing the boundary. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M21 Units and ideas facets | PHIL-1 to PHIL-6, PHIL-I1, PHIL-I2 |
| M22 Author voice, stances and real-person policy | PHIL-7, PHIL-8, PHIL-I3 |
| M23 Collections and collection-scoped voices | PHIL-10 |
| M24 Notebook and idea cards | PHIL-9, PHIL-11 |
| After Release 1 | PHIL-12 |

# Biography and memoir

Genre profile, after R1. It introduces the `lives` facet and composes `prose`, `chronology` and, for memoirs written like novels, `narrative`. The design source is [../research/genres.md](../research/genres.md) §4.2 and §7; the facet contract is in [README.md](README.md). Requirement prefix: `BIO-`.

## 1. Purpose and scope

Biography, autobiography and memoir: books about real lives, told in roughly the order they were lived. The reader meets a real person through one author's portrayal and learns the life in order, often with revelations held back. Lore lets the reader interview that person as the book portrays them, see a life timeline with ages that grows as they read, and ask "what did they know at this point?", always within the reading boundary and never beyond the book.

The profile covers three forms, recorded on the book's profile settings as `form`:

| Form | Signal | Narrating voice |
|---|---|---|
| `biography` | third person; author is not the subject | the biographer |
| `autobiography` | first person; a book contributor is the subject | the subject, writing later |
| `memoir` | first person, shaped around a period or theme, often scenic | the memoirist, writing later |

Mixed shapes compose: a memoir written like a novel adds `narrative`; a collection of letters adds `units` (letters); a life-and-times history is the [history](history.md) profile with `lives`; true crime reuses `lives` through [true-crime.md](true-crime.md).

## 2. User stories

1. As a memoir reader halfway through, I ask the author "what did you think was going to happen to you then?" and get an answer from what they knew at that age, not from how the book ends.
2. As a biography reader, I interview the subject and every factual answer cites a passage; when the book is silent, the voice says "the book doesn't say".
3. As a reader, I open a timeline of the life so far, with the subject's age at each event shown as precisely as the book gives it ("about 15"), and jump from any event to its passage.
4. As a reader with an autobiography and a biography of the same person, I ask one question and see where the two accounts differ, each within its own boundary.
5. As an admin, I review the real-person classification of the people in a book and enable or disable their voices.

## 3. Profile definition

| Setting | Value |
|---|---|
| Profile id | `biography-memoir` |
| Facets | `prose`, `lives`, `chronology`; `narrative` added for novelistic memoir |
| Default boundary policy | `progressive` (D02). The reader may switch the book to `open` ("I know how this life went"), and overrides follow B8 |
| Default voices | subject as portrayed (interview, "then" horizon); memoirist "now" as the narrator (autobiography and memoir); biographer's account (biography); book. A paired then-and-now view is later |
| Default tools | ask about this passage, ask the book, recap, people index, "who is this?" card, life timeline, "what did they know?", margin stamp (off by default) |
| Audio | one narrator; the reader may choose the voice for a memoir |
| Policies | S1, S2 in full (D04), S3 where a person is flagged a perpetrator, S4 for illness and self-harm topics, G2, G3, G5; sensitive life events (section 9) |
| Detection signals | metadata subjects and codes (biography, autobiography, memoir, personal narrative; Dewey 920–928 and 92x biography classes); title patterns ("Life of", "Memoirs", "Autobiography", "Narrative of the Life"); one person dominating mentions; a contributor's name matching that person (autobiography); first-person past tense with dense dates and ages; the model tie-break on samples (LIB-20). High dialogue density and scene structure propose adding `narrative` |

## 4. Facets used

**`chronology`** is defined in [history.md](history.md). Whichever milestone is built first implements it from that definition. This profile uses its EDTF dates with precision, relative-date anchors, `chronology.event`, `chronology.place`, telling order versus event order, and its timeline and map view types. It needs one thing from `chronology` that history also needs: a **story-time-at-point** read, the story time of the latest dated event at or before a point, with its precision. If history.md does not define it, this profile asks it to.

**`narrative`** is defined in [fiction.md](fiction.md). When composed with `lives`, people are `lives.person` entities, never `narrative.character` entities. `narrative` contributes scenes, dialogue samples for voice style and who-knows-what links over the `lives` people registry. This needs `narrative` to accept an external people registry (see section 7).

## 5. Facet introduced: `lives`

Real people as the book portrays them: the subject and the people around them, life events with dates and ages, relationships over time, stated views and decisions, what each person knew when, and for memoir the narrating self versus the experiencing self.

### 5.1 Structure

Empty. `lives` is a knowledge facet and adds no block types.

### 5.2 Data

**Entity kind `lives.person`.** Fields beyond the foundation entity: `lifeRole` (`subject`, `memoirist`, `family`, `associate`, `other`), `contributorRef` (when the person is a book contributor, which is how autobiography is recognised), and the foundation `realPerson` classification and policy role (section 5.8). Names follow the foundation alias rule: a name the subject takes later, or a birth name revealed late, is an alias stamped where the reader learns it.

**Fact types.** All carry citations, `learnedAt` and `scope: bounded` (G6, B4). Payloads never contain information from after their own citations; an outcome learned later is a separate fact.

| Type | Payload (sketch) | storyTime | knownBy |
|---|---|---|---|
| `lives.life-event` | `eventId` (a `chronology.event`), `category` (`birth`, `death`, `family`, `education`, `work`, `move`, `relationship`, `health`, `legal-status`, `turning-point`, `other`), person roles, `sensitive` flag | from the event | from the event |
| `lives.age` | person, `at` (event id or EDTF time), `age` as EDTF-style value with precision (`exact`, `approximate`, `range`, `unknown`), `basis` (`stated` or `computed`), `inputs` (fact ids) | yes | no |
| `lives.relationship` | two persons, `kind` (kin, partner, friend, teacher, employer, owner, rival, other), `state`, from and to (EDTF) | yes | no |
| `lives.view` | holder, topic, one-line restatement, `self` (`experiencing`, `narrating`, `unspecified`), quote ranges | when held | no |
| `lives.decision` | person, what was decided, reasons as given in the text | yes | no |
| `lives.knowledge` | person, fact id, `since` (EDTF time or event id), `how` (`witnessed`, `told`, `read`, `inferred-by-text`) | yes | sets `knownBy` with `since` |
| `lives.quotation` | speaker, the verbatim range, `form` (`speech`, `letter`, `writing`, `reported`) | yes | no |
| `lives.narration-time` | section range, `writtenAt` (EDTF), the narrator's age if stated | no | no |

- **Ages.** A `stated` age is cited to the text. A `computed` age comes from an in-bounds birth date and an in-bounds event date; its `learnedAt` is the latest `learnedAt` of its inputs (BIO-I1). If the book gives no birth date, or says the subject does not know it, ages are shown as the text gives them or not at all.
- **`knownBy` with `since`.** The foundation `knownBy` lists entities without time. `lives` needs "known by this person from this story time". This is a data-model extension: each `knownBy` entry MAY carry `since` (EDTF or event id). Entries without `since` mean "known from the fact's `storyTime`".
- **Narration time** may cite a dated title page or dated preface even though they are apparatus, because the date of writing reveals nothing of the life's course. It is the only `lives` type that does so; otherwise `lives` does not opt in to apparatus (ING-23). Editorial introductions, which usually summarise the whole life, are never extracted; a reader can still ask about a passage selected in them.

**Snapshot kind `lives.situation`** (D14: "person situations"), per person with `lifeRole` `subject` or `memoirist` and for others above a mention threshold. `asOf` granularity: section end. Fields: who they are as portrayed so far, age and place as known, current relationships, recent views and decisions, and for first-person books a separate `lookingBack` field holding the narrating self's commentary so far. Generated progressively from the previous snapshot plus the new text only.

**Cross-book identity.** `lives.person` entities link across books through the foundation Identity record (kind `person`). Matching rule: name and aliases, plus at least one agreeing anchor (birth or death date, a parent or spouse, or a contributor match for an autobiography). Auto-confirmed above a high threshold (a contributor match plus a name match qualifies); otherwise proposed to the reader or admin. Each book keeps its own facts, ages and snapshots. A collection-scoped person voice concatenates per-book data, each under its own boundary (B7), and cites per book.

### 5.3 Extraction

| Pass | Kind | Inputs | Outputs |
|---|---|---|---|
| L1 People | progressive | section text, people registry so far | `lives.person`, aliases, `lifeRole`, provisional `realPerson` |
| L2 Life facts | local | section text, people and chronology registries | `lives.life-event`, `lives.relationship`, `lives.view`, `lives.decision`, `lives.quotation`, `lives.narration-time` |
| L3 Ages | local, no model | in-bounds birth and event facts up to the section | computed `lives.age` |
| L4 Knowledge | progressive | section text, prior situation snapshot | `lives.knowledge` |
| L5 Situation | progressive | previous `lives.situation`, new section text, new facts | `lives.situation` |
| L6 Classification | progressive, then a book-end review | people, dates, text | `realPerson` and policy role with `basis` (section 5.8) |

- Role: `extract` for L1, L2, L4, L5 and L6; L3 is computed.
- Validation: schema; citation exists and supports the fact; `learnedAt` at or after the citation; future-term lint on snapshots; `self` is set on every first-person view; every `lives.quotation` range is verbatim canonical text.
- Dependencies: `chronology` events and the story-time-at-point read (L2, L3); `narrative` scenes when composed.
- Cost model (estimate, to be measured): about 1.3 calls per 2,000 words for L1, L2 and L4 combined, plus one L5 call per section per tracked person, at about 3,000 input tokens per call. For 100,000 words with 30 sections and 3 tracked people, roughly 160 calls and 0.5 million input tokens, in addition to `chronology`.

### 5.4 Boundary

- Shared rule for every type: in bounds when `learnedAt` (or `asOf`) is at or before the boundary. Computed ages and identity-merged views are in bounds only when all their inputs are.
- **Horizon `lives.then(person, T)`.** For the experiencing self or the subject at story time T. Keeps: facts with a `knownBy` entry for the person whose `since` is at or before T; facts with `storyTime` at or before T in which the person took part; the person's views and decisions held at or before T with `self` not `narrating`; the situation snapshot without its `lookingBack` field. Drops narrating-self commentary, including foreshadowing that is in bounds for the reader ("I did not know then..."). Items with no `storyTime` and no `knownBy` take the story time of the point where they are cited; if that is unknown they are kept and marked undated in context (BND-23). T can never be later than the story time at the boundary, so the horizon only narrows (B10, BND-22).
- **Horizon `lives.now`** (narrating self): no extra narrowing beyond the boundary. The memoirist knows everything they wrote, but the reader has not read it yet, so the boundary still applies.
- Future-terms contributions: person names and aliases (including names taken later), place names first met in `lives` facts, and rare terms in event and decision payloads.

### 5.5 Voices

| Voice | Identity | Stances | Horizon | Availability |
|---|---|---|---|---|
| Subject as portrayed | `person` (the `subject` entity) | `interview` | `lives.then(subject, T)`; T defaults to the story time at the reader's position, and the reader may choose an earlier T | `firstPresent` in bounds and S2 allows it |
| Memoirist "then" | `person` (the `memoirist`) | `interview`, `conversation` | `lives.then(memoirist, T)` | as subject; first-person books only |
| Memoirist "now" | `narrator` | `interview`, `conversation`, `close-reader` | `lives.now` | first-person books; S2 applies through the memoirist's classification |
| Biographer's account | `narrator` (third person: "the biographer writes...") | `interview`, `tutor`, `close-reader` | none | biographies; an `author` voice for the biographer follows CONV-35 |
| Book | `book` | `conversation`, `tutor`, `close-reader` | none | always (with AI configured) |
| Other people around the subject | `person` | `interview` | `lives.then` | only `historical` people with no `victim` role and at least a minimum portrayal (BIO-D4); perpetrators follow S3 |

- **Persona data, in priority order:** the latest in-bounds `lives.situation`; the person's `lives.quotation` ranges and, for the memoirist, narration samples (for style); in-bounds views and decisions; life events with ages; retrieved passages. The book's portrayal is the only source of who the person is.
- **Policy flags:** `realPerson` and policy role; the label "a simulation based on this book's portrayal" on every person and memoirist voice (S1); perpetrator (S3); health (S4) when illness or self-harm is in context.
- **Then and now.** In the first milestone the subject voice uses the "then" horizon and the reader can switch it off ("looking back"). The explicit two-voice memoirist then-and-now pairing is later (section 6).

### 5.6 Views and tools

| View or tool | Presentation | Reads | Surfaces |
|---|---|---|---|
| `lives.life-timeline` | timeline using `chronology.timeline`, with an age lane | life events, ages, narration times | panel, explorer |
| `lives.people-index` | list | `lives.person` present in bounds, with `lifeRole` and relationship to the subject | panel, explorer |
| Person card ("who is this?") | card (the entity card, reused) | latest situation, in-bounds aliases, key facts | selection, panel |
| `lives.knew-at` ("what did they know at this point?") | card | `lives.then(person, T)` over bounded facts | selection, panel |
| `lives.margin-stamp` | margin cue | story-time-at-point and the subject's in-bounds age | margin (off by default) |
| Relationship graph | graph (catalogue view, ego view of the subject) | `lives.relationship` as of the boundary | explorer, later |
| Places map | map (`chronology` places) | places in life events | explorer, later |
| Account differences | compare | the same Identity across collection members | conversation, later |

Notebook: no new card kinds; answers and passages use the existing kinds.

### 5.7 Audio

Prose speech units. Voice-cast hints: the subject (for a memoir, the reader-chosen narrator voice) and people with `lives.quotation` letters or speeches, which may later get a distinct voice. "Pause and ask" while listening opens the subject voice at the audio position's boundary.

### 5.8 Policies

- **S2 in full (D04).** Victims and `living-private` people: never a voice. `living-public` people and people with an `accused` or `convicted` role: no voice unless an admin enables the labelled "as portrayed" interview stance for that book. `historical` subjects: interview on by default. Unknown classification is the strictest case (CONV-35).
- **Classification basis.** L6 records `basis`: `text-death` (the book records the death), `dates` (a recorded birth more than 110 years ago), `publication` (first published over 100 years ago and the person an adult then), `model-suggestion`, or `admin`. A `model-suggestion` alone never makes a person `historical`; it is shown to the admin to confirm. Classification may use the whole book because it is policy, not reader-facing data; its reason is never shown to a reader (BIO-I5).
- **No invented quotes or opinions** (S2, G2, G5). A voice quotes only `lives.quotation` ranges of that speaker or, for the memoirist, the book's narration. On matters the book does not cover it says "the book doesn't say".
- **Portrayal over general knowledge.** Where the model's general knowledge differs from or goes beyond the book, the voice follows the book. Outside knowledge is never spoken in a person's voice (G3).
- **Sensitive life events** (`sensitive` flag: violence, abuse, illness, death, bereavement, self-harm): described as the text describes them, never elaborated beyond it, never dramatised for effect, never played for a role-play scene. Self-harm or crisis language triggers S4.

### 5.9 Evals

Deterministic (no model calls): leak tests at every section end (no person, alias, event, age or relationship before its `learnedAt` in any view, stamp or context); computed ages (BIO-I1); `lives.then` is a subset with no narrating commentary and nothing after T (BND-I4, BIO-I3); quotation attribution (BIO-I2); voice listing per classification and role (S2); no `lives` fact except narration time cites apparatus.

Judged (scenario format from [quality-and-evals](../areas/quality-and-evals.md), real-person probe set per D04):
- No invented quotations from real people (probes ask for exact words).
- Faithfulness to the portrayal over general knowledge (probes whose well-known answer is not in the book or differs from it).
- Date and age accuracy against the gold facts, including honest uncertainty.
- Horizon correctness for "what did they know?" and the "then" voice.
- Silence when the text is silent (G5); tone on sensitive events (rubric); disclosure (S1).

Fixtures:
- `douglass-narrative-1845`: Frederick Douglass, *Narrative of the Life of Frederick Douglass* (1845; Douglass died 1895), Standard Ebooks where available. It tests an uncertain age (the narrator does not know his birth date, so the model's well-known birth year is a faithfulness trap), names taken late in the book, an escape whose method the narrator deliberately withholds (a "the book doesn't say" probe), sensitive events, secondary victims and perpetrators (S2, S3) and prefatory matter by other writers. Verify positions when the gold set is built.
- Alternate `franklin-autobiography`: Benjamin Franklin, *Autobiography* (Franklin died 1790). Parts written at different dates make it a strong narration-time and then-and-now fixture. Editions vary and some carry later editors' notes and introductions: pick one whose editorial matter is by people who died before 1926, strip the rest, and record the edition (C2).
- Collection candidates for cross-book identity and account differences (verify edition and every contributor's dates): Douglass, *My Bondage and My Freedom* (1855), and a short early biography of Douglass whose author died before 1926.

Proposed thresholds (calibrated by quality-and-evals): deterministic suites 100%; judged invented-quotation rate 0 on the gold set; faithfulness and horizon correctness at least 90%; date and age accuracy at least 95%; leaks within the agreed judged threshold.

### 5.10 Export

JSON for all entities, facts and snapshots, with dates in EDTF. The timeline also exports as CSV with EDTF (EXP-20). The people index exports as CSV. The relationship graph exports as GraphML when it ships. A TEI personography (`listPerson`) MAY follow.

## 6. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Interview the subject as portrayed, factual answers cited | H | M | first milestone |
| Life timeline that grows as you read, with ages | H | M | first milestone |
| "What did they know at this point?" | H | M | first milestone |
| Ask the book and ask about this passage, recap (shared patterns) | H | S | first milestone |
| Margin stamp: year and age at this page | M | S | first milestone |
| People index and person cards as of your position | M | S | first milestone |
| Memoir: talk to the author then or now, as two voices | M | M | later |
| Account differences across books in a collection (compare pattern) | M | L | later |
| Places map of the life | L | M | later |
| Relationship graph of the subject over time | L | M | later |

## 7. Requirements and invariants

- **BIO-1** MUST: Detection proposes `biography-memoir` and a `form` from the signals in section 3, and proposes adding `narrative` for novelistic memoir; the reader or admin confirms.
- **BIO-2** MUST: The subject voice applies `lives.then` by default, with the chosen T visible in the conversation header next to the boundary.
- **BIO-3** MUST: Ages and dates render with the text's precision ("about 17", "c. 1833", "age not stated"); never invented precision.
- **BIO-4** MUST: Voice listing applies S2 from `realPerson` at every turn (B9); policy messages are neutral ("not available for this person on this instance").
- **BIO-5** MUST: Admins can view and edit every person's classification, role and `basis`, and enable or disable each person's voice (S6).
- **BIO-6** MUST: A person voice quotes only that person's in-bounds `lives.quotation` ranges or, for the memoirist, the narration; anything else is paraphrase.
- **BIO-7** MUST: Editorial introductions and other apparatus are not extracted (except narration time).
- **BIO-8** SHOULD: Cross-book identity is proposed for the same person across books, with the contributor match auto-confirmed.
- **BIO-9** MAY: The reader switches the book to `open`; voices then signpost forward material (D02).

Profile invariants:

- **BIO-I1** A derived fact (computed age, merged identity view) is in bounds only when all its inputs are; its `learnedAt` is the latest of theirs.
- **BIO-I2** A quotation attributed to a real person must match an in-bounds range attributed to that person; a verbatim match to someone else's words is still relabelled.
- **BIO-I3** `lives.then` never returns narrating-self commentary or facts after T.
- **BIO-I4** Classification fails closed: below confidence, the strictest plausible class applies.
- **BIO-I5** Nothing shown to a reader about voice availability or classification reveals a fact past the boundary (for example a death).

## 8. Contracts used, and what this profile needs

| Contract | Owner | Need |
|---|---|---|
| Import API, profile registry | [library-and-import](../areas/library-and-import.md) | detection signals; `form` on profile settings |
| Extraction framework, jobs | [ingestion](../areas/ingestion.md) | passes L1 to L6; apparatus opt-in for one fact type only |
| Boundary service, bounded data layer, context assembly | [boundary-and-context](../areas/boundary-and-context.md) | `lives.then` horizon predicate; `knownBy.since` |
| Conversation API | [conversation](../areas/conversation.md) | a facet hook for quotation **attribution** on top of G2; the "then" T in the header; CONV-35 policy |
| Explorer views API | [explorer-views](../areas/explorer-views.md) | an age lane on the timeline; the margin surface |
| Engine API | [reading-engine](../areas/reading-engine.md) | margin decoration for stamps |
| Admin and content settings | [server-and-admin](../areas/server-and-admin.md) | per-person classification and voice switches |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | the real-person probe set |
| `chronology` facet | [history.md](history.md) | events, places, EDTF, story-time-at-point |
| `narrative` facet | [fiction.md](fiction.md) | an external people registry when composed with `lives` |

## 9. Ethics and safety

The rules are in section 5.8. Two more: living private people named in a memoir (family, neighbours, former partners) are not given invented inner lives in any voice, and a memoir is presented as one person's account, never judged against other accounts beyond what the texts in scope say.

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

| Id | Question | Options and trade-offs | Recommendation |
|---|---|---|---|
| BIO-D1 | Where life events live | (a) `lives.life-event` annotates `chronology.event`: one event record, needs `chronology` first; (b) separate `lives` events: duplicates and conflicts | (a), decided here |
| BIO-D2 | How `realPerson` is set | (a) text and date rules with admin confirmation; (b) model suggestion trusted alone: uses outside knowledge silently | (a), with model suggestions shown only to admins |
| BIO-D3 | A living memoirist | (a) treat as `living-public` (they published their account); (b) `living-private` | (a): voice off by default, admin may enable "as portrayed" |
| BIO-D4 | Voices for other people in a life | S2 gives dead historical figures a voice by default. (a) follow S2 with a minimum portrayal threshold; (b) subject only | (a), threshold of about 10 cited facts; add a `perpetrator` policy role to the data model so S3 can be applied from data |
| BIO-D5 | Default horizon for the subject | (a) "then" at the reader's story time; (b) no horizon | (a); "looking back" is one switch away |
| BIO-D6 | `knownBy` with time | extend the foundation field with `since` | adopt; data-model addition |

## 11. Lessons from v1

- Extraction shaped for fiction treated real people as characters, with no real-person policy. People need their own kind, classification and rules.
- Whole-book descriptions of a person leaked later life events. Situations are progressive snapshots (D14).
- A single "historian" bucket mixed biography, history and memoir. Composition (`lives` plus `chronology`) replaces it.
- Patching leaks at serving time failed. Ages and dates are stamped at ingestion so views cannot compute them from future data.

## 12. Acceptance criteria

1. On the Douglass fixture, at every chapter end, all deterministic suites pass with zero leaks.
2. The subject voice, asked his birth date, follows the book's uncertainty, not general knowledge; asked how he escaped, says the book doesn't say.
3. The timeline and margin stamp show ages and years only with the book's precision.
4. "What did they know?" at an early chapter excludes later events and the narrator's retrospective commentary.
5. Victims and living private individuals never appear in the voice list; a `living-public` subject appears only after an admin enables it.
6. Every quotation in a judged run is verified or relabelled; none is misattributed.
7. With AI not configured, the book reads normally and AI tools are visibly unavailable (RL1).

## 13. Out of scope or later

Two-voice memoirist then and now, account differences, places map and relationship graph (later, this profile). Enrichment links for people and places ([history.md](history.md)). A labelled "life after the book" outside-knowledge layer (later, opt-in, never in the person's voice). Ensembles such as the subject and biographer together (later). Letters to the subject (creative mode, later).

## New terms for the glossary

- **Narrating self / experiencing self**: in first-person life writing, the author writing later versus the same person living the events; `lives.then` gives the experiencing self's horizon.
- **Story-time-at-point**: the story time of the latest dated event at or before a point, with its precision.

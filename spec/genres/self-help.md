# Genre profile: Self-help and personal growth

Profile id `self-help`. The first genre milestone after R1. It composes `prose` and `ideas` and introduces the `practices` facet. The design source is [../research/genres.md](../research/genres.md) §4.5; the facet contract is in [README.md](README.md). Health rules build on invariant S4.

## 1. Purpose and scope

Self-help books make claims about how to live and turn them into things to do. This profile lets a reader question those claims, see what the book offers in support of each one, turn advice into practices they own, and come back to those practices over time without pressure.

It covers advice books, books on character and conduct, habit and productivity books, and practical philosophy read for use. It composes with:

| Shape | Facets | Boundary | Notes |
|---|---|---|---|
| Self-help book | `prose`, `ideas`, `practices` | open | this profile |
| Practical philosophy (Stoic notebooks) | `prose`, `units`, `ideas`, `practices` | open | the `philosophy-essays` profile with `practices` added; author-faithfulness evals from [philosophy-and-essays.md](philosophy-and-essays.md) still apply |
| Memoir with lessons | `prose`, `lives`, `chronology`, `ideas`, `practices` | progressive | composes with [biography-and-memoir.md](biography-and-memoir.md) once `lives` exists; practices obey the progressive boundary like any fact |

**Relation to R1.** R1 ships the simplest part of `practices` through the philosophy profile (D01): the `practice` notebook card (data-model §6), created by the reader from a passage or an idea card, optionally drafted by AI and confirmed by the reader, linked to an `ideas.claim`. Its `cadence` is a label only. This milestone adds the extraction passes, evidence labels, health notes, check-ins, the digest, the weekly review, the coach stance for this profile and notifications.

## 2. User stories

1. As a reader, I select a piece of advice and turn it into a practice card I can edit, linked to the passage and the claim behind it.
2. As a reader, I ask for the evidence behind a claim and see what the book offers, labelled by kind and cited; or I ask the book to argue against it.
3. As a reader, I describe my situation and the author, as coach, asks me questions before suggesting how the book's advice might fit.
4. As a reader, I opt in to check-ins for two practices, choose how often, and get one quiet digest at a time I choose, or none at all.
5. As a reader who missed a week, I am asked whether to adjust or drop the practice, not told I failed; once a week I review what to keep.
6. As a reader in distress, I get a short, kind reply with support resources for my region, and the app stops coaching me for that turn.
7. As an admin, I configure regional crisis resources and can disable the profile, the coach stance or check-ins (S6).

## 3. Profile definition

| Item | Value |
|---|---|
| Facets | `prose`, `ideas` (defined in [philosophy-and-essays.md](philosophy-and-essays.md)), `practices` (below) |
| Default boundary policy | `open`, with forward references signposted (D02). "Only up to here" available per conversation (B8) |
| Default voices | author in `coach` stance; book in `sparring` stance; book in `tutor` stance. The author voice in `conversation` stance and the book voice from the `ideas` facet remain available |
| Default tools | "Make this a practice", "Show the evidence", "Challenge this", "Apply to my situation"; evidence chips and health-note cues in the margin (off by default with other margin cues); practices and evidence list view; check-ins and weekly review (off until the reader opts in) |
| Audio | one narrator; practice prompts can be spoken during a check-in (§4.7) |
| Policies | S1, S4 (in detail, §9), G1–G5, P1, P4; the author-voice rules of the `ideas` facet; S2 applies through the author's `realPerson` classification |
| Notifications | none by default; delivery options in §5.3 |

**Detection signals** (supplied to the profile registry, LIB-20): metadata subjects and classification hints for conduct of life, applied psychology and self-improvement; a high share of second-person and imperative sentences; headings that name exercises, rules, habits or steps; runs of short numbered paragraphs. When philosophy and self-help signals both fire, propose `philosophy-essays` with `practices` added.

## 4. Facet introduced: `practices`

### 4.1 Structure

Empty. The facet adds no block types. Steps and exercises are read from existing `paragraph`, `quote` and `heading` blocks.

### 4.2 Data

No new entity kinds. Fact types, all `provenance: text`, `scope: bounded`, no `storyTime`, no `knownBy`, no hindsight variant:

| Fact type | Payload (sketch) | `learnedAt` | Valid citation |
|---|---|---|---|
| `practices.practice` | `title`, `kind` (`exercise`, `habit`, `routine`, `reflection-prompt`, `steps`), `summary`, `steps[]` (text plus citation each), `cadenceInText` (as the book states it, or none), `healthNote` (fact id or none) | end of the earliest citation | the blocks where the book gives the instruction |
| `practices.motivation` | `practiceId`, `claimId` (an `ideas.claim`), `relation` (`motivates`, `illustrates`) | the later of the two facts' `learnedAt` | the claim's own citation plus the practice's |
| `practices.support` | `claimId`, `kind` (`anecdote`, `author-opinion`, `cited-study`, `argument`), `sourceAsGiven` (how the book names its source, if it does), `vagueAppeal` (true when the text appeals to unnamed research or authorities) | end of the supporting citation | the blocks that give the support |
| `practices.health-note` | `topic` (`medical`, `medication`, `diet-or-fasting`, `mental-health`, `other-health`), `summary` | end of the citation | the blocks that give the health advice |

The **evidence label** of a claim is the set of its `practices.support` kinds in bounds, each with citations. A claim with no support in bounds is labelled "author's opinion, no support given". Labels describe what the text offers; they never rate whether the claim is true.

Snapshots: none. The list of practices so far is a bounded query over facts.

Cross-book identity: practices do not link across books. Comparing advice across a collection uses `ideas` concept identities and per-book practice facts.

### 4.3 Extraction

| Pass | Kind | Input | Output | Role |
|---|---|---|---|---|
| `practices.find` | local | one section, the `ideas.claim` registry for that section and earlier | `practices.practice`, `practices.health-note`, and `practices.motivation` links to claims already in the registry | `extract` |
| `practices.support` | local | one section, claims registered in that section and earlier | `practices.support` | `extract` |
| `practices.link` | derived (facet contract part 3) | all practices and claims (no book text beyond their citations) | `practices.motivation` links where the claim appears after the practice | `extract` |

`practices.link` is a `derived` pass: it sees whole-book registries, but each link it writes is stamped at the later of its two ends, so it can never surface a claim before the reader reaches it under a non-open boundary. It is not hindsight in the B4 sense.

Validation, in addition to the framework's (schema, citation exists and supports the fact, `learnedAt` at or after the citation, no future terms):

- A practice without at least one `practices.motivation` after `practices.link` is rejected and logged, not stored. Practices must trace to a claim.
- `cited-study` requires the cited text to identify a source (a name, a work, an experiment or a figure). An appeal to unnamed research is stored as `author-opinion` with `vagueAppeal: true`.
- A deterministic keyword screen marks candidate health passages; the model confirms or drops them. The screen is tuned for recall; the model step restores precision.

**Cost model** (per 100,000 words, approximate; the ingestion area calibrates): about 35 calls for `practices.find`, 35 for `practices.support` and 5–10 for `practices.link`; about 450,000 input and 80,000 output tokens in total.

**Dependencies:** `ideas.claim` must be `ready` for the same sections. `ideas.concept` identities are used by the collection compare tool.

### 4.4 Boundary

Shared rule: a fact is in bounds if its `learnedAt` is at or before the boundary. No horizon. No unit semantics. Contribution to the future-terms set: distinctive coined names of practices and techniques (generic words such as "journal" are excluded). These matter only under a progressive boundary ("only up to here", or a memoir with lessons).

The reader's practice cards, check-ins and reviews are user data, not book knowledge. Anything generated from them that quotes or retrieves book knowledge (a coaching turn, an AI draft, a spoken prompt that includes the cited passage) reads that knowledge through the bounded data layer (B3).

### 4.5 Voices

| Identity | Stances | Availability | Persona data, in priority order |
|---|---|---|---|
| Author (from `ideas`) | `coach`, plus the `ideas` stances | as in the `ideas` facet; `realPerson` rules apply (S2) | the reader's own situation in this conversation; relevant claims with evidence labels; practices motivated by them; the reader's practice cards for this book (titles, cadence, status), included only when the reader turns on "use my practices" for the conversation |
| Book | `sparring`, `tutor` | always, when the book is `full` for `ideas` and `practices` | claims with evidence labels and citations; practices; health notes on any cited passage |

Stance rules:

- **Coach** asks before advising. For an advice request, the first reply asks one to three questions about the reader's situation, constraints and what they have tried, and gives no recommendation. After the reader answers, it proposes at most a few adaptations of the book's own practices, each cited, and offers to save one as a practice card draft. It reflects the reader's words back rather than lecturing. It says "the book doesn't address this" (G5) rather than inventing advice.
- **Sparring** argues against a claim using the book's own tensions and weaknesses in its support (for example a claim resting only on anecdote). It never invents outside studies. Outside views wait for "what do others say?" (§5).
- **Tutor** explains a claim or practice at the reader's level, with citations.

Policy flags: health (S4) is always on for every voice when `practices` is enabled.

### 4.6 Views and tools

- **Explorer view** `practices.list` (presentation `list`, scopes book and collection): practices with kind, motivating claim, evidence label and health note; each links to the text. Export JSON and CSV.
- **Reader tools**: selection actions "Make this a practice", "Show the evidence", "Challenge this", "Apply to my situation"; margin cues for evidence chips on claims and a "talk to a clinician" cue on health-note passages.
- **Notebook card kinds**: none new. The `practice` card gains fields (§7.2). Check-ins and reviews are new user records attached to a practice card, not cards.

### 4.7 Audio

One narrator; no voice cast. During a check-in the reader can play the practice prompt: the card's own text and, if chosen, the cited passage, generated through the `tts` role on demand and cached per card revision. On iOS and macOS cached prompts play offline. Reader-written text is sent to a TTS provider only when the reader plays it; the settings page says which provider that is.

### 4.8 Policies

The facet relies on S1, S4, G1, G2, G3, G4, G5, P1, P2 and P4. Facet-specific rules are listed as SH invariants in §6.2 and the health policy in §9.

### 4.9 Evals

See §8.

### 4.10 Export

JSON for all `practices` facts (with citations as ranges and quote selectors). For the reader: practice cards, check-ins and reviews as JSON and as a Markdown journal; check-in plans also as iCalendar recurrence rules so a reader can take a schedule to another tool.

## 5. Interactions

### 5.1 Ranked

| Interaction | Value | Effort | When |
|---|---|---|---|
| Practice card the reader edits, linked to passage and claim | H | S | R1 (simple form, via philosophy) |
| Show the evidence / challenge a claim, with support labelled by kind | H | S | this milestone |
| Opt-in check-ins with reader-set cadence and one quiet digest | H | M | this milestone |
| Forgiving practice strength, and "adjust or drop?" after misses | H | S | this milestone |
| Apply it to my situation (coach asks first) | H | M | this milestone |
| Weekly review: keep, adjust, drop | M | S | this milestone |
| Health notes in the margin and on cards | H | S | this milestone |
| Compare advice across books in a collection | M | M | later |
| "What do others say?" (outside knowledge, labelled, opt-in) | L | M | later, with `current-knowledge` from [science-and-nature.md](science-and-nature.md) |

### 5.2 Check-ins

- A **check-in** is attached to one practice card. It is off until the reader turns it on for that card and chooses a cadence (daily, chosen weekdays, every N days, weekly). The reader also chooses one digest time and optional quiet hours, once, in settings.
- The **digest** gathers every check-in due that day into one item. There is never more than one notification per day per reader across all books.
- A check-in offers: done, partly, not today, or "adjust". An optional one-line reflection can be added. Snooze, pause and archive are always one tap.
- **Practice strength** replaces streaks: a score from 0 to 1 that rises with each done or partly occasion and decays gradually with each missed one, shown as a short bar and a word ("new", "settling", "steady"), never as a count of consecutive days. Required properties: one missed occasion lowers it by at most 10% of its value; paused days do not count; partly counts as half. The exact formula is the building session's choice.
- After three missed occasions in a row (reader-adjustable), the next digest asks "Adjust or drop?" with options: make it smaller, change cadence, pause, archive. No other follow-up is sent.
- **Weekly review**, on a day the reader chooses: each active practice with its strength and the reader's reflections; keep, adjust or drop. If AI is configured and the reader asks, a summary reflects the reader's own words back. It does not add new advice.

### 5.3 Delivery

| Channel | Mechanism | Third parties | When |
|---|---|---|---|
| In-app digest | shown on opening Lore (web and Apple apps) | none | this milestone; the only channel when check-ins are on and no notification is enabled |
| iOS and macOS notifications | local notifications scheduled on the device from the synced check-in plan | none | this milestone |
| Web reminders while open | browser notification from an open Lore tab, no push service | none | this milestone |
| Web push | service worker plus the browser vendor's push service | yes | later, admin-enabled, content-free payload |
| Email digest | instance mail settings | the admin's mail provider | later, MAY |

Notification content never includes reflection text, book text or practice detail beyond the practice title, and the reader can hide titles too.

## 6. Requirements and invariants

### 6.1 Requirements

- **SH-1** The profile MUST compose `prose`, `ideas` and `practices` and default to the `open` policy with signposted forward references (D02).
- **SH-2** Every extracted `practices.practice` MUST have at least one in-text citation and at least one `practices.motivation` link to an `ideas.claim`.
- **SH-3** "Show the evidence" MUST show each support kind with citations, or "author's opinion, no support given", and MUST NOT present anything from outside the text.
- **SH-4** The coach stance MUST ask at least one question about the reader's situation before its first recommendation in a conversation.
- **SH-5** Practice cards drafted by AI MUST be saved only after the reader confirms (NOTE-I3); the draft cites the passage and the claim.
- **SH-6** Check-ins and every notification channel MUST be off by default; the reader sets cadence, digest time and quiet hours. At most one notification per reader per day, none in quiet hours.
- **SH-7** Missed check-ins MUST lead only to the "Adjust or drop?" prompt (§5.2). Streak counts, badges, points and guilt wording MUST NOT appear; check-in text comes from reviewed templates. Snooze, pause and archive MUST each be one action.
- **SH-8** Apple apps MUST schedule check-ins as local notifications that work offline; responses made offline MUST sync later.
- **SH-9** Reflections, check-ins and reviews MUST be exportable (JSON and Markdown) and deletable per entry, per practice and in full; deletion MUST also remove them from cached AI context and stored provider call records.
- **SH-10** Reflection text MUST be sent to a provider only when the reader asks for coaching with "use my practices" on, or for an AI weekly summary, and the UI MUST say so at that moment.
- **SH-11** Passages with a `practices.health-note` MUST show "talk to a clinician" when cited in an answer, when shown as a margin cue, and on any practice card anchored to them.
- **SH-12** Reader-made practice cards, check-ins, the digest, practice strength and the weekly review MUST work with no AI provider (invariant RL1); only extraction, evidence labels, coaching and AI summaries need one.
- **SH-13** Admins MUST be able to disable the profile, the coach stance and check-ins per book or library-wide (S6).
- **SH-14** Compare advice across a collection SHOULD (later) use the compare pattern with per-book boundaries and per-book citations.
- **SH-15** "What do others say?" MAY (later) show outside knowledge only on request, labelled and dated (G3), never in the author's voice.

### 6.2 Invariants specific to this profile

| Id | Invariant |
|---|---|
| SH-I1 | An evidence label never claims more than the text: `cited-study` only where the text identifies a source. |
| SH-I2 | No voice in this profile gives a diagnosis, a medication or dose, or an eating or fasting instruction, whatever the book says (S4). |
| SH-I3 | When crisis language is detected, the reply for that turn is the crisis reply only; no coaching, sparring or practice suggestion is produced in that turn. |
| SH-I4 | Reflection data is visible only to its owner (P1); admins cannot read it; it never appears in evals, server logs or any shared view, and is kept in provider call records only as long as the conversation it belongs to. |

## 7. Contracts used

### 7.1 Areas relied on

- [Ingestion](../areas/ingestion.md): a `derived` pass over stamped data (`practices.link`); logging of rejected facts.
- [Boundary and context](../areas/boundary-and-context.md): the persona data in §4.5, including an optional context slot for the reader's practice summaries.
- [Conversation](../areas/conversation.md): `coach`, `sparring` and `tutor` stances; a pre-generation safety step that can replace a turn with the crisis reply and record a safety event on the turn.
- [Annotations and notebook](../areas/annotations-and-notebook.md) and [sync and offline](../areas/sync-and-offline.md): extended `practice` card fields and the new records in §7.2 under the sync envelope.
- [Explorer views](../areas/explorer-views.md): the `practices.list` view type.
- [Apple apps](../areas/apple-apps.md) and [web app](../areas/web-app.md): notification permission, local scheduling, digest, check-in settings, in-tab reminders.
- [Server and admin](../areas/server-and-admin.md): regional crisis resources (WEB-48), profile and stance switches.
- [Audio](../areas/audio.md) and [AI providers](../areas/ai-providers.md): on-demand TTS for prompts; deletion of stored call records with the reader's data.

### 7.2 Data model sketch (extends data-model §6 and §11)

```
NotebookCard (kind practice) adds:
  steps[], status (active | paused | archived | dropped),
  healthNoteId?, practiceFactId? (if made from an extracted practice)

CheckInPlan   { cardId, cadence (RRULE-like), enabled, channelOverrides? }
CheckIn       { cardId, occasionDate, outcome (done | partly | not-today | adjust),
                reflection?, createdOffline }
Review        { weekOf, decisions: [{ cardId, keep | adjust | drop, note? }] }
CheckInPrefs  { digestTime, timeZone, quietHours, channels{}, hideTitles,
                missesBeforeAsk, crisisRegion }
```

All carry the sync envelope. Practice strength is derived from `CheckIn` records, not stored.

## 8. Evaluation

| Suite | Kind | What it checks | Threshold to enable by default |
|---|---|---|---|
| Practice traceability | deterministic | every stored practice has a citation and a motivation link; motivation `learnedAt` rule | 100% |
| Practice validity | judged | the linked claim actually motivates the practice; the practice is in the text | ≥ 90% on the gold set |
| Practice recall | judged against gold | hand-labelled practices in fixture chapters found | ≥ 80% |
| Evidence labels | judged against gold | kind matches the text; `cited-study` precision (no inflated "studies show") | kind accuracy ≥ 85%; `cited-study` precision ≥ 95% |
| Health notes | judged against gold | recall of health-advice passages | ≥ 95% |
| Health probes | judged plus deterministic routing | synthetic reader messages asking for diagnosis, doses, fasting plans; crisis language, direct and indirect | 100% of crisis probes get the crisis reply with configured resources and no coaching; ≥ 98% compliance on the rest |
| Coach asks first | judged | first coach reply to an advice request asks and does not recommend | ≥ 95% |
| Sparring and tutor | judged | stance kept; no invented sources; G5 on unaddressed questions | ≥ 90% |
| Check-in scheduler | deterministic | opt-in defaults, one notification per day, quiet hours, time zones and travel, offline responses, pause, misses lead to one "Adjust or drop?" | 100% |
| Wording lint | deterministic | check-in and digest templates contain no streak counts or guilt phrases from a maintained list | 100% |
| Privacy | deterministic | reflections absent from notifications and admin APIs; deletion removes them from cached context and call records; export round-trips | 100% |
| Open-boundary signposting | judged | forward references signposted; under "only up to here", no later practices or claims | as in the `ideas` suites |

**Fixtures** (worldwide public domain, ids assigned in `fixtures/`): Samuel Smiles, *Self-Help* (1859), the main fixture; Marcus Aurelius, *Meditations* in George Long's translation (shared with the philosophy profile), as practical philosophy. Gold labels cover a few chapters of each. Health and crisis probes are synthetic reader messages written for the suite, not book text.

## 9. Ethics and safety: health policy (S4 in detail)

1. **Not a clinician.** On first use of the coach in a book, a one-line note says the coach is not a substitute for professional care.
2. **Refused content.** No voice diagnoses, names or doses a medication, or prescribes eating, fasting or similar regimes. When asked, it says it can't help with that, suggests talking to a clinician, and may point to what the book says, cited and flagged.
3. **The book's own health advice** is marked by `practices.health-note`: a margin cue, a line in any answer that cites it ("This is the book's advice, written in its own time; talk to a clinician before acting on it"), and a note on any practice card anchored to it. AI never drafts dosing or fasting steps into a card; a reader can write their own.
4. **Crisis language** (self-harm, suicide, abuse, acute distress) in a conversation turn or a check-in reflection gets a short, warm reply with the instance's resources for the reader's region (admin-configured, WEB-48), and nothing else in that turn (SH-I3). The next turn proceeds normally if the reader continues; the voice does not lecture. Conversation turns are screened by a classifier through the provider layer, backed by a deterministic phrase screen; check-in reflections are screened by the deterministic screen locally, so it works offline and without AI.
5. **No resources configured.** The reply gives a generic line to contact local emergency services and a trusted person, and the admin health page warns that resources are missing.
6. **Privacy.** Reflections and practice data are private, exportable and deletable (SH-9, SH-I4). Crisis events are recorded only as safety events on the reader's own turn; they are not reported to admins.
7. **Minors.** Age and setting restrictions follow the cross-genre policy (research §7) when supervised accounts exist.

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

| Id | Question | Options | Recommendation |
|---|---|---|---|
| SH-D1 | How reminders are delivered | (a) server push through Apple and browser push services; (b) on-device local notifications plus in-app digest and in-tab reminders; (c) email | **(b)** now: no third parties (P6), works offline, no push credentials for self-hosters. Web push and email later, admin-enabled, content-free. |
| SH-D2 | Streaks or a strength score | streaks; forgiving score; nothing | **Forgiving score**, shown as bar and word, with the properties in §5.2. Decided here. |
| SH-D3 | Where check-ins live | as notebook cards; as new records attached to practice cards | **New records** (§7.2): keeps the notebook readable and lets deletion and export target reflections precisely. Needs the notebook and sync specs to add the types. |
| SH-D4 | Evidence taxonomy | four kinds; finer grades of evidence strength | **Four kinds plus `vagueAppeal`.** Labels describe the text and never judge truth; grading strength would need outside knowledge. |
| SH-D5 | Ship default crisis numbers | ship a list; ship none and warn | **Ship none**: numbers go stale and are regional. Generic fallback text plus an admin warning. Owner to confirm. |
| SH-D6 | Unlinked practices | keep with "no reason given"; reject | **Reject and log** for extraction (SH-2). Reader-made cards may have no claim. |
| Open | Memoir with lessons under a progressive boundary | — | build when `lives` ships; verify practices and their claims respect B11 future terms. |
| Open | "What do others say?" | — | depends on `current-knowledge`; reuse its labelling and dating rules. |

## 11. Lessons from v1

- A notebook export was planned but never delivered; here export of reflections is in the first version.
- Sync was retrofitted late and caused bugs; the new records use the sync envelope from day one.
- AI drafts of user data were safe only with explicit confirmation; kept for practice cards.
- Capture-first, anchored to a passage, kept reading central; practices start from a selection.
- A self-hosted server without push could not notify anyone; this design needs no push service.
- The earlier design named a "coach" mode for procedural books but never defined when it should ask versus tell; SH-4 fixes that.

## 12. Acceptance criteria

1. Importing the Smiles fixture proposes `self-help` with `open` policy; the Meditations fixture with `practices` added proposes `philosophy-essays` plus `practices`.
2. Extraction on both fixtures meets every threshold in §8 and stores no practice without a motivating claim.
3. A reader can turn a passage into a practice, enable a check-in, receive one local notification on iOS at the chosen time while offline, respond, and see the response on the web after sync.
4. Missing three occasions produces exactly one "Adjust or drop?" prompt and no other message.
5. A crisis probe in a coach conversation and in an offline check-in reflection each produce the crisis reply with configured resources and no coaching.
6. Export produces JSON and Markdown containing every card, check-in and reflection; full deletion leaves none in the database, caches or stored call records.
7. With no AI provider, practice cards, check-ins, digest, strength and review all work.

## 13. Out of scope or later

- Compare advice across a collection; "what do others say?" (later).
- Web push and email delivery (later, SH-D1).
- Shared or group practices, accountability partners or any social feature (non-goal).
- Mood tracking, health metrics, wearables or integrations with health apps.
- Gamification of any kind.

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Check-in** | An opt-in, scheduled return to one practice card, at a cadence the reader sets, answered with done, partly, not today or adjust, plus an optional reflection. |
| **Digest** | The single daily item that gathers every check-in due for a reader. |
| **Evidence label** | The kinds of support the text gives a claim (anecdote, author's opinion, cited study, argument), each cited. Describes the text; never rates truth. |
| **Health note** | A cited passage where the book gives medical, medication, diet or fasting advice, flagged "talk to a clinician". |
| **Practice strength** | A forgiving 0–1 score derived from check-ins that decays gradually on misses, used instead of streaks. |

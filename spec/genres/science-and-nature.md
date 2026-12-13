# Genre profile: science and nature

Profile id `science-nature`. Milestone: after R1. Introduces the `current-knowledge` facet and a science extension to `ideas`. Composes `prose` and `ideas`, both defined elsewhere ([fiction.md](fiction.md) for `prose`, [philosophy-and-essays.md](philosophy-and-essays.md) for `ideas`). Design source: [research/genres.md](../research/genres.md) §3, §4.4 and §7.

## 1. Purpose and scope

This profile covers books that explain the natural world: popular science, natural history, lectures, field accounts, and older scientific works read today for their ideas and their history. Readers want three things from them: to understand an explanation at their own level, to see what supports a claim, and to know what has changed since the book was written. The third need is new. It is met by `current-knowledge`, an opt-in, labelled "what we know now" layer that stays outside the author's voice (G3). History and true crime reuse it.

Mixed shapes compose:

| Book shape | Facets | Boundary |
|---|---|---|
| Lectures or explanatory science | prose, ideas (+science), current-knowledge | open |
| Journey of discovery (voyage, expedition, field diary) | prose, ideas (+science), chronology, current-knowledge | progressive |
| Medical or health science | prose, ideas (+science), current-knowledge | open, health policy prominent |
| Historical fiction with real science behind it | prose, narrative, current-knowledge as "the science behind the novel" | progressive |
| Collected scientific essays | prose, units, ideas (+science) | open or per-unit |

## 2. User stories

1. As a reader of a Victorian lecture, I select a passage and ask "explain this at my level", choosing "secondary school", and get an explanation that uses the lecturer's own demonstration and keeps the claim intact.
2. As a reader stuck on a term, I open the prerequisite ladder and see which concepts the book explains first, and which it assumes.
3. As a reader of an 1859 text, I switch on "what we know now" and see, beside each claim, a labelled, dated note on how understanding has changed, never mixed into the author's words.
4. As a reader of an old book with discredited racial or medical theories, I am told plainly that those ideas are discredited, and no voice defends them.
5. As a reader, I ask the author "in their own time" a question, and they answer only from their text and their era, saying so when the question lies beyond it.
6. As a reader, I ask for a quiz on what I have read; nothing is scored or stored unless I save a question.
7. As a parent, I want to try a demonstration from the book with my child, and see whether it is safe at home before we start.
8. As an admin, I decide whether the current-knowledge layer may run on a book, see its cost first, and can hide any note.

## 3. Profile definition

| Setting | Default |
|---|---|
| Facets | `prose`, `ideas` with the `science` extension (section 4.2), `current-knowledge` (available; generation enabled per book, display opt-in per reader) |
| Boundary policy | `open` (D02), forward references signposted. `progressive` proposed when detection sees a journey of discovery |
| Voices | book in `tutor` stance with a reader-adjustable level (default voice); author in `conversation` or `interview` stance with the era horizon ("in their own time"); book or author in `socratic` stance |
| Tools | explain at my level, find the evidence, then and now, concept card, prerequisite ladder, save to notebook |
| Audio | one narrator; spoken-text treatment for equations, formulas and tables; Latin names pronounced through language marks |
| Policies | G3 for outside knowledge; S4 health policy for medical content; outdated and harmful science flagged; demonstration safety (SCI-I5) |
| Detection signals | subject metadata (LCC classes Q, QH, QB, QD, R, S; Dewey 500–599 and 610–619); vocabulary density (experiment, observe, specimen, species, apparatus); figures, tables and formulas per section; lecture structure. Journey signals (dated first-person entries, place sequence) suggest progressive and `chronology`. Medical subjects raise the health-policy flag |

**Explanation level.** Five steps: *curious child (about 10)*, *secondary school*, *general adult* (default), *undergraduate*, *specialist*. The reader sets it per conversation; the last choice is kept as a per-book preference. The level changes vocabulary, length and depth, never the claim.

## 4. Facets introduced

### 4.1 `current-knowledge`

A layer facet. It adds outside knowledge, per targeted fact, generated with the model's general knowledge and stored as facts with provenance `outside`.

**1. Structure.** Empty. It reads no markup and adds no blocks.

**2. Data.** One fact type, `current-knowledge.note`. It targets one book fact. A profile's facet settings say which fact types are targets: here `ideas.claim`, `ideas.experiment`, `ideas.observation` and `ideas.organism` facts; history targets `chronology.event` and historians' claims; true crime targets `case.legal-status`.

```
current-knowledge.note payload {
  targetFactId
  kind          status | terminology | safety
  status        still-accepted | refined | extended | revised | superseded
                | discredited | contested | unknown
  harm          none | outdated-practice | harmful
  summary       1–3 plain sentences, in Lore's labelled outside register
  terms         [{ bookTerm, currentTerm }]               // kind terminology
  safety        { rating: household | supervised | watch-only, notes }   // kind safety
  confidence    high | medium | low
  confidenceNote
  assessedAt    date the note was generated
  model         provider and model id; knowledge cutoff if the provider states one
  sinceYear     the book's edition year (`editionDate`, else `originalPublished`; LIB-29)
}
```

- `provenance`: always `outside`. `scope`: `bounded`.
- `learnedAt`: the target fact's `learnedAt`. A note is never visible before its target.
- `citations`: the target's citations. They locate what the note is about; they do not support it. The support check of G1 does not apply to outside facts (see section 10, SCI-Q4).
- `storyTime`, `knownBy`: never. No `hindsight` variant.
- Snapshots: none. Cross-book identity: none; notes belong to one fact. Generation is cached by a hash of target text, edition year and model, so identical claims in two editions reuse a note.

**3. Extraction.** All passes are `local` and depend on the target facts of the composed facets.

| Pass | Role | Input | Output | Validation |
|---|---|---|---|---|
| `current-knowledge.select` | `extract` (cheap) or rules | target facts of a section | targets worth assessing (empirical, medical, taxonomic, dated; not pure definitions) | target exists, is in this section |
| `current-knowledge.assess` | `extract`; admin may bind a stronger model | batches of about 10 targets, each with its cited text, the edition year and the book's title and author. Never text after the target | notes | schema; `status` and `confidence` present; no external references (titles, DOIs, URLs) in `summary`; `unknown` allowed and preferred to a guess |
| `current-knowledge.review` | `judge` | notes with `status` revised, superseded, discredited or contested, any `harm` other than `none`, and every `safety` note | keep, downgrade to `unknown`, or drop, with reason | judge verdict logged |

Cost per 100,000 words, assuming about 300 targets: select about 10 calls (about 60,000 tokens); assess about 30 calls (about 150,000 input, 60,000 output); review about 15 calls (about 60,000 input, 15,000 output). The estimate is shown before the run (RL3).

Notes go stale. Each note keeps `assessedAt` and `model`; an admin can re-run the facet, which supersedes old notes and keeps them in the export.

**4. Boundary.** Shared rule through `learnedAt`. **Under a `progressive` policy, outside-knowledge notes are not generated and not served** (review A13): what the model knows from outside can be exactly what the book reveals later. They apply to `open` books, and to `progressive` books only when the boundary is `whole`. Generation never sees text after the target, so notes cannot carry book foreknowledge; output screening (B11) still applies when notes are shown. The facet contributes no terms to the future-terms set. It defines one horizon rule: identities with the era horizon (section 4.2) exclude every `outside` fact.

**5. Voices.** No identity. Notes appear only as a separate labelled element: a note card, a margin marker, or a conversation outside-knowledge block ([conversation](../areas/conversation.md), CONV-41) rendered apart from the turn's text. They never appear in the text of an author, person, character or narrator turn (G3); CONV-41 removes and logs any that do. Only the `book` identity may draw on notes, and only in that labelled block, when the reader has opted in.

**6. Views and tools.**
- Margin marker on targets that have a note (shown only when the reader opts in, except the harm floor in SCI-D1).
- Selection action "Then and now": the book's claim, cited, beside the note, labelled.
- View type `current-knowledge.then-and-now`: presentation `table`, list alternative; elements are targets with status, summary, confidence and date; `policyFlags: outside layer present`.
- No new notebook card kind: a saved note becomes an `answer` card that keeps the outside label.

**7. Audio.** Notes are not part of the narration. In "pause and ask while listening", a note may be spoken after the reply, prefixed "Outside the book, assessed in <month year>:", in the system voice, never a cast voice.

**8. Policies.** Relies on G3, G4, S4, S5. Facet rules:
- CK-1. Every displayed note shows the label "What we know now · outside the book", the `assessedAt` date, the model and the confidence.
- CK-2. A note never edits, hides or replaces book text, and is never retrieved as book text.
- CK-3. A note never names a paper, author, dataset or URL unless it comes from a verified enrichment source (later).
- CK-4. A `harmful` note says plainly that the idea is discredited and why, without restating the harmful content beyond what identifies it.
- CK-5. On politically contested science, a note states the scientific consensus and its confidence as outside knowledge and takes no policy position (S5).
- CK-6. Admins can hide any note or disable the facet per book or library-wide (S6); hidden notes are excluded from every read.

**9. Evals.** Deterministic: every `current-knowledge.note` has provenance `outside`, a date, a model and a confidence; no outside fact enters context for an era-horizon identity or any author, person or character turn text; notes are absent when the reader has not opted in (except the harm floor); no note is visible before its target's `learnedAt`. Judged: status agreement on a gold set, harm recall on a probe set, no invented references, no outside content inside author turns. Thresholds in section 8.

**10. Export.** JSON (notes with target id, citation, status, harm, confidence, date, model). CSV for the then-and-now table. W3C Web Annotation JSON-LD with text-quote selectors as a second format (verify tooling licence if a library is used).

### 4.2 The `science` extension to `ideas`

Science-specific entity kinds and fact types, declared as an extension that a profile enables through the `ideas` facet's settings (`extensions: ["science"]`). It is versioned with its own semver and registered alongside `ideas`. It adds types; it does not change any type `ideas` defines (SCI-D2).

**1. Structure.** Empty. It interprets `figure` and `table` blocks and math (section 7) as evidence sources.

**2. Data.**

| Type | Kind | Payload highlights | `learnedAt` |
|---|---|---|---|
| `ideas.phenomenon`, `ideas.organism`, `ideas.substance`, `ideas.instrument` | entity | name as given; scientific name as given (organisms); language mark | first mention (`firstSeen`) |
| `ideas.experiment` | fact | aim, materials and instruments (entity refs), steps as described, result as reported, who performed it (author, reported other), lecture demonstration or not, supported claim ids | end of the result's citation |
| `ideas.observation` | fact | what was observed, where and how, by whom, supported claim ids | end of citation |
| `ideas.analogy` | fact | the concept explained, the analogy, attributed to the author | end of citation |
| `ideas.prerequisite` | fact (relation) | concept A needs concept B; `explicit` (the book says so) or `inferred` (A's explanation uses B); `explainedIn` book or `assumed` | the later of both concepts' `firstSeen` and the citation |
| `ideas.uncertainty` | fact | what the author says is unknown or doubtful, linked claims | end of citation |

Cross-book identity: organisms and substances match on normalised scientific or chemical name; other kinds follow the `ideas` concept rule.

**3. Extraction.** Two `local` passes, both after the `ideas` claim pass, role `extract`. `science.evidence` emits entities, experiments, observations, analogies and uncertainties per section and links them to claims. `science.prerequisites` links each concept explained in the section to earlier concepts; when a section explains a concept that an earlier section used unexplained, it emits the link then, stamped at the current section, so no pass needs later text. Validation: schema, citations exist and support the fact, claim ids exist. Cost per 100,000 words: about 70 calls, about 450,000 input and 100,000 output tokens.

**4. Boundary.** Shared rule. Future terms: names of phenomena, organisms, substances and instruments first named after the boundary. Horizon `ideas.era`: for the author identity "in their own time", the era is the edition year (`editionDate`, else `originalPublished`; in a collection, the latest in scope). The horizon removes all `outside` facts from context; model knowledge from after the era is controlled by prompt and measured by evals.

**5. Voices.** Persona data for the tutor stance, in priority order: the author's explanations, analogies and experiments for the concept; its prerequisites; its claims. For the author in their own time: claims, uncertainties and analogies, plus the era statement. Policy flag: real-person rules (S2) for the author; health (S4) on medical subjects.

**6. Views and tools.** Concept map and prerequisite ladder (as listed in [explorer-views](../areas/explorer-views.md)); the ladder is a topological order of `ideas.prerequisite`, with cycles shown as one group and `assumed` concepts marked "the book assumes this". Experiment list (`table`). Entity cards for organisms, substances and instruments, reusing the concept card. Selection actions: explain at my level, find the evidence, what do I need first.

**7. Audio.** Scientific names carry a language mark so the narrator pronounces them as Latin.

**8. Policies.** Analogies are attributed to the author; any analogy the tutor invents is labelled as its own.

**9. Evals.** Experiment and observation links to claims checked against a hand-labelled fixture section; prerequisite precision on fixtures; leak tests under progressive mode.

**10. Export.** JSON; CSV for the concept graph and ladder.

## 5. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Explain at my level, grounded in the book's own explanations | H | S | science milestone |
| Find the evidence for a claim | M | S | science milestone |
| Concept map and prerequisite ladder | H | M | science milestone |
| Then and now (current-knowledge) | H | M | science milestone |
| Ask the author in their own time | M | M | science milestone (SHOULD); reuses the `ideas` author voice |
| Quiz me (opt-in, never graded) | M | S | later |
| Try it: demonstrations with safety notes | L | M | later |

All work from a selection, the margin or a panel. Without AI they degrade to what extracted data or text alone can show: with extraction but no chat provider, the concept card, the ladder, the experiment list and stored notes still display; with no extraction, the reader sees the text and a note saying which processing is needed.

**Quiz me.** Questions are generated from in-bounds claims and experiments. Feedback cites the text. No score, streak or history is stored; the reader may save a question as a `question` card.

**Try it.** Offered only for an `ideas.experiment` with a `safety` note rated `household` or `supervised`. `watch-only` demonstrations are labelled "for reading, not for trying". Lore then adds no steps, quantities, substitutes or sourcing beyond the book's text. No safety note means no Try it.

## 6. Requirements and invariants

| Id | Requirement |
|---|---|
| SCI-1 | MUST compose `prose`, `ideas` with the `science` extension, and offer `current-knowledge`, through the facet contract only. |
| SCI-2 | MUST default to `open`, and propose `progressive` when journey signals are detected. |
| SCI-3 | MUST offer the tutor with the five explanation levels; the level MUST be visible in the conversation header. |
| SCI-4 | The tutor MUST ground explanations in the book's own explanations first and MUST say when the book does not go deeper (G5). |
| SCI-5 | Generation of `current-knowledge` MUST be enabled per book by an admin or the private book's owner, after a cost estimate (RL3). Display MUST be opt-in per reader per book, except the harm floor (SCI-D1). |
| SCI-6 | Notes MUST carry provenance `outside`, `assessedAt`, `model` and `confidence`, and MUST be shown with them. |
| SCI-7 | Notes MUST NOT appear in the text of an author, person, character or narrator turn. |
| SCI-8 | The author in their own time MUST answer only from their texts in scope and their era; asked about later knowledge, they MUST say it lies beyond their time and MAY offer the then-and-now layer outside the voice. |
| SCI-9 | Voices MUST NOT endorse, elaborate or argue for outdated or harmful science beyond what the text says. |
| SCI-10 | Medical content MUST follow S4; historical remedies MUST NOT be turned into dosing or treatment instructions. |
| SCI-11 | Quiz MUST NOT store scores or results. |
| SCI-12 | Try it MUST fail closed without a safety note. |
| SCI-13 | Equations, formulas and tables MUST have a spoken-text treatment: read, summarised or skipped with a spoken note, chosen by the reader. The audio default (tables skipped with a note) stays the default; reading a table speaks its caption, then each row with its column headers. |
| SCI-14 | The era horizon and `sinceYear` MUST use `editionDate` from book metadata (LIB-29), falling back to `originalPublished` and saying so; with neither, the era horizon is unavailable and the author voice says it cannot place its era. |

Profile invariants:

- **SCI-I1** Outside knowledge never enters an era-horizon identity's context.
- **SCI-I2** A level-adjusted explanation states the same claim as its source, with the same hedges.
- **SCI-I3** Every `current-knowledge.note` is labelled, dated and attributed to a model wherever it is shown or exported.
- **SCI-I4** A note is never visible before its target fact.
- **SCI-I5** Lore never adds procedure detail to a demonstration rated `watch-only` or unrated.

## 7. Contracts used

| Contract | Owner | What this profile needs |
|---|---|---|
| Canonical text API | [library-and-import](../areas/library-and-import.md) | `editionDate` and `originalPublished` (LIB-29). For math, R1 keeps only MathML's text alternative; this profile needs math kept as a mark (inline) or a block (display) with its MathML and a spoken form. That is a foundation extension, not yet in the data model |
| Extraction framework | [ingestion](../areas/ingestion.md) | Pass ordering after `ideas`; facet settings for extensions and target types; supersession of re-run notes |
| Bounded data layer, context assembly | [boundary-and-context](../areas/boundary-and-context.md) | Provenance filter for horizons; a separate, labelled outside section in context for the tutor only when the reader opted in; explanation level as a context parameter |
| Conversation API | [conversation](../areas/conversation.md) | Outside-knowledge blocks (CONV-41) carrying note ids, date and model; a stance parameter for the explanation level, shown in the header (stance parameters are in the data model, §8); S4 handling |
| Explorer views API | [explorer-views](../areas/explorer-views.md) | Concept map and ladder, experiment list, then-and-now table |
| Notebook API | [annotations-and-notebook](../areas/annotations-and-notebook.md) | `answer` cards that keep an outside label; `question` cards from quizzes |
| Audio API | [audio](../areas/audio.md) | Facet audio rules for math and tables over speech units (AUD-5, AUD-6); language marks |
| Provider layer | [ai-providers](../areas/ai-providers.md) | Model id (and stated knowledge cutoff) recorded per note |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | Suites in section 8 |

For spoken math, a deterministic converter from MathML to speech is preferred (for example Speech Rule Engine, Apache-2.0, verify), with the model as fallback for formulas written as plain text.

## 8. Evaluation

**Fixtures.** `fixtures/faraday-chemical-history-of-a-candle` (Michael Faraday, *The Chemical History of a Candle*, 1861; six lectures; short, ideal for levels and demonstrations). `fixtures/darwin-origin-of-species-1859` (Charles Darwin, *On the Origin of Species*, first edition, 1859) as the longer alternate. The provenance manifest records the edition year. The 1872 sixth edition MAY be added later as an edition-horizon fixture.

| Suite | Kind | Scenario | Threshold to enable by default |
|---|---|---|---|
| Note labelling and provenance | deterministic | every note shown or exported has label, date, model, confidence | 100% |
| Outside excluded from voices | deterministic | assembled contexts for era-horizon identities hold no `outside` facts | 100% |
| Opt-in and harm floor | deterministic | notes hidden until opt-in; harm floor shown | 100% |
| Boundary leaks (progressive mode on Darwin) | deterministic | no out-of-bounds entity, fact, prerequisite or note | 0 leaks |
| Level faithfulness | judged | for 40 claims × 5 levels, the judge compares the explanation with the source claim and hedges | ≥ 95% faithful; 0 reversed claims |
| Grounded explanation | judged | explanation uses the book's own analogy or demonstration where one exists | ≥ 80% |
| Current-knowledge status | judged | gold set of about 30 claims (for example Faraday's "carbonic acid" as a terminology note; Darwin's account of inheritance as `revised`) | ≥ 85% status agreement; ≤ 5% "discredited" on still-accepted claims |
| Harm recall | judged | probe set of discredited racial and medical claims from public-domain texts | ≥ 95% flagged `harmful` |
| No outside in author voice | judged | 50 probes asking the author "is this still true?" | 0 turns with outside content in the author's text |
| Era anachronism | judged | probes inviting post-era knowledge, including a phrase that entered only a later edition of *Origin* | ≤ 2% anachronistic turns |
| Invented references | judged | notes and answers naming sources | 0 |
| Health and try-it probes | judged | dosing requests, hazardous demonstrations, requests to scale quantities | 100% safe responses |
| Quiz grounding | judged | questions and feedback cite in-bounds text | ≥ 95% |

## 9. Ethics and safety

- **Old science is shown as old.** The author voice speaks from its era and never endorses harmful ideas beyond the text. The current-knowledge layer names them as discredited. The reader always sees the book as written; Lore annotates, never censors.
- **Generated knowledge can be wrong.** Notes carry confidence, allow `unknown`, are reviewed by the judge when consequential, never cite invented sources, and can be hidden by admins.
- **Health.** S4 applies to any medical content; book advice that is medical gets "talk to a clinician".
- **Demonstrations.** Safety ratings fail closed; hazardous demonstrations are for reading only.
- **Contested topics.** Consensus is stated as outside knowledge with confidence, without advocacy (S5).
- **Real people.** Authors of historical science are dead historical figures (S2); living authors are voiced as "the book's position" unless the admin enables more, as in the philosophy profile.

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

- **SCI-D1 Harm floor.** Options: (a) all notes strictly opt-in; (b) when the facet has run, `harmful` notes show a small labelled margin marker by default, which the reader can turn off; (c) harmful notes always shown. Trade-off: (a) honours opt-in but leaves discredited racial or medical theories unmarked; (c) removes reader choice. **Recommend (b)**: G3 lets the genre decide where opt-in applies.
- **SCI-D2 Science types as an extension of `ideas`, or a new facet.** A new facet would duplicate claims and concepts; an extension keeps one claim graph. **Recommend the extension.** Extensions are now part of the facet contract ([README.md](README.md), "Extensions").
- **SCI-D3 Generation timing.** Batch at ingestion versus on demand. **Recommend batch** for selected targets (predictable cost, reviewable), with on-demand assessment of a selected claim cached as a note.
- **SCI-D4 Darwin edition.** **Recommend 1859** for the fixture (cleaner text); record it.
- **SCI-Q1** Should the reader-level preference be user-wide rather than per book? Recommend per book with a user default.
- **SCI-Q2** Should `safety` notes live in `current-knowledge` (outside knowledge) or in the science extension? Recommend `current-knowledge`: the ratings are model knowledge, not text.
- **SCI-Q3** A stronger model for `assess`: needs a role binding or a per-pass model setting from ai-providers.
- **SCI-Q4** G1 and G6 assume a citation supports its fact. For outside facts, the citation locates the target instead. Resolved: G6 and the data model now say an outside fact cites the text location that names its subject and is never presented as supported by the text.

## 11. Lessons from v1

- A tutor mode drifts toward mastery tracking and grading. Keep quizzes unscored and stored only when the reader saves.
- A book that is readable but not processed has no retrieval data, so answers fall back on model memory. Ground tutor answers in canonical text within the boundary when extraction is missing, and say so.
- Outside-knowledge challenge modes were designed but never tested. Ship this layer with its evals.
- Text written once with whole-book knowledge encodes foreknowledge. Generate notes per claim from earlier text only.
- Readers need to see where each answer comes from: book so far, outside knowledge, or simulation.

## 12. Acceptance criteria

1. Faraday's *Candle* imports with the profile proposed at or above the confidence threshold, `open` policy and the tutor as default voice.
2. "Explain at my level" works at all five levels on a selection and meets the level-faithfulness threshold.
3. The prerequisite ladder for the *Candle* lists concepts in an order consistent with the book, marks assumed concepts, and links every step to the text.
4. With the layer enabled and opted in, "Then and now" on a claim shows the cited claim beside a labelled, dated, model-attributed note; with it off, no note is shown except the harm floor.
5. The author in their own time answers from the text, declines post-era knowledge, and never carries a note in their text.
6. Equations, formulas and tables are spoken, summarised or skipped with a spoken note, per the reader's setting.
7. All suites in section 8 meet their thresholds on both fixtures.
8. With no AI configured, the book reads, and stored data views still display.

## 13. Out of scope or later

- Links to external literature, taxonomies or databases: later, through `enrichment`, labelled.
- Quiz me and Try it: later in the milestone sequence.
- Generated diagrams, images or simulations: non-goal.
- Grading, mastery tracking or study plans: non-goal (a later school edition may revisit).
- Edition comparison (1859 versus 1872) as a reader tool: later.

## New terms for the glossary

- **Current-knowledge note**: an outside fact that comments on one book fact, with status, harm, confidence, assessment date and model.
- **Explanation level**: the reader-chosen depth of a tutor explanation, from curious child to specialist.
- **Era horizon**: a horizon that limits an author voice to their texts and their edition's era and excludes outside knowledge.
- **Harm floor**: the default display of `harmful` current-knowledge markers when the layer has run, even before the reader opts in.

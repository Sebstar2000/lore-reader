# Genres and interaction design

Phase 3 design document, written by the orchestrator. It is the source the foundation docs and genre profiles are written from. Where this document and a foundation doc disagree, the foundation doc wins, because it was written later and reviewed at the checkpoint.

Inputs: the eleven audits (`audit-*.md`), the eight landscape reports (`landscape-*.md`) and the old app's genre, notebook and familiar designs (summarised in `audit-11-nonfiction-genre.md`).

## 1. Summary

Lore should not have a list of genres wired into its architecture. It should have a small set of **facets**, each a self-contained capability that brings its own data, extraction, boundary rules, conversation partners, reader tools, audio treatment, policies and evals. A **profile** is a named bundle of facets with default settings. Each book gets a profile at import, detected and editable. "Genre" is what readers see; facets are what the system runs on.

Four ideas carry the whole design:

1. **One canonical text and one coordinate system.** Every book becomes the same structure (sections, then blocks such as paragraphs, verse lines, speeches and stage directions) with stable ids and a single reading order. Positions, the boundary, extracted facts, annotations, audio timings and citations all use it. The old app's worst bugs came from having three index spaces.
2. **Every fact knows where the reader learns it.** Extraction runs in reading order and stamps each fact with the position where it becomes known, plus citations to the blocks that support it. Descriptions and summaries are generated *progressively* (each step sees only what came before), so hindsight is impossible by construction rather than patched afterwards.
3. **The boundary is a filter in the data layer, chosen by policy.** A book's boundary policy says what "spoiler" means for it: *progressive* (fiction, memoir, true crime, drama), *per-unit* (poetry collections, anthologies) or *open* (philosophy, self-help, science). Every read of book data goes through one boundary-aware layer. Prompts are defence in depth, never the control.
4. **Voices are identities with stances.** You talk to an identity (a character, a real person as the book portrays them, the author, the narrator, the book itself, a labelled composite eyewitness) in a stance (conversation, interview, tutor, coach, sparring partner, Socratic questioner, close reader, director, rehearsal partner). Each genre makes some combinations available and forbids others.

Groups of books (collections) work in the first release by making the boundary and retrieval compose: a collection's boundary is the union of its members' boundaries, with series order respected, and a voice can be sourced from several books.

**Recommendation for the first release:** fiction plus **philosophy and essays** (the *ideas* facet), launched with a Stoic collection and the idea notebook, and including the simplest part of the *practices* facet (turning an idea into a practice card, without scheduled check-ins). Self-help follows as the next genre milestone because it reuses almost everything. Reasons in section 8.

## 2. Design principles

1. **Reading comes first.** Every genre feature is reachable from the text (selection, margin, a panel) and never replaces the text. A book with no AI configured is still a complete e-reader.
2. **The text is the authority.** Answers cite blocks. Quotations are verbatim or labelled paraphrase. Outside knowledge is labelled as outside, opt-in where it matters, and never silently merged.
3. **Boundaries are enforced, not requested.** Data the reader may not see never reaches the model. The model's own memory of famous books is a measured, tested residual risk with an output-side check, not something we pretend away.
4. **Simulation is honest.** Every voice is visibly a simulation. Characters stay in voice but admit to being an AI simulation when sincerely asked. Real people get stricter rules than fictional characters.
5. **Composable over enumerated.** New genres are new profiles. New capabilities are new facets. Neither changes the core.
6. **Separate canon from creation.** Anything generated (response poems, letters from characters, counterfactuals, staging ideas) lives in a separate store, is labelled, and never re-enters book context as if it were text.
7. **Earn complexity.** Each interaction is ranked by value and effort. The first release ships the few with the highest value per unit of effort.

## 3. The composable model

### 3.1 Facets

A facet is a plug-in unit with a fixed contract. Each facet declares:

| Part | What it declares |
|---|---|
| Structure | Block types it adds or interprets (for example verse lines, speeches), and how they are detected at import |
| Data | Entity and fact types it extracts, their fields, and how each is position-stamped |
| Extraction | The extraction passes it runs, in reading order, and their inputs and outputs |
| Boundary | How its fact types are filtered (most just use the shared position filter; some add a horizon, such as in-world time) |
| Voices | Which identities and stances it makes available, and the persona data each needs |
| Tools | Reader-facing views (timeline, argument map, case board) built over its facts |
| Audio | Treatments it enables (multi-voice cast, line-aware pacing) |
| Policies | Content and safety rules that apply when the facet is active |
| Evals | The eval suite that must pass for the facet to be considered healthy |

Facets in the catalogue (each is specified in the genre profile that introduces it; see section 9):

**Structure facets** (how the text is shaped)

- `prose`: paragraphs, headings, notes, figures. Always on.
- `verse`: poems, stanzas, lines, line numbers, indentation, split lines. Line-preserving layout and citations by line.
- `script`: acts, scenes, speeches, speakers, stage directions, cast list, split verse lines across speakers.
- `units`: a book made of independent units (essays, poems, stories, cases, letters). Each unit has its own title, order and optionally its own boundary.

**Knowledge facets** (what is extracted)

- `narrative`: characters, aliases, scenes, events, relationships, progressive character dossiers, who-knows-what.
- `lives`: real people as portrayed, life events, ages and dates, relationships, the subject's knowledge at each point.
- `chronology`: dated events (EDTF dates with precision), eras, places, cause-and-effect links, event time versus telling order.
- `ideas`: concepts and definitions, claims, arguments (premises, conclusion), objections and replies, evidence and examples, the author's positions and how they develop.
- `practices`: exercises, habits, routines, reflection prompts, steps, each linked to the claim that motivates it and an evidence label.
- `poetics`: per-poem form, computed meter and rhyme scheme, sound devices, imagery, the poem's speaker and addressee.
- `performance`: roles, entrances and exits, who is on stage at each moment, asides and who hears them, cues.
- `case`: people with case roles, evidence items, the crime timeline versus the investigation timeline, legal status of each claim (alleged, charged, convicted, acquitted, overturned).

**Layer facets** (labelled additions from outside the text, always opt-in)

- `current-knowledge`: a "what we know now" layer for science, history and medicine, generated with the model's general knowledge and labelled as outside the text, with a date and a confidence note. Never mixed into the text's voice.
- `enrichment`: links from places and people to external references (gazetteers, Wikidata), shown as "other sources say", never as corrections.

### 3.2 Profiles

A profile is a named set of facets with defaults: boundary policy, default voices, default tools, audio treatment and policies. The nine profiles in scope:

| Profile | Facets | Default boundary |
|---|---|---|
| Fiction | prose, narrative | progressive |
| Biography and memoir | prose, lives, chronology (+ narrative for novelistic memoir) | progressive |
| History | prose, chronology, lives, ideas | progressive (narrative histories) or open (thematic histories) |
| Science and nature | prose, ideas, (current-knowledge) | open |
| Self-help and personal growth | prose, ideas, practices | open |
| Essays, philosophy and politics | prose, ideas, (units for collections) | open |
| Poetry | verse, units, poetics | per-unit |
| Drama | script, narrative, performance | progressive |
| True crime | prose, case, lives, chronology | progressive |

Mixed books compose facets instead of choosing a genre:

| Book shape | Facets | Boundary |
|---|---|---|
| Historical fiction | prose, narrative, chronology, (current-knowledge as "the history behind the novel") | progressive |
| Verse novel or narrative poem | verse, narrative, poetics | progressive |
| Essay collection | prose, units, ideas | open, or per-unit if the reader prefers |
| Short-story anthology | prose, units, narrative | per-unit |
| Memoir written like a novel | prose, narrative, lives | progressive |
| Epistolary novel | prose, units (letters), narrative | progressive |
| Play in verse | script, verse, narrative, performance, poetics | progressive |
| Philosophical dialogue | script (light), ideas, narrative (light) | open |
| Practical philosophy (Stoic notebooks) | prose, units, ideas, practices | open |

### 3.3 Detection and editing

- **At import**, a classifier proposes a profile and facet set with confidence. It uses metadata (EPUB subjects, publisher categories, Library of Congress or Dewey hints, series data), structure signals (line-break density and line length for verse, recurring speaker labels and stage-direction patterns for scripts, many titled short sections for units), and a cheap model call over a sample of the opening and a middle section.
- **Structure detection is deterministic first** (Standard Ebooks semantics, `epub:type`, then markup heuristics with confidence scores), with the model used only to break ties. Low confidence falls back to plain prose and tells the reader.
- **The reader (or the library admin) confirms or edits** the profile at import and can change it later. Adding a knowledge facet queues only that facet's extraction. Removing one hides its data. Changing the boundary policy takes effect immediately and is shown in the reader.
- **Profiles never gate reading.** A book can be read with no profile and no extraction at all.

### 3.4 Boundary policies

Definitions (they become foundation terms):

- **Position**: where the reader is now (a locator in reading order).
- **Frontier**: the furthest point the reader has actually read. It advances through reading, not by jumping ahead. A jump far past the frontier asks "Mark as read up to here?" rather than advancing silently.
- **Reading boundary**: what text the reader has unlocked for this book in this context.

Policies:

| Policy | Reading boundary | Used for |
|---|---|---|
| progressive | `min(position, frontier)`: the reader's own spot, never past what they have read | fiction, drama, memoir, true crime, narrative history |
| per-unit | units the reader has reached are available in full; units not yet reached are not; inside the current unit, the whole unit | poetry collections, story anthologies, essay collections when chosen |
| open | the whole book; forward references are allowed but signposted ("later in the book, the author argues...") | philosophy, self-help, science, thematic history |

Reader overrides are explicit, visible and per conversation: "use my furthest point" (boundary = frontier), "whole book" (for a finished book or a reader who does not mind spoilers), and "only up to here" (to lower an open book to progressive). The active boundary is always shown in the chat header ("Grounded to chapter 7").

**Going back** (previous decision 8, refined): under the progressive policy the boundary follows the reader's position when they go back, because a voice set at chapter 3 should speak as of chapter 3. The frontier stops a peek ahead from moving the boundary forward. Conversation turns created under a later boundary are excluded from the context and collapsed in the transcript ("from later in the book") until the reader returns there.

**Voice horizons** are a second, softer filter applied on top of the reading boundary: a character knows only what that character has witnessed or been told; an eyewitness knows only what happened up to a date in the book's chronology; a memoirist "at this point" knows only what they knew then. Horizons narrow what a voice draws on. They never widen the reading boundary.

### 3.5 Voices: identities and stances

Identities:

| Identity | Who it is | Grounding |
|---|---|---|
| Character | A fictional person in the text | Their dossier, scenes, lines and knowledge as of the boundary and their horizon |
| Person | A real person as this book portrays them (biography subject, memoirist at a point in their life, a historical figure in a history) | The book's portrayal only, cited; real-person policy applies |
| Author | The writer, represented through their texts in the library | Their claims, arguments and words across the member books of the voice's source scope |
| Narrator | The narrating voice of a work | The text's narration as of the boundary |
| Book | The book itself, a neutral and cited guide | All allowed book data |
| Witness | A labelled composite of an ordinary person of the period, built only from the book's description of that time and place | Chronology and setting facts up to the horizon; always labelled "a composite, not a real person" |
| Ensemble | Several identities in one conversation (roundtable, debate, rehearsal) | Each participant keeps its own scope and horizon |

Stances: conversation, interview, tutor ("explain at my level"), coach, sparring partner (challenge me), steelman (make the strongest case), Socratic questioner, close reader, director, rehearsal partner, investigator, moderator.

Every voice has a **source scope** (which books it draws on), a **boundary** (from those books' policies and the reader's overrides) and a **horizon**. One conversation engine serves every voice; genres only declare which combinations exist and what persona data each needs.

### 3.6 Shared interaction patterns

These patterns are built once and used by many genres:

- **Ask about this passage**: select text, then ask, explain, define, challenge or save. The selection is cited in the question.
- **One-to-one conversation** with any available voice.
- **Ensemble conversation**: a director decides who speaks next; each participant answers only from its own scope. Used for roundtables, debates, rehearsal and panels.
- **Compare**: one question answered side by side from two or more books or authors, each within its own boundary, with citations.
- **Notebook capture**: save a passage, an answer or an idea as a card anchored to the text.
- **Recap**: "Previously in this book", generated only from data inside the boundary.
- **Check-in**: a scheduled, opt-in prompt that returns to something the reader saved (a practice, a question, a commitment).
- **Explorer views**: timelines, maps, relationship graphs, argument maps, case boards, concept maps. Every view is a read over boundary-filtered facts and links back into the text.

### 3.7 Provenance of everything a reader sees

| Provenance | Example | Rule |
|---|---|---|
| text | an extracted claim, a quotation, a character's line | cited to blocks; position-stamped |
| reader | a highlight, a note, a reflection | owned by the user; private by default |
| outside | the current-knowledge layer, enrichment, "other thinkers say" | labelled, opt-in, dated, never in a character's or author's own voice |
| generated | a response poem, a letter from a character, a counterfactual | stored apart, labelled, never fed back as book data |

## 4. The genres

Each genre section answers the design questions: data, boundary, partners, interactions (ranked), tools, audio, evaluation and ethics. Interaction tables use **Value** (H, M, L), **Effort** (S, M, L) and **When**: R1 (first public release), Next (the genre's first milestone after R1), Later.

### 4.1 Fiction

**Data.** Characters with aliases (each alias stamped where it is first learned, so a late identity reveal stays hidden), scenes with participants and place, events, relationships with their state over time, objects and places, and a progressive dossier per character: who they are as the reader knows them at that point, written incrementally so each update sees only earlier dossiers plus the new chapter. Who-knows-what: events linked to the characters who witnessed or learned of them, for character horizons and dramatic irony.

**Boundary.** Progressive. Character availability: a character can be talked to once they have appeared on the page (not just been mentioned), with an option to allow "mentioned" characters as a softer tier later.

**Partners.** Characters (in voice), the narrator, the book.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Talk with a character, in voice, as of your position, with their horizon applied | H | M | R1 |
| Ask the book (cited, bounded) and ask about this passage | H | S | R1 |
| "Who is this?" card: the character's dossier as of your position | H | S | R1 |
| Recap: "previously in this book" | H | S | R1 |
| "What does she know?" (who knows what, and what you know that she doesn't) | H | M | Next |
| Relationship map and timeline as of your position | M | M | Next |
| Roundtable with two or three characters on a question | M | M | Next |
| Second reading: after finishing, an explicit mode that unlocks hindsight analysis (foreshadowing, motifs, how a character's arc resolves) | M | M | Next |
| Hot seat: a class or reading group interviews a character with prepared questions | M | S | Later |
| Letters: write to a character and receive a reply in voice (stored as generated) | M | S | Later |
| A scene from another character's point of view (creative mode, labelled, opt-in) | L | M | Later |

**Audio.** One narrator by default. A multi-voice cast for dialogue (speaker attribution from extraction, a voice per character chosen by the reader) is a later option. Pause the audio and ask the character who is speaking.

**Evaluation.** Deterministic leak tests (no fact, term or name first appearing after the boundary reaches the prompt), future-term screening of outputs, character-knowledge consistency (a character does not know what they have not witnessed), voice fidelity judged against extracted dialogue, quote verification.

**Ethics.** Simulation disclosure (in voice, honest when sincerely asked). Content filters follow the instance's settings. Children's books and school instances can restrict voices.

**Example.** *1984* (George Orwell) is the reference example in specs and evals, but its text is never committed. Bundled fixture: Robert Louis Stevenson, *Strange Case of Dr Jekyll and Mr Hyde* (short, with a late reveal that makes it a strong spoiler test). Series fixture for groups: L. Frank Baum's Oz books (text only; some later illustrations are by an illustrator who died in 1943 and must be excluded).

### 4.2 Biography and memoir

**Data.** The subject and the people around them, life events with dates and the subject's age, places, relationships over time, the subject's own stated views and decisions, and "what they knew at this point" (the subject's horizon). Memoir adds the gap between the narrating self (writing later) and the experiencing self (living it), which the narrator voice must respect.

**Boundary.** Progressive by default: the reader learns a life in order, and memoirs are often structured around revelations. The reader may switch to open ("I know how this life went").

**Partners.** The subject as portrayed (interview stance), the memoirist at a chosen point in their life, the biographer or narrator, the book.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Interview the subject as the book portrays them, with every factual answer cited | H | M | Next |
| Life timeline that grows as you read, with the subject's age at each event | H | M | Next |
| "What did they know at this point?" | H | M | Next |
| Margin stamp: the year and the subject's age at this page | M | S | Next |
| People index as of your position | M | S | Next |
| Memoir: talk to the author then (the experiencing self) or now (the narrating self) | M | M | Later |
| Where the subject's own account and the biographer's account differ (across books in a collection) | M | L | Later |
| Places map of the life | L | M | Later |

**Audio.** One narrator. A memoir can be read in a voice the reader chooses.

**Evaluation.** No invented quotations from real people (every quotation must match the text verbatim). Faithfulness to the book's portrayal rather than the model's general knowledge. Date and age accuracy against extracted facts. Correct horizon in "what did they know" answers.

**Ethics.** Real-person policy: the voice is labelled "a simulation based on this book's portrayal"; it does not invent opinions on matters the book does not cover ("The book doesn't say"); living private individuals named in a book are never given a first-person voice; living public figures get the interview stance only, as portrayed, and an admin can disable it. Sensitive life events (illness, abuse, death) are handled with care and never dramatised for effect.

**Example.** Frederick Douglass, *Narrative of the Life of Frederick Douglass* (memoir, short, well structured). Benjamin Franklin's *Autobiography* as an alternate (check the edition for later editorial notes).

### 4.3 History

**Data.** Events with EDTF dates and precision ("c. 1450", "spring 1812"), periods and eras, places (with optional gazetteer links as labelled enrichment), people and groups, causes and consequences as the historian argues them, and the historian's own arguments and sources (via the ideas facet). The telling order often differs from event order, so both are kept.

**Boundary.** Two kinds of boundary apply. The **reading boundary** is progressive for narrative histories (a campaign told in order has outcomes worth not spoiling) and open for thematic histories. The **historical horizon** is a date in the book's chronology used for witness voices and "as of this year" views: a witness in a given year does not know what happened next.

**Partners.** The book as historian, a figure from the period as portrayed, a labelled composite eyewitness, the author.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Timeline of events as of your position, linked to passages | H | M | Next |
| Why did this happen? A cause chain drawn from the historian's own account | H | M | Next |
| Ask a figure from the period, as portrayed, with era limits | M | M | Next |
| Era lens: what daily life was like then, from the book | M | S | Next |
| Witness: a composite eyewitness at a chosen date and place, clearly labelled | M | M | Later |
| Map of places mentioned so far | M | M | Later |
| Historian's argument vs the events: separate what happened from how the author interprets it | M | M | Later |
| "What historians say now" (current-knowledge layer, labelled, opt-in) | M | M | Later |
| Counterfactual: "what if?" as labelled speculation in creative mode | L | M | Later |

**Audio.** One narrator. Quoted primary sources can be read in a distinct voice.

**Evaluation.** Date accuracy against extracted facts. No anachronism in period voices (modern concepts flagged unless the book attributes them). The book's claim stays primary over outside knowledge. Witness answers stay within the horizon and within the book's description of the period.

**Ethics.** Figures who committed atrocities get no softened, apologetic or glorifying voice; the default is the book-as-historian stance, and denial or propaganda in their voice is refused. Victims of historical atrocities are not given first-person voices by default. Contested history is presented as the author's account, labelled as such.

**Example.** Thucydides, *History of the Peloponnesian War*, in Richard Crawley's translation (use one book as the fixture; the whole work is long).

### 4.4 Science and nature

**Data.** Concepts with definitions and prerequisites, claims with evidence and the experiments or observations behind them, explanations and analogies the author uses, organisms, phenomena and instruments, and the book's own uncertainties. An optional current-knowledge layer notes, per claim, how understanding has changed since publication.

**Boundary.** Open by default; there is little to spoil, and later chapters often explain earlier ones. Progressive is available for books built as a journey of discovery.

**Partners.** The book as tutor, the author (for historical science, "the author in their own time"), the book in Socratic stance.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Explain it at my level, with a level the reader can change, grounded in the book's own explanations | H | S | Next |
| Concept map and prerequisite ladder ("what do I need to understand first?") | H | M | Next |
| Then and now: what we know now compared with what the book says, kept visibly separate | H | M | Next |
| Find the evidence: what in the book supports this claim | M | S | Next |
| Ask the author in their own time (their knowledge limited to their era) | M | M | Later |
| Quiz me on what I have read (opt-in, never graded) | M | S | Later |
| Try it: demonstrations and observations described in the book, with safety notes | L | M | Later |

**Audio.** One narrator. Equations and tables get a spoken-text treatment (read as words, or skipped with a note).

**Evaluation.** Faithfulness of explanations to the book's own account. The current-knowledge layer is always labelled and never appears in the author's voice. Level-adjusted explanations keep the claim intact (judge check against the source claim).

**Ethics.** Outdated or harmful science in old books (for example, discredited racial or medical theories) is flagged by the current-knowledge layer when it is enabled, and the author voice does not endorse it beyond what the text says. Medical content gets the health policy (below).

**Example.** Michael Faraday, *The Chemical History of a Candle* (short, divided into lectures, ideal for "explain at my level"). Charles Darwin, *On the Origin of Species* as a longer alternate (record which edition: 1859 or 1872).

### 4.5 Self-help and personal growth

**Data.** Ideas (claims, principles, frameworks) via the ideas facet; practices (exercises, habits, routines, reflection prompts), each linked to the claim that motivates it; the support the book offers for each claim, labelled by kind (anecdote, author's opinion, cited study, argument).

**Boundary.** Open by default.

**Partners.** The author as coach, the book as sparring partner, the book as tutor.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Turn an idea into a practice: a card the reader edits, linked to the passage | H | S | R1 (simple form) |
| Challenge a claim, or ask for the evidence behind it, with the book's support labelled by kind | H | S | Next |
| Check-ins over time: opt-in, cadence set by the reader, one quiet digest, no streaks or guilt | H | M | Next |
| Apply it to my situation: the coach asks questions back before suggesting anything | H | M | Next |
| Weekly review of saved practices: keep, adjust, or drop | M | S | Next |
| Compare advice across books in a collection | M | M | Later |
| "What do others say?" (outside knowledge, labelled, opt-in) | L | M | Later |

**Audio.** One narrator. Short practice prompts can be played as audio during a check-in.

**Evaluation.** Practices trace to a claim in the text. Evidence labels match the text (no inflated "studies show"). Health-policy triggers fire on the probe set. The coach asks before advising.

**Ethics.** Health policy: no diagnosis, medication, dosing or fasting instructions; medical advice in a book is flagged with "talk to a clinician"; crisis language gets a brief, supportive response with instance-configured regional resources, and coaching stops. Reflection and practice data is private, exportable and deletable. No notifications unless the reader turns them on.

**Example.** Samuel Smiles, *Self-Help*. Marcus Aurelius doubles as practical philosophy (see 4.6).

### 4.6 Essays, philosophy and politics

**Data.** The ideas facet in full: concepts and how the author defines them, claims, arguments reconstructed as premises and conclusion (implicit premises marked as such), objections the author raises and answers, objections the author reports from others (attributed to them, not to the author), examples, and the author's positions and how they develop across the book and across works. Essay collections add units.

**Boundary.** Open by default, with signposted forward references. Progressive is available for readers who want to meet the argument as it unfolds.

**Partners.** The author (grounded only in their works in the library), the book, the book in Socratic or sparring stance, ensembles (two authors in debate, a roundtable of a school of thought).

| Interaction | Value | Effort | When |
|---|---|---|---|
| Ask the author: answers grounded only in their texts in the library, cited, with "the texts don't address this" when they don't | H | M | R1 |
| Idea notebook: capture an idea from a passage into a card (quote, kind, a one-line restatement the reader can edit) | H | M | R1 |
| Steelman or challenge: make the strongest case for a claim, or argue against it, labelled as the voice's stance | H | S | R1 |
| Socratic dialogue: the author or the book questions the reader's view | H | M | R1 |
| Argument map of a chapter or essay: one thesis, supports and objections, each node linked to the text | H | M | Next |
| Debate: two authors on one question, moderated, each in their own scope, cited | H | M | Next (groups) |
| Where would the author agree with me? The reader states a view and sees which passages support or oppose it | M | M | Next |
| Concept tracker: how a term is used across the book and across the author's works | M | M | Next |
| Commonplace book: a cross-book collection of quotations and ideas under the reader's own headings | M | S | Next |
| Political balance view: other positions on the question, labelled as outside the text | M | M | Later |

**Audio.** One narrator. Dialogues (Plato) can use a cast.

**Evaluation.** Faithfulness to the author's actual position (judge compares answers with extracted claims, and a gold set checks known positions). No invented quotes. Correct attribution: objections the author reports are not presented as the author's view. Steelman quality and labelled stance. In debates, each voice cites only its own books.

**Ethics.** Political balance: the voice represents the text's argument faithfully as the author's view and does not advocate beyond it; when asked for its own opinion it declines to take a side and can offer other positions labelled as outside the text. Living authors: the "ask the author" voice is phrased as "the book's position", not a first-person simulation, unless the admin enables it.

**Example.** Marcus Aurelius, *Meditations*, in George Long's translation. Group fixture: a Stoic collection of Long's *Meditations* and Long's translation of Epictetus. Alternates: Plato in Benjamin Jowett's 1892 third edition; John Stuart Mill, *On Liberty*; Francis Bacon, *Essays* (as an essay collection).

### 4.7 Poetry

**Data.** Poems as units with titles, stanzas and lines (line numbers, indentation, split lines), computed per-line syllable counts and stress patterns, computed rhyme scheme and meter label with alternatives, form (sonnet, ballad, free verse), sound devices, imagery and key figures, the poem's speaker and addressee, and links between poems in a collection (shared images, responses, sequences). Meter and rhyme are computed deterministically from a pronouncing dictionary; the model interprets, it does not count.

**Boundary.** Per-unit by default: a poem is available in full once the reader reaches it. A sequence that tells a story (a sonnet sequence, a verse novel) uses progressive.

**Partners.** The book as close reader, the poet (grounded in their poems), the poem's speaker (for dramatic monologues, labelled).

| Interaction | Value | Effort | When |
|---|---|---|---|
| Close-reading companion: ask about a line, an image or a word, with citations by line | H | M | Next |
| Sound and meter made visible: stresses, syllables and rhyme scheme as an overlay the reader can toggle | H | M | Next |
| Performed reading: a TTS reading that respects line ends and stanza breaks, with word read-along | H | M | Next |
| Ask the poet, grounded in their poems | M | M | Next |
| Form explainer: what this form is and how this poem uses or breaks it | M | S | Next |
| Echoes: where an image or word recurs across the collection | M | M | Later |
| Response poem: the reader writes a poem in a separate workshop space; the AI comments, never rewrites the original | M | S | Later |
| Paraphrase toggle (plain-language line meanings), off by default and labelled, to avoid flattening | L | S | Later |

**Audio.** Line-aware pacing (pauses at line and stanza ends; enjambment handled by not pausing mid-phrase), an optional expressive provider where available, and the poem's own lineation in read-along.

**Evaluation.** Exact line attribution (cited line numbers match). Meter and rhyme claims checked against the computed values. No invented lines. Close reading stays tied to the text (judge check), and the voice avoids presenting one interpretation as the only reading.

**Ethics.** Poems often address grief, violence and self-harm; the companion discusses them as poems without dramatising, and the health policy's crisis handling still applies to what the reader writes. Response poems are the reader's own and private.

**Example.** Christina Rossetti, *Goblin Market and Other Poems* (1862). Narrative poem fixture: Henry Wadsworth Longfellow, *Evangeline*. Walt Whitman and Emily Dickinson are tempting but have edition traps (Dickinson's 1890s editions include editorial work by an editor who died in 1932), so they are not bundled.

### 4.8 Drama and plays

**Data.** The script facet (acts, scenes, speeches, speakers, stage directions, split lines, cast list), the narrative facet (characters, events, relationships, dossiers), and the performance facet (who is on stage at each moment, entrances and exits, asides and soliloquies and who hears them, cue lines).

**Boundary.** Progressive. Asides add a horizon: a character does not know what was said in another character's aside.

**Partners.** Characters (in voice), the book as director, ensembles (scene partners in rehearsal).

| Interaction | Value | Effort | When |
|---|---|---|---|
| Script layout: speaker names, stage directions and verse lines rendered as a script, with a cast list as of your position | H | M | Next |
| Talk with a character (as in fiction, with the aside horizon) | H | S | Next |
| Who is on stage now, and who heard what | M | S | Next |
| Rehearsal mode: the reader plays a role; the AI reads the other parts aloud and gives cues; the reader can hide their own lines to learn them | H | L | Next |
| Full-cast audio reading: a voice per character, stage directions read by a narrator or skipped | H | M | Next |
| Director's notes: staging possibilities, motivations and subtext for a scene, labelled as interpretation | M | M | Later |
| Hot seat with a character (class use) | M | S | Later |
| Compare productions or readings (outside knowledge, labelled) | L | M | Later |

**Audio.** Multi-voice cast built from speaker attribution, with the reader choosing voices; per-line synthesis with timings stacked so read-along still works; stage directions in a narrator voice or silent. Rehearsal needs low latency and turn-taking (the reader's turn waits for them; speech input is a later option).

**Evaluation.** Line attribution (a speech is never assigned to the wrong speaker). Cue accuracy in rehearsal. Aside horizons respected. Script structure detection precision and recall on fixtures.

**Ethics.** As fiction. Rehearsal recordings, if speech input is added later, stay on the device by default.

**Example.** Oscar Wilde, *The Importance of Being Earnest*. Shakespeare from Standard Ebooks or Project Gutenberg editions, never Folger texts (their licence is non-commercial or unclear).

### 4.9 True crime

**Data.** The case facet: people with case roles (victim, suspect, accused, witness, investigator, lawyer, judge), evidence items and where each was found or introduced, the crime timeline and the investigation timeline kept separate, theories considered over time, and the legal status of every claim about a person (alleged, charged, convicted, acquitted, overturned), position-stamped so a later verdict does not leak.

**Boundary.** Progressive. Many true crime books are built like mysteries; the case board must not reveal the culprit, the verdict or a late twist before the reader reaches it.

**Partners.** The book, an investigator stance ("what did the police know at this point?"), the author. No first-person voices for victims. Accused or convicted people get no first-person voice by default (the admin can enable an interview stance "as portrayed", never for victims).

| Interaction | Value | Effort | When |
|---|---|---|---|
| Case board as of your position: people, evidence, both timelines, with legal status labels | H | M | Next |
| What did the investigators know at this point? | H | M | Next |
| Ask the book about the case, cited and bounded | H | S | Next |
| Your theory: the reader records a theory and sees, when they finish, how it compares | M | S | Later |
| Timeline of the trial and appeals as of your position | M | M | Later |
| Then and now: later developments in the case (outside knowledge, labelled, opt-in, only after the reader finishes) | L | M | Later |

**Audio.** One narrator.

**Evaluation.** Case-board leak tests (no verdict, culprit or late evidence before its position). Legal status accuracy (never call a person guilty before the text establishes a conviction). No invented details about real victims. Respectful tone (judge rubric).

**Ethics.** Victim dignity: victims are described as the book describes them, never sensationalised, never given a simulated voice, and graphic detail is not elaborated beyond the text. Presumption of innocence in language until the text establishes otherwise. Living people get the real-person policy. Optional content warnings per book.

**Example.** An account from *The Newgate Calendar* in a pre-1900 compilation (the compilers' dates must be checked when the fixture is chosen). Fallback: Thomas De Quincey's essay on the Ratcliff Highway murders (the postscript to *On Murder Considered as One of the Fine Arts*).

## 5. Ideas that cut across genres

These go beyond the seeds and work in every genre:

1. **Margin voices.** A thin margin rail shows small, optional cues from the book's data: "first appearance", "this idea returns in chapter 9" (open books only), "the year is 1846 and she is 22". Bounded, quiet, off by default for purists.
2. **Pause and ask while listening.** In audio, a single gesture pauses and opens the voice of whoever is speaking (a character in fiction, the subject in memoir, the author in philosophy), at the boundary of the audio position.
3. **The second reading.** After finishing, the reader can explicitly unlock hindsight: foreshadowing, motifs and arcs for fiction; how the argument resolves for philosophy. It is a mode, not a leak.
4. **Commonplace book.** A cross-book notebook organised under the reader's own headings, fed by highlights and idea cards from every book. It is the reader's own knowledge graph without a graph UI.
5. **Compare two books.** One question, two columns, each grounded in its own book and boundary. It works for two Stoics, two biographies of one person, or a novel and the history behind it.
6. **Reading group mode.** One household or class reads the same book; a shared question list and hot-seat sessions use each person's own boundary, so nobody is spoiled by a faster reader. (Later; it needs shared-session design.)
7. **Book data as a platform.** Every facet's data is exportable (JSON, plus formats such as Argdown for argument maps, TEI for scripts and verse, EDTF for dates, Markdown for notebooks) through a documented API, so the community can build new views and tools without touching the core.

## 6. Groups of books (collections)

**What a collection is.** A named, ordered or unordered set of books with a kind:

| Kind | Formed by | Order |
|---|---|---|
| Series | detected from metadata (EPUB series fields, Calibre metadata) and confirmed by the reader, or created by hand | reading order (series index, editable) |
| Author works | suggested automatically for any author with two or more books in the library | publication order by default; unordered for boundary purposes |
| Reading list | created by the reader (a course, a theme, a school unit) | optional order set by the reader |
| Comparison | created on the fly when the reader asks a compare question | unordered |

Collections are per user (with library-wide collections shared by the admin in a household). A book can belong to many collections.

**Boundary across a collection.** The collection boundary is the union of each member's own reading boundary under its own policy. For a series, a book later in the order contributes nothing until the reader has started it, even if its policy is open, unless the reader overrides. For author works and reading lists of open-policy books, every member contributes fully, and the voice signposts when it draws on a book the reader has not opened ("In a work you haven't started yet, he argues..."). The reader can restrict a conversation to "only books I've read".

**Entities across books.** The same character across a series, or the same concept across an author's works, is linked by a cross-book identity (suggested by matching names and aliases, confirmed automatically above a high threshold or by the reader). Each book keeps its own facts and positions; a character's dossier across a series is the concatenation of per-book progressive dossiers up to the collection boundary.

**Voices across a collection.** A voice's source scope can be a collection: the author voice across all of a philosopher's works, a series character across the books read so far, a debate between two author collections. Retrieval queries each member's index with its own boundary and merges the results with per-book citations.

**Reading position across a collection.** Each book keeps its own position and frontier. A series has a derived "where you are in the series" (the furthest book started and the position in it). Finishing a book marks its frontier at the end.

**First-release scope.** Series (for fiction) and author works (for philosophy), conversations with a collection-scoped voice, the compare pattern for two books, and the collection boundary rules. Reading lists, cross-book commonplace books and debates follow.

## 7. Policies that apply across genres

| Policy | Applies when | Core rules |
|---|---|---|
| Simulation disclosure | always | every voice is labelled as a simulation; characters stay in voice but say they are an AI simulation when sincerely asked |
| Real people | lives, case, history, author voices of real authors | portrayed only as the book portrays them; no invented quotes or opinions; living private individuals never voiced; living public figures interview-only and admin-controllable |
| Victims | case, history | no first-person voices; no sensationalising; no elaboration of graphic detail |
| Perpetrators | case, history | no first-person voice by default; never softened, glorified or used for denial |
| Health | practices, science, any book when health topics arise | no diagnosis or dosing; signpost clinicians; crisis handling with configured resources |
| Political balance | ideas with political content | represent the text as the author's view; do not advocate; offer other views only as labelled outside knowledge |
| Outside knowledge | current-knowledge, enrichment | opt-in, labelled, dated; never in a character's or author's voice; never corrects the text silently |
| Creative separation | any generated content | stored apart, labelled, never re-enters book context |
| Age and setting | school or child accounts | admin can restrict voices, profiles and topics; providers whose terms exclude minors are blocked for those accounts |

## 8. First-release nonfiction genre: recommendation

**Recommendation: essays, philosophy and politics, built on the ideas facet, launched with a Stoic collection, with the idea notebook and the simplest part of the practices facet.**

Reasons:

1. **It is the most different from fiction in the right ways.** An open boundary, an author voice, arguments instead of plots. Building it alongside fiction proves that the boundary policies, the voice model and the facet contract are general, which is the point of designing for every genre from day one.
2. **It showcases groups of books.** "Talk to a philosopher grounded in their works" needs author-works collections. Fiction exercises series; philosophy exercises open-policy author collections and comparison. Together they cover the collection model.
3. **The ideas facet is the most reused facet.** Self-help, science, history and politics all build on claims, concepts and arguments. Building it first makes the next four genres cheaper.
4. **The public-domain corpus is excellent and clean.** Marcus Aurelius and Epictetus in George Long's translations, Plato in Jowett, Mill, Bacon, Thoreau and Emerson are worldwide public domain and good teaching texts.
5. **Quality is measurable.** Faithfulness to an author's position, citation validity and correct attribution of objections give crisp evals.
6. **It matches the owner's own reading.** Idea-heavy, philosophy-adjacent nonfiction with a capture-first notebook is the mode the old project identified as the one its owner would use. Including "turn an idea into a practice" makes Stoic texts work as practical self-help on day one.

Alternatives considered:

- **Self-help first.** Close to the owner's reading and simple data, but it needs check-ins (scheduling, notifications) and the health policy to be good, and it exercises collections less. It becomes the next milestone, reusing the ideas facet and adding practices and check-ins.
- **Biography and memoir first.** Strong for the boundary story, but the real-person policy and the person voice add risk before the platform is proven.
- **Poetry or drama first.** Distinctive, but each needs a new structure facet, new rendering and audio work, which is more effort for a first release.

## 9. How this maps to the spec pack

- The **foundation data model** defines canonical text, locators, facts, entities, provenance, profiles, facets, boundary policies, voices and collections generically.
- **Area specs** provide the machinery every facet plugs into: import and structure detection, the ingestion framework, the boundary and context layer, the conversation engine, explorer views, the notebook, audio, and evals.
- **Genre profiles** (`spec/genres/`) are one document per genre. Each profile defines any facets it introduces, using the facet contract, and composes existing ones. Fiction introduces `narrative`; philosophy introduces `ideas` and `units`; self-help introduces `practices`; biography introduces `lives`; history introduces `chronology`; science introduces `current-knowledge`; poetry introduces `verse` and `poetics`; drama introduces `script` and `performance`; true crime introduces `case`. A new genre later means one new profile document, plus at most one new facet defined inside it.

## 10. Public-domain examples (summary)

All need the worldwide rule: author and any translator or editor whose work is included died before 1926, and the work was first published before 1930. Sources: Standard Ebooks where available (their own contributions are CC0), otherwise Project Gutenberg with all Project Gutenberg licence text and trademark references stripped and provenance recorded separately. Details and unverified items are in `landscape-08-public-domain-examples.md`.

| Genre | Bundled example | Notes |
|---|---|---|
| Fiction | Stevenson, *Strange Case of Dr Jekyll and Mr Hyde* | *1984* is the reference example in docs and evals but is never committed (in copyright in the US until 2045) |
| Fiction series (groups) | Baum, the Oz books (text only) | exclude illustrations by later illustrators |
| Philosophy and essays | Marcus Aurelius, *Meditations* (George Long) | Stoic collection adds Epictetus (George Long) |
| Self-help | Smiles, *Self-Help* | |
| Biography and memoir | Douglass, *Narrative of the Life of Frederick Douglass* | Franklin's *Autobiography* as alternate |
| History | Thucydides (Richard Crawley), one book as fixture | |
| Science and nature | Faraday, *The Chemical History of a Candle* | |
| True crime | a *Newgate Calendar* account (compilation to be verified) | fallback: De Quincey's Ratcliff Highway postscript |
| Poetry | Rossetti, *Goblin Market and Other Poems* | narrative poem: Longfellow, *Evangeline* |
| Drama | Wilde, *The Importance of Being Earnest* | Shakespeare from Standard Ebooks or Gutenberg, never Folger |
| Essay collection | Bacon, *Essays* | |

Rejected: Conan Doyle (died 1930), H. G. Wells, Seneca in the Gummere translation (translator died 1969), Chekhov in Garnett, Ibsen in Gosse or Sharp, Dickinson's 1890s editions.

## 11. Risks and open questions

1. **Model memory of famous books.** Strict data boundaries do not stop a model from recalling a famous ending. Mitigations: output screening against a per-book future-terms set, evals on fixtures, and a visible note that the risk exists. It cannot be fully closed.
2. **Progressive extraction cost.** Rolling dossiers and in-order extraction cost more than one whole-book pass and cannot be fully parallelised. The ingestion spec needs a cost estimate before every run, tiers (readable, searchable, full) and a cheap default model.
3. **Small local models** may not hold a voice or follow boundary and stance rules. Local models are supported, but quality claims are made only for configurations that pass the evals.
4. **Structure detection** on unstructured EPUBs (verse and scripts from presentational markup) will sometimes fail. Confidence scores, a fallback to prose and reader correction are required.
5. **Open boundary by default for nonfiction** is a product choice the owner should confirm; some readers will want progressive everywhere.
6. **Per-unit boundary** for poetry is new and untested with readers.
7. **Real-person rules** need the owner's judgement on living public figures and accused people.
8. **Check-ins** need notifications on iOS, which brings platform work into the self-help milestone.

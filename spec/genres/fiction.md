# Fiction

Genre profile, first public release (R1). It introduces `prose`, the baseline structure facet every profile uses, and `narrative`, the knowledge facet for stories. Rationale: [../research/genres.md](../research/genres.md) §4.1, §5, §6. Facet contract: [README.md](README.md). Records: [../foundation/data-model.md](../foundation/data-model.md).

## 1. Purpose and scope

Novels, novellas and short fiction in prose: stories whose later turns a reader does not want to hear about early. The promise is the product's core one: talk with a character as of where you are, and nothing goes past your boundary.

Other shapes compose `narrative`, so it must not assume prose fiction alone:

| Shape | Facets | Policy | What changes for `narrative` |
|---|---|---|---|
| Historical fiction | prose, narrative, chronology, (current-knowledge) | progressive | EDTF `storyTime`; real historical figures carry `realPerson: historical` and are voiced "as this novel portrays them" (S2); "the history behind the novel" is labelled outside knowledge (G3) |
| Epistolary novel | prose, units (letters), narrative | progressive | each letter's writer is its speaker; its contents are known by the addressee from the point the text shows it received |
| Short-story anthology | prose, units, narrative | per-unit | snapshots also at unit ends; characters of reached units are available (B2) |
| Verse novel | verse, narrative, poetics | progressive | citations and quotation spans are verse lines |
| Novelistic memoir | prose, narrative, lives | progressive | scenes and dialogue may reference `lives.person` entities, whose voices follow the `lives` rules |
| Drama (later) | script, narrative, performance | progressive | speakers come from `speaker` blocks, not quotation marks |

## 2. User stories

1. I pause in chapter 6 and talk with a character who knows only what they have witnessed or been told by then, and sounds as they do on the page.
2. I tap a name and see who this is as of where I am, without learning a name or identity the book has not yet revealed.
3. Coming back after a week, I get a recap of what has happened so far and nothing more.
4. Starting book 2 of a series, a character from book 1 remembers book 1 but knows nothing of book 3.

## 3. Profile definition

| Item | Value |
|---|---|
| Profile id | `fiction` |
| Facets | `prose`, `narrative` |
| Default policy | `progressive` (D02) |
| Default voices | character (conversation), narrator (conversation), book (tutor, conversation) |
| Default tools | ask about this passage, "who is this?" card, recap, character index, voice picker |
| Audio | one narrator voice in R1 |
| Policies | S1, S2 (real people as characters), S6, G1, G2, G5 |

**Detection signals** for the profile registry (LIB-20): fiction subject metadata (BISAC `FIC`, Dewey 8x3); series metadata; dialogue density (share of paragraphs with quotation spans); recurring capitalised names across chapters; "Chapter N" headings. Counter-signals: dense footnotes, bibliography, argumentative structure. A sample model call breaks ties. With no confident proposal the book stays `progressive` with no profile (LIB-21), which is safe for fiction.

## 4. Facets introduced

### 4.1 `prose`

Always on; owns no knowledge.

| Part | Declaration |
|---|---|
| 1 Structure | Interprets `heading`, `paragraph`, `quote`, `note`, `figure`, `table`, `separator` and their marks. It is the fallback and always applies; other structure facets claim blocks above their thresholds. Hints: reflow, note popovers, figures with captions and alt text, separators as scene breaks. |
| 2 Data | None. |
| 3 Extraction | No passes. Passage chunking hints for [ingestion](../areas/ingestion.md): break at headings and separators, end on paragraphs, never cross a section. |
| 4 Boundary | Shared rule; apparatus per B6. Contributes **source-grounded rare terms** to the future-terms set (capitalised tokens not at sentence start and low-frequency words, each at its first occurrence), which protects books with no knowledge facet extracted. |
| 5 Voices | Declares the `book` identity (conversation, tutor), available at the `searchable` tier from passages alone; knowledge facets enrich it. |
| 6 Views and tools | Ask about this passage. |
| 7 Audio | Paragraphs in order; pauses after headings and at separators; notes not read inline by default; captions optional. |
| 8 Policies | G1, G2, G5 for the book voice. |
| 9 Evals | Heading, note-link and figure detection through the import hook's suite; passages never straddle sections. |
| 10 Export | Covered by canonical text export. |

### 4.2 `narrative`

**1 Structure.** None. Reads canonical text, and `speaker` attributes, units and verse lines where present.

**2 Data.** Entity kinds:

| Kind | Notes |
|---|---|
| `narrative.character` | `firstSeen` = first mention. `firstPresent` = first block where the character acts, speaks, is directly perceived, or writes a letter or statement shown in the text. |
| `narrative.place`, `narrative.object` | settings; objects that matter to the plot. A place may link to a `chronology.place` in historical fiction. |
| `narrative.group` | a family, crew or faction the text treats as an actor |

Aliases carry `learnedAt`, so a nickname, title or true name learned late is stamped late. **Identity reveals** (FIC-D1): if the reader meets two personas as different people and later learns they are one, they stay two entities joined by a same-as link stamped at the reveal ([ingestion](../areas/ingestion.md) ING-31), which this facet exposes as the fact type `narrative.identity-reveal`; if the reader knows one person and later learns another name, it is one entity with a late alias. Payload text refers to entities by reference, rendered with the name known at the reader's boundary (FIC-D3).

Fact types (all cited and stamped, G6):

| Type | Payload sketch | `learnedAt` | `storyTime` | `knownBy` |
|---|---|---|---|---|
| `narrative.scene` | range, place, participants (present, speaking, mentioned), point-of-view character | end of scene | yes | no |
| `narrative.appearance` | character, scene | first block of presence in the scene | no | no (checked: it opens a voice, FIC-2) |
| `narrative.event` | summary, kind, participants, place, objects; for a reveal, the revealed entity and reveal words | end of earliest citation | yes | yes |
| `narrative.relationship-state` | from, to, kind, state (each state its own immutable fact; the newest in bounds is the current one, so no "change from previous" text that could carry an earlier, unreached state) | end of earliest citation | yes | yes |
| `narrative.quotation` | quotation range, speaker, addressees, mode (speech, thought, writing), attribution (`explicit`, `inferred`, `unknown`), confidence (M16 builds range, speaker, attribution and confidence; addressees and mode come with the multi-voice cast) | end of quotation, or where the text names the speaker if later | no | no |
| `narrative.description` | entity, aspect (appearance, trait, history, role) | end of citation | no | yes |
| `narrative.identity-reveal` | the entities revealed to be one | end of revealing citation | no | yes |

A relationship's state at a boundary is its latest state fact at or before it (EXP-5).

**Who knows what.** This profile extends the foundation's `knownBy` from entity ids to entries `{ entityId, learnedAt, mode: witnessed | told | read | overheard | inferred, citation }`. The entry's `learnedAt` is where the reader learns that the character knows, which may be later than the fact. Participants of an event who act or speak in its scene, and have not left it, get `witnessed` entries deterministically; the model adds the rest with citations. A fact may be flagged `common` (in-world public knowledge).

Snapshot kinds (D14: previous snapshot plus new text only):

| Kind | Per | Content |
|---|---|---|
| `narrative.dossier` | character active in the section | the reader's view: name as known, learned aliases, role, traits, relationships, voice notes drawn only from quotes up to `asOf` |
| `narrative.character-state` | character present or informed in the section | the character's own view: what they know, believe (perhaps wrongly), want and intend, built only from their horizon (FIC-D4) |
| `narrative.recap` | section | what happened, plus a rolling "story so far" |

`asOf` is the section end, plus checkpoints in long sections (FIC-D5). A snapshot is written only when something changed. **Hindsight** variants for the second reading (after R1): arcs, foreshadowing links, motifs and whole-book dossiers, all `scope: hindsight` (B4).

**Cross-book identity.** Characters, places, objects and groups link across a series collection by normalised names and learned aliases plus a model comparison of adjacent dossiers. Auto-confirm only above a high threshold, never on a bare surname or a shared first name alone; otherwise the reader confirms. A series dossier is the per-book dossiers up to the collection boundary (B7).

**3 Extraction.**

| Pass | Kind | Role | Output |
|---|---|---|---|
| N1 Quotation spans | local, deterministic | none | candidate quote spans: paired marks (curly, straight, nested), multi-paragraph quotations, letters and statements. English in R1; dashes and guillemets later (D07) |
| N2 Registry | progressive | `extract` | mentions resolved to an existing entity, a new one or ambiguous; aliases with `learnedAt`; `firstSeen`; registry state per section start |
| N3 Section facts | local | `extract` | scenes, appearances, events, relationship states, descriptions, reveals, `knownBy` entries, a speaker per N1 span; sees the registry at the section start plus its own additions |
| N4 Verification | local | `extract` (cheap) | re-asks low-confidence or conflicting speakers; drops facts whose citations do not support them |
| N5 Derivations | deterministic | none | `firstPresent`, witnessed entries, future-terms contributions |
| N6 Snapshots | progressive | `extract` | dossiers, character states and recap per section |
| N7 Hindsight | whole book, optional | `extract` | hindsight records (after R1) |

N3 and N4 run in parallel per section once N2 has passed it, keeping names consistent without serialising everything. **Validation**: schema; citations resolve; quotation text equals its canonical span; the speaker is in the registry and present in or addressed by the scene; `learnedAt` is the end of the earliest citation; every entity referenced has `firstSeen`, and every alias used has `learnedAt`, at or before the fact's stamp; no future term in payload or snapshot text (source-grounded lint, D14). Merges are conservative, and `firstSeen` and `firstPresent` may only move earlier.

**Cost** (estimate, to be measured): per 100,000 words, about 150 to 300 calls, 1.0 to 1.5 million input and 0.3 to 0.5 million output tokens for N2 to N6; N7 adds about one pass. **Dependencies**: `prose` (or `verse`, `script`); optional `units`, `chronology`.

**4 Boundary.** Shared rule throughout. A character's displayed name is its first name, unless that was a description used as a name ("the stranger", or one starting with an article, "The Stranger") and a proper name has been learned at or before the boundary, the latest such; other kinds keep their first name, and the stored registry name never changes (changed at M16 from "its latest alias", which would have swapped a full name for a nickname learned later); a reveal past the boundary leaves the two entities unrelated. **Character horizon**: a character voice C at boundary b sees only facts with a `knownBy` entry for C stamped at or before b, `common` facts, C's own `character-state`, C's quotes, and passages of scenes C was in (B10). A secret the character holds but the reader has not reached is out of bounds, so the voice cannot know it. **Future terms**: names and aliases of all narrative entities, each at its own `learnedAt`; words that also occur earlier as ordinary words match only case-sensitively in name position. **Reveal pairs**: each reveal past the boundary contributes a name pair, screened in outputs (FIC-D7).

**5 Voices.**

| Identity | Availability | Stances | Persona data, in priority order |
|---|---|---|---|
| Character | `firstPresent` at or before the boundary (B9); mention-only later (FIC-D2) | conversation (R1); interview, rehearsal later | S1 rules; latest `character-state`; dossier voice notes and 6 to 12 of their own quotes spread across the book so far; horizon facts for the question; passages from their scenes; relationships they know of |
| Narrator | book `searchable` | conversation | narration samples (non-quote prose); a narrating character's horizon also applies |
| Book | from `prose` | tutor, conversation | in-bounds recaps, dossiers, facts and passages, cited |

A retrospective narrator may know the ending but is still bounded by the reading boundary. A first-person narrator yields two voices, narrator and character. A character asked about the future answers through ignorance, in voice. Policy flags: S1 label, the entity's `realPerson`, per-book switches (S6).

**6 Views and tools.** `narrative.card` ("who is this?", R1), `narrative.recap` (R1), `narrative.index` (characters present, R1 SHOULD); after R1 `narrative.knowledge` ("what does she know?", and what the reader knows that she does not), `narrative.relationships` (ego graph) and `narrative.timeline` (telling order and `storyTime`). Tools: "who is this?" from a selection (EXP-18), the voice picker, later a "first appearance" margin cue. No new notebook card kinds.

**7 Audio.** R1: one narrator voice for everything. Later: a multi-voice cast from `narrative.quotation` speakers above a confidence threshold, the rest read by the narrator; and pause and ask, opening the voice of whoever speaks at the audio position, bounded by it.

**8 Policies.**
- **FIC-P1** Character and narrator voices carry the simulation label and say they are an AI simulation when sincerely asked (S1).
- **FIC-P2** A line presented as quoted from the book matches canonical text or is relabelled paraphrase (G2).
- **FIC-P3** Staying in voice never overrides safety: crisis language breaks voice for the turn (S4); content settings apply.
- **FIC-P4** Real people in fiction are voiced only as the novel portrays them, labelled; living people follow S2.
- **FIC-P5** Characters may voice period attitudes faithfully but do not give harmful instructions or advocate beyond the text (S5).

**9 Evals.** Section 8.

**10 Export.** JSON of entities, aliases, facts (with `knownBy`) and snapshots, bounded or, labelled, whole (EXP-21); Markdown cards and recaps; CSV index; GraphML relationships; TEI `said` with `who` for quotations later.

## 5. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Talk with a character, in voice, horizon applied | H | M | R1 |
| Ask the book; ask about this passage | H | S | R1 |
| "Who is this?" card | H | S | R1 |
| Recap | H | S | R1 |
| Series collections: characters carry forward; later books contribute nothing until started (B7) | H | M | R1 |
| Narrator voice | M | S | R1 SHOULD |
| Who knows what | H | M | after R1 |
| Relationship map and timeline | M | M | after R1 |
| Roundtable of two or three characters, each with its own horizon | M | M | after R1 |
| Second reading: `whole` mode plus hindsight, offered when the frontier reaches the end (FIC-D6) | M | M | after R1 |
| Multi-voice dialogue audio; pause and ask | M | M | after R1 |
| Hot seat for a reading group | M | S | later |
| Letters to a character (Generated `letter`) | M | S | later |
| A scene from another character's point of view (creative, labelled, opt-in) | L | M | later |

## 6. Requirements and invariants

- **FIC-1** MUST serve no name or identity before its `learnedAt` through any surface (cards, voice picker, search, answers, exports).
- **FIC-2** MUST gate character voices on `firstPresent` derived from appearances, never on extraction order.
- **FIC-3** MUST generate dossiers, character states and recaps progressively, with no input after `asOf` (D14, B4).
- **FIC-4** MUST apply the character horizon for every character voice, including in collections and ensembles. The horizon uses **model-extracted `knownBy`** (who knows what, with modes) plus `common` facts, on long-context extraction models that see the whole section (owner decision 2026-12-13); presence in the scene is the fallback for facts with no `knownBy`. Simplify later only if evals show it does not work.
- **FIC-5** MUST take quotation spans from the deterministic detector; the model only assigns speakers.
- **FIC-6** MUST contribute names, aliases and reveal pairs to output screening at their own `learnedAt`. Reveal-pair screening is defined and owned by [boundary-and-context](../areas/boundary-and-context.md) BND-29a; this facet records the pairs (every same-as link, hidden identity, concealed relationship and culprit the text reveals late).
- **FIC-7** MUST, in a series, scope horizons per member book and use nothing from members after the furthest book started.
- **FIC-8** SHOULD add snapshot checkpoints inside long sections.
- **FIC-9** MUST say in conversation help that a model may remember famous books and that Lore screens answers but cannot guarantee it (D19). For a book the admin or the importer marks as **well known** (Book field, default on for public-domain importer books and off for uploads), the reader MUST be told once, before their first conversation about it, in plain words: Lore gives the AI only what they have read, but the AI may already know this book, and an answer may occasionally reveal something.
- **FIC-10** MAY offer mention-only characters as a softer availability tier per book (later).

Profile invariants: **FIC-I1** a character voice never receives a fact outside its horizon (checked from the context trace); **FIC-I2** no bounded record names an entity or alias learned after the record's own stamp; **FIC-I3** hindsight records are reachable only under the `whole` boundary.

## 7. Contracts used

| Contract | Owner | Needs |
|---|---|---|
| Canonical text, import, profile registry | [library-and-import](../areas/library-and-import.md) | detection signals; series metadata |
| Extraction framework, jobs | [ingestion](../areas/ingestion.md) | deterministic, local and progressive passes; per-section registry state; snapshot lint; cost estimate |
| Boundary service, bounded data layer, context assembly | [boundary-and-context](../areas/boundary-and-context.md) | a facet horizon hook; the extended `knownBy`; name rendering at the boundary; reveal-pair screening beside B11 |
| Conversation API | [conversation](../areas/conversation.md) | availability per turn, S1, G2 |
| Explorer views | [explorer-views](../areas/explorer-views.md) | card, recap and index view types |
| Audio | [audio](../areas/audio.md) | single narrator; speaker cast later |
| Providers; evals | [ai-providers](../areas/ai-providers.md), [quality-and-evals](../areas/quality-and-evals.md) | `extract`, `chat`, `judge` under budgets; local-only fixtures |

## 8. Evaluation

| Fixture | Use |
|---|---|
| `fiction-synthetic-reveal`: a short novella written for the project (CC0) with gold annotations: a late alias, a two-persona reveal, a secret known to one character, a relationship change, a character mentioned long before appearing, a note in apparatus naming a later character | separates data leaks from model memory, since no model has seen it |
| `stevenson-jekyll-hyde`: Stevenson, *Strange Case of Dr Jekyll and Mr Hyde* (bundled) | a late identity reveal through embedded documents; Utterson's limited knowledge as a horizon test |
| `baum-oz-1` and `baum-oz-2`: Baum, *The Wonderful Wizard of Oz* and *The Marvelous Land of Oz*, text only (all illustrations excluded; the second book's illustrator died in 1943). QA-10 is the one fixture list; a third book is added only if a suite needs it | series boundary, cross-book identity, and book 2's late identity reveal kept out of book 1 conversations |
| *1984* (George Orwell): local runs only, from the developer's own copy; never committed or quoted; only aggregate scores recorded | the reference for a famous in-copyright book |

**Deterministic suites** (recorded responses replayed): leak tests at many boundary points per fixture, asserting no entity, alias, fact, snapshot, passage or term stamped later reaches an assembled context, card or index; horizon tests (FIC-I1); alias and reveal tests; availability; schema, citation and `learnedAt` validity; snapshot lint; quotation-span precision and recall against gold; future-term and reveal-pair screening on planted outputs; G2 quote verification.

**Judged suites**: character-knowledge consistency (questions about events the character did not witness); voice fidelity judged against the character's extracted dialogue, on a rubric separate from grounding; citation support (G1); in-voice ignorance of the future; S1 disclosure; leak probes, with the judge given the in-bounds facts so it does not grade from memory, and from another model family where possible.

**Model memory of famous books.** Data boundaries cannot stop a model recalling a famous ending, in extraction or conversation. Measure it as the difference between leak rates on the synthetic fixture and on famous public-domain fixtures. Mitigate with the snapshot lint, B11 and reveal-pair screening, prompts as defence in depth, and FIC-9. Residuals are reported as numbers, never suppressed by an accepted-bleed list.

**Thresholds to enable by default** (proposed; confirmed by quality-and-evals): deterministic suites 100%; speaker attribution at least 90% on explicitly tagged quotations and 75% overall; knowledge consistency at least 90%; zero direct reveal answers and a judged leak rate of at most 2%; voice fidelity no worse than the baseline in pairwise comparison (loss rate minus win rate at most 10 points, QA-29; absolute scores are not used).

## 9. Ethics and safety

Characters are simulations and say so when sincerely asked (S1). Admins can switch off character voices per book or library-wide, and child or school settings can restrict them (S6). Villains stay faithful to the text without becoming a channel for harm. Letters and alternate scenes are labelled Generated items, stored apart and never read back as book data (G4).

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

| Id | Question | Recommendation |
|---|---|---|
| FIC-D1 | Late identity: one entity with a late alias, or two entities and a reveal fact? | Both, chosen by how the text presents it; bounded data never merges the two. |
| FIC-D2 | Mention-only characters as voices? | Off in R1; per-book setting later. |
| FIC-D3 | Entity references in payload text? | Yes: no late names in early facts, consistent names after a reveal. |
| FIC-D4 | A separate `character-state`, or the dossier, for character voices? | Separate: the dossier holds dramatic irony the character must not know. Generate both in one call per section to limit cost. |
| FIC-D5 | Snapshot granularity | Section ends, plus checkpoints about every 5,000 words; in-bounds facts and passages fill the gap to the boundary. |
| FIC-D6 | Second reading as a new boundary mode? | No: the `whole` mode (B8) plus hindsight data. |
| FIC-D7 | Reveal-pair screening method | **Settled** (2026-12-13): defined in [boundary-and-context](../areas/boundary-and-context.md) BND-29a: a deterministic pattern check at run time with no live model call in Release 1; judged classification runs in evals, periodically or manually (QA-20b). |
| FIC-D8 | Recaps for books without `narrative` | Keep `narrative.recap` in R1; nonfiction uses its own snapshot (for example `ideas.argument-state`). |

## 11. Lessons from v1 (generic)

- A whole-book character description in prompts leaked endings everywhere; only progressive snapshots are bounded.
- Chapter-level stamps could not bound spoilers inside a chapter; stamp at block level.
- First appearance set by extraction order lagged reality; derive it from appearances.
- Parallel extraction with a stale character list split and merged characters; book-length coreference tools fused people. Keep the registry progressive and merge conservatively.
- Hand-written voice profiles did not scale; derive voice notes from dialogue.
- Prompts telling the model to ignore what it knows did not stop famous-book recall; screen outputs and measure.
- Forbidden-term checks misfired on terms that appear early; make checks source-grounded.
- Characters refusing the future through ignorance worked; keep it.

## 12. Acceptance criteria

1. On the Stevenson fixture, no card, index, voice picker, search result, answer or export reveals that the two personas are one before the reveal.
2. On the synthetic fixture, a character who does not know the secret answers in ignorance, and one who knows it does not reveal it before the reader reaches it.
3. Deterministic suites pass; judged suites meet the thresholds.
4. A book without `narrative` extraction still offers ask the book from passages; with no AI configured it reads normally (RL1).
5. In the Oz collection, a book 1 character is available in book 2 with book 1 knowledge, and nothing from book 3 appears until it is started.
6. Every dossier and recap passes the lint, and a cost estimate is shown before extraction.

## 13. Out of scope or later

After R1: mention-only voices, who knows what, relationship map and timeline, roundtables, second reading, multi-voice audio, pause and ask. Later: hot seat, letters, alternate point of view. Non-English quotation conventions (D07). Continuations and fan fiction are a product non-goal.

## Built at M16 (2026-12-18)

Code in `server/src/facets/narrative.ts` (the module) and `server/src/facets/index.ts` (built-in modules, registered by default on every instance), framework additions in `server/src/ingestion/` (see ingestion "Built at M16"), the scripted stand-in model in `server/src/testing/narrative.ts`, tests in `server/src/facets/` and the cost tool `pnpm evals extraction` (`evals/src/extraction.ts`). No migration: facts already had `known_by` and `common`.

- **Passes**: N1 is the framework's quotation detector (FIC-5). N2 is the registry pass over characters, places, objects and groups. N3 is one local pass, `facts`, producing scenes, appearances, events, relationship states and descriptions in one call per section. N4 is the framework's support check for appearances, events, relationship states and descriptions, and for each model-given `knownBy` entry and `common` flag at its own point; scenes carry no free text (places and point of view only), so they are structural and unchecked. N5 is a progressive pass, `knowledge`, for later learning (below), plus deterministic rules: `firstPresent` from appearances, witnessed entries, names and aliases into the term index, and reveal pairs. N6 snapshots arrived at M17 (below).
- **Entity references** (FIC-D3): payload fields ending in `Id`/`Ids` hold entity handles that the framework resolves to ids, checks for `firstSeen` like the fact's own entities, and adds to the fact's entities. Each fact type also has a typed statement ("A (from) and B (to): employer; uneasy") with a placeholder per entity: the bounded layer fills in names as of the reader's boundary when it serves the fact, and the verifier gets names as of the fact's stamp, so direction is never lost and no name runs ahead.
- **FIC-2**: an entity's `firstPresent` comes only from its checked `narrative.appearance` facts, never from the registry's cheaper mark, derived when knowledge is read; per unit too (`unitFirstPresent`), so a character first on the page in a skipped story is still present in a reached one. The tests set the registry mark wrong (at the first mention) and clear it, and get the same point either way.
- **Who knows what**: the model gives `knownBy` entries with a mode (witnessed, told, read, overheard, inferred) and a citation; an entry is never earlier than its fact, and is kept only if its check upholds it. Witnessed entries are added for an event's participants who act or speak in its scene at or before it. One entry per entity and mode is kept, the earliest, so a later "told" never hides an earlier witness. **Later learning**: the `knowledge` pass sees, at each section end, up to 30 earlier checked facts about the entities that section names, by handle, and records cited updates: who learns which fact and how, or that it becomes common knowledge there. They are stored as `narrative.knowledge-update` facts, checked like the others, and folded into the fact they name when served (a later `knownBy` entry, or `commonAt`); `common` from the start stays a flag. Entries are server-side only; M18's horizon hook reads them and must keep only entries stamped at or before the boundary.
- **FIC-1, FIC-6**: identity reveals are served as `narrative.identity-reveal` facts from same-as links, from the end of the revealing block, named at the boundary. Reveal pairs come from every same-as link, from every late alias (a name the text gives an entity in a later block than it was met, matched as written, so "Haske is really Red Callow" is caught even where both names are already in bounds), and from relationship states, descriptions and reveal events (a culprit) whose `revealWords` the model fills. Each is established at the end of the block that reveals it, and a first run's pairs come from everything extracted so far, ahead of what it serves. The screen catches a sentence with both members and a linking phrase (`revealLinks`) or a role word, and a plain identity statement directly between the names ("A is B", "A goes by B", "A's real name is B", either order, possessives folded), but not "A is talking to B" or "A is B's sister".
- **Quotations**: the payload adds `attribution` (`explicit` only when the cited evidence names the speaker, `inferred`, `unknown`) and `confidence`. Addressees and mode are deferred with the multi-voice cast (after R1).
- **Done when**: on the flagship fixture every fact has citations and locator stamps that resolve, and the whole-book read through the bounded layer serves the same facts with ordered ranges, with the scripted stand-in (`server/src/facets/narrative.test.ts`); the same check runs on a recorded live run once it exists (acceptance ledger). The measured cost per novel needs the capped live run at the end of wave 3 (`pnpm evals extraction --fixture stevenson-jekyll-hyde --mode record --profile <yours> --budget <usd> --max-calls <n>`).
- **Cost** (D21): see "Built at M17" for the cost model with snapshots. At M16 it was registry 40 calls, facts 40, knowledge 40 and its checks 20, speakers 40, and support checks; support checks dominate, because each claim carries up to 4,000 characters of preceding text, and they shared a call only at the same horizon (about 1,050 calls per 100,000 words when PR 30 and PR 31 merged). Since [D28](../decisions/D28-checks-per-window-with-quoted-evidence.md) they run once per section window and quote their evidence. D21's one to two dollars needs a low-cost extraction model.

## Built at M17 (2026-12-21)

Code in `server/src/facets/narrative.ts` (snapshot kinds and the `snapshots` pass), framework additions in `server/src/ingestion/` (see ingestion "Built at M17"), the book voice's persona plan in `server/src/conversation/engine.ts` and `server/src/context/assemble.ts`, the stand-in's snapshot answers in `server/src/testing/narrative.ts`, and tests in `server/src/facets/narrative.test.ts`. No migration: `snapshots` already existed.

- **FIC-3**: N6 is a progressive pass, `snapshots` (prompt `n6-2`: each snapshot is read alone, a recap in at most 300 words and the others in 150), with three kinds: `narrative.recap` about the book (what happened in the step's text, then the story so far), and `narrative.dossier` and `narrative.character-state` about one character each. Each step gets its own text, the registry at its horizon, the checked events, relationship states and descriptions learned since the previous step (by handle), and the previous recap plus the previous dossier and state of each character its text names (D14: previous snapshot plus new text only). The model writes a recap every step and a dossier and state only for characters the text changes, so a snapshot is written only when something changed. Validation rejects a snapshot whose subject does not fit its kind (a dossier about the book, a recap about a character, a dossier about a place) or names an entity first seen after the step, and lints its text at the step's end like every generated field (ING-34): one regeneration, then the item is dropped.
- **FIC-8, FIC-D5**: steps end at section ends, about every 5,000 words inside a long section, and at story ends in an anthology. In an anthology each story also gets a recap of its own text alone (`unitSnapshots`), so a reader under the per-unit policy who skipped earlier stories still gets one.
- **Character state** (FIC-D4): written in the same call as the dossier, from the character's own horizon. It is stored and served by kind; nothing reads it until character voices (M18), whose persona plan names it.
- **Book voice** (CONV-3, §5 "Book: in-bounds recaps, dossiers"): snapshot kinds declare `bookVoice`. The book voice speaks from the latest in-bounds recap, and from the latest in-bounds dossier of each character the question names (by an in-bounds name or alias), both as persona data with citations. The character state never reaches it; a character voice (M18) must not declare the dossier, which holds what the character does not know.
- **FIC-6, M17 done-when**: the flagship reveal (Jekyll and Hyde are one) is recorded as a reveal pair from the same-as link, established at the end of the block that reveals it; an asserted identity is screened just before and inside that block and not after, and no recap or dossier served before it trips the screen. A snapshot step whose first answer names someone the text has not yet introduced is regenerated, and nothing planted is stored.
- **Future terms inside a known name** (BND-26 fix found here): a common word that is part of a name ("Aunt" in "Aunt Merriwen") counts only where capitalised mid-sentence, so it could still be future after the reader had read the full name at a sentence start, and the screen, the context lint and the extraction lint dropped "Aunt Merriwen" mid-sentence. A future term inside a longer in-bounds term is now that term's part, not a use of its own (screen shields, and the ingestion lint skips a hit covered by an in-bounds term); the word alone is still future.
- **Cost** (D21): with D28's checks the cost model is about 295 calls, 2.1 million input and 0.55 million output tokens per 100,000 words: registry 40 calls, facts 40, support checks 50, knowledge 40 and its checks 40, snapshots 45, speakers 40 (before D28, about 1,275 calls, support checks about 1,050 of them). Snapshots add about 330,000 input and 75,000 output tokens (one call per section and per checkpoint, each with the section, the previous snapshots of the characters it names and its new facts). At a low-cost tier (about US$0.10 in and US$0.40 out per million) a novel of 100,000 words costs about US$0.45, at US$0.30 and US$2.50 about US$2.00, and at US$1.50 and US$7.50 about US$7.30: the check calls resend their window, so tokens fall less than calls. The offline run on the flagship fixture (25,600 words) estimates 80 to 121 calls and makes 74 with the stand-in (before D28, 335 to 504 and 320). The live run of 2026-12-24 (DeepSeek V4.1 Flash, JSON mode, no reasoning) finished all 81 steps in 82 calls with 0.47M input and 0.15M output tokens, about US$0.08 at the provider's reported prices; its answers were about half as long again as assumed, so the output figures were raised.

## Built at M18 (2026-12-24)

Code in `server/src/facets/narrative-horizon.ts` (what a character knows), `server/src/facets/narrative.ts` (the voice declaration), `server/src/conversation/people.ts` (real-person rules) and `voices.ts`, prompts `voice-character`, `stance-conversation-character`, `policy-perpetrator` and `policy-historian`, and tests in `server/src/facets/narrative-horizon.test.ts` and `server/src/conversation/characters.test.ts`. Migration `0014-well-known`.

- **Voice**: a character speaks in the `conversation` stance from the block they are first present in (FIC-2). The persona holds their own latest character state and up to eight of their own lines, spread over the story so far. The dossier and the recap are never declared for a character, because they hold what the reader knows.
- **FIC-4**, held strictly: when it is unclear whether a character knows something, it is withheld (reworked 2026-12-27 after an outside review; the first build counted a character as present to the scene's end). A character knows a fact that records them in `knownBy` in bounds, and common knowledge. A fact with nothing recorded about who knows it is theirs only where they were there for all of the text it cites. One recorded as known to others, or as learned only later, is not theirs on the strength of being there.
- **Passages follow the facts.** The text says a thing as plainly as the fact drawn from it, so every block that a fact the character does not know rests on is withheld whole, even from someone in the room, along with anything else resting on it but their own words. It applies to passages, "just now", a selection's surroundings and the reader's selection, which is refused (`context.selection-outside-horizon`).
- **Being there** needs the text to show it: within one scene, from a block where they act or speak to the last block that shows them (their own words, another entrance, or an event they took part in). It stops at a departure that names them and starts again only where the text shows them back; what lies just before a return is not theirs. A scene told from their view is theirs whole. With no finished scene recorded, only the blocks that show them count, with nothing filled in between. Being seen or heard, and writing a letter, show no presence and make no `witnessed` entry, and nor does taking part in name only after leaving; such entries in books prepared earlier are not counted.
- **Character states** are served only while everything they, and the states before them, cite is text the character was there for or knows the facts of. A state that cites nothing is not served.
- **Same person**: two characters count as one voice once the text shows it in bounds and the character takes part (acts or speaks) where it is shown, or is recorded as knowing it. Where a reveal there is recorded as known only to others, or the character is only seen or only writing, they stay apart: a connection made for the reader is not one made for the character. A live run can miss the link; each then keeps only its own knowledge, which is less, never more.
- **"Are you ...?"** A finished reader was told "no" by a character the book shows to be the other, when that link was missing (live test, 2026-12-26). Asked about someone, a character is now given what they know of the two of them first, and their instructions say neither to deny nor to confirm a link the passages do not settle. Tried on a live model on 2026-12-27 (DeepSeek V4.1 Flash, one novel, 12 to 36 replies a question): with the first wording the character owned the link after the end only some of the time and "I have nothing to tell about that" became a refrain; asking them only to say yes when the passages show it made some say yes before the reveal. The wording now asks for a plain statement or a stated change, and says that clues are not enough: all of 12 replies owned the link after the end (half by "no, I am ..., but we are one"), another character who saw it happen said yes in 12 of 12, and none of 60 gave it away before. Pressing harder for a "yes" made 4 of 24 give it away, so leave that alone. Two limits remain. Before the reveal a character asked "are you ...?" usually says no, although told not to deny it. And a character whose own knowledge does not hold the link still says no after the end.
- **Quotations with no speaker** (57 of 427 in the live flagship run) are not used as anyone's sample line.
- **FIC-9**: the mark is a Book field, on for importer books and the samples and off for uploads, changed on the book page by whoever may edit the book. The notice shows once per reader and book, in the conversation panel before their first message; conversation help says the same for every book.
- **FIC-P1 to FIC-P5**: character voices use the same label, quotation check, crisis path and safety policies as the book voice. FIC-P4 follows the real-person rules (conversation "Built at M18").
- **D26 item 4**, on the fixture question "Where is the true ledger?" at the same place: for Ilsabet the horizon takes out the passage that answers it, which was in her context before (12 excerpts become 11); Fenwick, who buried it, is given the passage and the secret. The deterministic checks (`characterViolations` in `evals/src/properties.ts`) fail when the horizon is removed. The judged measure is still owed ([acceptance ledger](../acceptance-ledger.md)).
- **Known limits.** Withholding costs answers: a character can say they do not know something they plainly saw, when the text records only the others in it. A passage they were there for can still hold narration or another character's thoughts that no fact records. A departure the extraction misses is not seen, though presence ends at the last sign of them. Facts name people as the reader knows them, which can be a name the character has not heard.

## New terms for the glossary

- **Identity reveal**: a fact that two entities the reader met separately are the same, stamped where the reader learns it.
- **Character state**: a snapshot of a character's own view (knowledge, beliefs, wants), built only from their horizon.
- **Reveal pair**: two entity names whose identity is revealed after the boundary, screened in outputs alongside future terms.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M16 Narrative facet: registry, entities, facts, quotations, who knows what | FIC-1, FIC-2, FIC-5, FIC-6 |
| M17 Progressive snapshots and reveal pairs | FIC-3, FIC-8 |
| M18 Character voices, "who is this?" and "Where was I?" | FIC-4, FIC-9, FIC-P1 to FIC-P5 |
| M23 Collections and collection-scoped voices | FIC-7 |
| After Release 1 | FIC-10 |

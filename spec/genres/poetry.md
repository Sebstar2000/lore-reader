# Poetry

Genre profile, after R1. It introduces the `verse` structure facet and the `poetics` knowledge facet, and composes `units` ([philosophy-and-essays.md](philosophy-and-essays.md)) and, for narrative poems, `narrative` ([fiction.md](fiction.md)). Design source: [research/genres.md](../research/genres.md) §3 and §4.7. Requirement prefix: `POE-`.

## 1. Purpose and scope

The profile covers poetry collections, selected and collected poems, sonnet sequences, book-length narrative poems and verse novels. Its job is to make a poem readable as a poem (lineation, indentation, stanzas, line numbers) and to make close reading easier without flattening the poem. It also lets the reader hear the poem read with line-aware pacing.

Two facets carry it:

- `verse` describes the shape of the text: poems, stanzas, lines. Other profiles reuse it: drama for plays in verse ([drama.md](drama.md)), fiction and essays for embedded verse quotations, and any verse novel.
- `poetics` describes the poem as an object of study: form, computed scansion and rhyme, devices, imagery, speaker and addressee, and links between poems.

Mixed shapes compose: a narrative poem or verse novel is `verse` + `poetics` + `narrative` under the progressive policy; a play in verse is `script` + `verse` + `narrative` + `performance` (+ `poetics` if the reader enables it).

**The rule that shapes the profile:** meter, syllables and rhyme are **computed** deterministically from a pronouncing dictionary. The model interprets those values. It never counts.

## 2. User stories

1. As a reader of a collection, I open any poem and see its lines, indentation and stanzas exactly as set, with line numbers if I want them.
2. As a reader, I select a line and ask what an image means; the answer cites lines by number and offers more than one reading where the text supports it.
3. As a student, I toggle an overlay that shows stresses, syllable counts and rhyme letters, and I trust it because it is computed, not guessed.
4. As a listener, I hear the poem read with pauses at line ends and stanza breaks, no pause mid-phrase where a line runs on, and the words lit up as they are read.
5. As a reader of a narrative poem, I talk to its characters without learning what happens in later parts.
6. As a reader, I ask the poet about a poem, and the poet answers from their poems, not from invented biography.
7. As a reader of a dramatic monologue, I question the poem's speaker, clearly labelled as a simulated persona.
8. As a writer, I draft my own poem in reply to one I have read, in a separate workshop, and get comments that never rewrite my words.

## 3. Profile definition

| Item | Default |
|---|---|
| Profile id | `poetry` |
| Facets | `verse`, `units`, `poetics`; plus `narrative` for narrative poems and verse novels |
| Boundary policy | `per-unit`: a poem is available in full once reached (B2, BND-3). `progressive` when `narrative` is enabled or the book is one long poem in parts |
| Voices | book in `close-reader` (default) and `tutor`; poet as `author` in `interview` and `conversation`; poem's speaker as `character` for dramatic monologues, labelled; narrative characters under `narrative`'s rules |
| Tools | line numbers, sound and meter overlay, ask about this line, form explainer card, performed reading with read-along; later: echoes, response-poem workshop, paraphrase toggle |
| Audio | line-aware pacing (section 4.1, part 7), optional `prosody` hints |
| Policies | S1, S2 (poet and real-person personas), S4 (reader's own writing), G2 (multi-line quotations), G3 (poet biography is outside knowledge), G4 (workshop), POE invariants below |
| Detection signals | `verse` coverage above 60% of body blocks; many short titled units; metadata subjects or classification codes for poetry; a single long unit with parts and a high `narrative` signal pushes towards `progressive` |

**Why per-unit, and when progressive.** Collections are read out of order and a lyric has no plot to spoil. Under per-unit, poems in a sequence still unlock one by one as the reader reaches them. Progressive matters only where one poem is long and tells a story (a narrative poem in cantos or parts) or where the whole book is a story (a verse novel), so detection proposes progressive for those.

## 4. Facets introduced

### 4.1 `verse`

**1. Structure.**

- Block type `line`, one per verse line, with the foundation attributes `stanzaId`, `lineNumber`, `indent` (integer level), `splitPart` (`initial`, `medial`, `final` for a line shared across speakers or a dropped half-line). Poem boundaries become units of kind `poem` (Unit extension in [library-and-import](../areas/library-and-import.md) §7); the `units` facet owns the unit record and its per-unit semantics.
- Added attributes (extension, see section 7): `lineNumberSource` (`source` when the edition prints numbers, `computed`, or `none`) and `numberingScope` (the unit, section or scene where numbering restarts). The composing facet sets the scope: `verse` per poem, or per top-level part for book-length poems; `script` per scene.
- Titles, epigraphs, dedications and attributions inside a poem use `heading` and `quote` blocks, never `line`, so they are not counted.
- Split lines share one `lineNumber`. Lines inside a script speech carry `speechId` and `speaker` as well.
- **Detection**, in the contract order, per section:
  1. Explicit semantics: `epub:type` with the z3998 vocabulary used by Standard Ebooks (`z3998:poem`, `z3998:verse`, `z3998:song`, `z3998:hymn`), Standard Ebooks' per-line spans and indent classes, ARIA roles. Confidence high. The exact poem-level terms and indent classes MUST be checked against the current Standard Ebooks manual before coding (verify).
  2. Markup heuristics, scored: line-break density (`<br/>` runs or one-line paragraphs), short rag-right lines with low length variance, an initial capital on most lines, indentation classes or leading spaces, stanza gaps, regular syllable counts per line (computed with the `poetics` dictionary, which needs no AI), and common source classes such as `poem` and `stanza`. Prose with hard-wrapped lines (lines over about 70 characters, no initial capitals, paragraph-final short lines) scores low.
  3. A model tie-break on a sample, only for sections between the low and high thresholds, through the provider layer (LIB-22).
  Below the threshold the section stays prose, with a preflight note. The reader can accept, reject or mark a range as verse in preflight (LIB-23); a later correction is a re-conversion and produces a new content version, with anchors remapped (P3).
- **Rendering hints** (existing vocabulary, [reading-engine](../areas/reading-engine.md) §6.6): `verse.preserveIndent: true`, `verse.lineNumbers: off` by default (reader can choose every 5), `verse.keepStanzas: 8`, `units.startOnNewPage: true` for collections. ENG-8 already requires one block per line, hanging indents for wrapped lines, stanza spacing, stepped split lines and numbers only from `lineNumber`; ENG-24 forbids splitting a line across pages. Proposed new hint: `verse.lineNumberStyle` (`margin` or `inline-right`), a minor engine API version.

**2. Data.** No entities or facts; the output is canonical text. Copy and quotation of a multi-line range keep line breaks; inline quotation display uses " / " between lines and " // " between stanzas.

**3. Extraction.** None. `verse` runs at import (LIB-18). Cost: no model calls except the optional tie-break, at most one capped sample call per ambiguous section.

**4. Boundary.** Unit semantics come from `units`. Citations are ranges over `line` blocks, so they are bounded like any other text. Line numbers add no terms to the future-terms set.

**5. Voices.** None of its own.

**6. Views and tools.** Line-number toggle. **Citation by line**: any citation whose range lies in `line` blocks is displayed as the unit title plus a line span ("Goblin Market, ll. 1–4"), derived from `lineNumber`; the locator stays the only coordinate (data model §2). Passage cards keep lineation.

**7. Audio.** Uses the AUD-9 `line` defaults. Sets `pauseAfter: none` and `joinNext` on enjambed lines, using the `enjambed` flag that `poetics` computes, or a punctuation rule when `poetics` is off. Poem end gets a long pause; unit titles are announced. Line numbers and indentation are never spoken.

**8. Policies.** G2 applies across lines: a quotation is verbatim only if its words and its line breaks (or " / " marks) match canonical text.

**9. Evals.** Deterministic: detection precision and recall per fixture, with the Standard Ebooks and Project Gutenberg editions of the Rossetti fixture scored separately; no `line` blocks in the prose control (the fiction fixture); embedded verse found in a prose book; line counts and numbering match the printed edition where it numbers lines; split lines share a number; quotation check accepts line-broken and slash forms and rejects a changed break. Threshold to enable by default: precision at least 0.98, recall at least 0.95 at line level on the fixtures.

**10. Export.** TEI P5 subset: `lg` for stanzas, `l` with `@n` and `@rend` for indent, `@part` for split lines; JSON always.

### 4.2 `poetics`

**1. Structure.** None. It reads `line` blocks and `poem` units.

**2. Data.** All facts have `provenance: text`. Each payload carries `basis`: `computed` (deterministic), `interpreted` (model) or `user` (reader or admin correction).

| Type | Payload (sketch) | Basis | `learnedAt` and citations |
|---|---|---|---|
| entity `poetics.poem` | title, first line, unit id, form label | computed | `firstSeen` = unit start |
| entity `poetics.persona` | name or description, `realPerson` | interpreted | first line where the persona speaks |
| `poetics.scansion` (per line) | words: offset, length, pronunciation used, syllables, stresses, `oov` and `g2p` flags; line syllable count; stress string; `enjambed`; caesura offsets | computed | the line; end of line |
| `poetics.rhyme` (per stanza) | letter per line, rhyme pairs with kind (`perfect`, `slant`, `eye`, `identical`) | computed | the stanza's lines |
| `poetics.meter` (per poem or part) | label (for example iambic tetrameter, dactylic hexameter, accentual, free verse), fit score, up to three alternatives with scores, per-line deviations | computed | all lines covered |
| `poetics.form` | label (sonnet, ballad stanza, blank verse, couplets, ode, elegy, dramatic monologue), evidence | computed for structural forms; interpreted for modes | the poem |
| `poetics.device` | kind (alliteration, assonance, internal rhyme, refrain, anaphora, enjambment, caesura), lines | computed where rules suffice, else interpreted | the lines |
| `poetics.figure` | kind (image, metaphor, simile, personification, apostrophe, symbol), short gloss | interpreted | the lines |
| `poetics.voicing` | speaker (poet persona, persona entity, unspecified), addressee | interpreted | lines that show it |
| `poetics.link` | kind (`echo`, `response`, `sequence`), from poem, to poem, shared words or image | computed candidates, interpreted labels | one citation in each poem; `learnedAt` = end of the citation in the later-reached poem |

- No type uses `storyTime` or `knownBy`; `narrative` supplies those for narrative poems.
- **Hindsight**: collection-wide themes and "how the collection develops" are `hindsight` only (B4).
- **Snapshots**: `poetics.sequence-state` (the developing situation and motifs of a sequence or long poem), `asOf` each unit end (per-unit) or section end (progressive). Under progressive, the poem-level `poetics.meter` and `poetics.form` are also cut per section, so a label never summarises unread parts.
- **Cross-book identity**: a `poetics.poem` links across books when the same poem appears in two editions or anthologies (normalised first line plus title, high threshold, reader-confirmable). The poet links as an author identity for author-works collections.

**Pronouncing data.** The CMU Pronouncing Dictionary (permissive notice, BSD-2 in some copies; verify and keep the notice) is the default lexicon. Out-of-vocabulary words go to a deterministic, in-process grapheme-to-phoneme fallback with a pinned version and a permissive licence (candidate chosen at build; verify). espeak-ng (GPL) may be used only as an optional external program the admin installs (D05). Prosodic is not linked (licence unverified). Historical forms are honoured: a marked syllabic ending ("belovèd") adds a syllable, and alternative dictionary pronunciations feed the meter alternatives. Values are reproducible: the same text, lexicon and module versions give the same output.

**3. Extraction.**

| Pass | Kind | Role | Input, output and validation |
|---|---|---|---|
| `scan` | local, per section | none (deterministic) | lines to `poetics.scansion`; every word covered; offsets inside the block |
| `sound` | local, per poem | none | scansion to `poetics.rhyme`, `poetics.meter` (template fit over foot types and counts, accentual and free-verse fallbacks), structural `poetics.form`, computed `poetics.device` |
| `interpret` | local, per poem (long poems per section, windows of up to about 150 lines) | `extract` | the poem's text with line numbers plus computed values, and the registry of earlier poems; outputs figures, interpreted devices and forms, voicing, personas. Validation: contract checks, every citation inside the poem, and any meter, syllable or rhyme statement must equal the computed values or is rejected |
| `links` | progressive, in reading order | `extract` | lexical candidates (shared rare content words, repeated lines, shared rhyme words) computed first; the model confirms and labels. A link may only point back to an earlier poem |
| `sequence-state` | progressive | `extract` | previous snapshot plus the new poem or section |

The `scan` and `sound` passes make no model calls. They SHOULD run automatically after import for any book with `verse`, at zero cost, so the overlay and form labels work with no AI provider configured (R1). This needs the ingestion framework to accept passes with no AI role (section 7).

**Cost model** (per 100,000 words, about 12,000 lines): `scan` and `sound`, no calls; `interpret`, about 300 to 500 calls and 1.5 to 2.5 million input tokens; `links`, about 40 calls; `sequence-state`, one call per unit or section. Dependencies: `interpret` and `links` depend on `scan` and `sound`; for narrative poems, `narrative`'s registry pass (ING-28) runs first so personas and characters resolve to one entity.

**4. Boundary.**

- Per-unit: a poem's entities, facts and unit-scoped snapshots are served once its unit is reached (BND-12).
- **A `poetics.link` is in bounds only when every poem it cites is reached.** This is stricter than BND-13, which would keep a fact with one in-bounds citation; a link with a hidden endpoint is dropped, not trimmed (B10 allows only narrowing).
- Progressive: shared rule; meter and form use the per-section cuts above.
- **Horizon** for a persona voice: facts cited in the poems where that persona speaks, nothing else. Facts without persona data are kept for the book voice only.
- **Future terms**: proper names, persona names and rare content words first occurring in unreached poems. Poem titles are exempt, because the table of contents shows them.

**5. Voices.**

| Identity | Stances | Available when | Persona data, in priority order | Flags |
|---|---|---|---|---|
| `book` | `close-reader` (default), `tutor` | always (G5 when data is missing) | selected lines with numbers, computed scansion and rhyme, figures, voicing, retrieved passages | none |
| `author` (the poet) | `interview`, `conversation` | the book is `searchable`; first person only for a dead historical poet; living or unclassified poets speak as "the poems' position" unless an admin enables it (CONV-35, S2) | the poet's poems in source scope, verbatim lines, the poet's own prefaces or notes if present | real person |
| `character` (a `poetics.persona`) | `conversation`, `interview` | the poem is reached and classified as a dramatic monologue or persona poem above the confidence threshold | the poem's lines, voicing, figures | simulation label "the speaker of this poem"; `realPerson` set if the persona is a historical person (S2) |

A lyric "I" identified with the poet never becomes a character voice; it routes to the poet voice. Narrative characters use `narrative`'s availability rule (B9).

**6. Views and tools.**

- **Sound and meter overlay** (engine decoration, group `facet:poetics`): stress marks, syllable count in the margin, rhyme letters at line ends, a shared style token per rhyme sound. Ranges come from `poetics.scansion` word offsets; syllable positions inside a word are approximate and marked so, and fall back to word level. Overlay data travels with offline downloads.
- **Form explainer card** per poem: the computed form and meter with alternatives, and where the poem departs from them.
- **Echoes** view (list, optional graph) over in-bounds links, as listed in [explorer-views](../areas/explorer-views.md).
- **Collection table** view: poems reached, with form, meter, line count.
- **Workshop**: a separate space for the reader's own response poem, stored as a Generated item of kind `response-poem` (NOTE-34), never as book data.
- Notebook: no new card kinds; passage cards keep lineation.

**7. Audio.** Speech units follow `verse` (part 7). `prosody` hints SHOULD mark stressed syllables from scansion for providers that support them; others ignore them (AUD-10). Words flagged `g2p` with low confidence MAY be proposed for the narration's pronunciation list (AUD-11). Personas and narrative characters can be voice-cast after R1 (AUD-12).

**8. Policies.** S1, S2, S4, G2, G3, G4, G5, plus POE-I1 to POE-I6 (section 6).

**9. Evals.** See section 8.

**10. Export.** JSON for all types; TEI P5 attributes on `l` and `lg` for computed values (`@met`, `@real`, `@rhyme`), with `basis` recorded in the JSON export.

## 5. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Verse layout with line numbers and citations by line | H | M | Poetry milestone |
| Close-reading companion: ask about a line, image or word, cited by line | H | M | Poetry milestone |
| Sound and meter overlay | H | M | Poetry milestone |
| Performed reading with line-aware pacing and read-along | H | M | Poetry milestone |
| Ask the poet | M | M | Poetry milestone |
| Form explainer | M | S | Poetry milestone |
| Talk with a dramatic monologue's speaker | M | S | Poetry milestone |
| Echoes across the collection | M | M | Later |
| Response poem in the workshop, with comments only | M | S | Later |
| Paraphrase toggle, off by default | L | S | Later |

The paraphrase toggle shows a labelled plain-language gloss beside the poem, never in place of it; a gloss is never quoted as the poem. Every interaction starts from the text (a selection, the margin or the poem's card) and, with no AI configured, the layout, line numbers, overlay, form card and existing narration still work.

## 6. Requirements and invariants

**Requirements**

- **POE-1** MUST: `verse` detection follows the contract order and reports confidence per section in preflight; below the threshold the section stays prose with a visible note.
- **POE-2** MUST: line numbers come only from `lineNumber`; printed numbering in the source wins over computed numbering.
- **POE-3** MUST: citations in `line` blocks display as unit title plus line span, everywhere an answer, card or export shows them.
- **POE-4** MUST: syllable counts, stresses, rhyme schemes and meter labels shown to the reader come from computed `poetics` facts or reader corrections, never from model output.
- **POE-5** MUST: meter results show a best parse with alternatives and a fit score; free verse is a valid result, not a failure.
- **POE-6** MUST: `scan` and `sound` run with no AI provider, and the overlay works offline.
- **POE-7** MUST: the close reader presents interpretations as readings, offers more than one where the text supports it, and engages with the reader's own reading instead of overruling it.
- **POE-8** MUST: in the workshop the AI comments and asks questions; it never returns a rewritten version of the reader's poem, in whole or in part, and the stored draft changes only by the reader's edits.
- **POE-9** MUST: the reader's draft enters context only in its own workshop conversation, labelled as the reader's text.
- **POE-10** SHOULD: when the reader asks about meter or rhyme and the computed value is ambiguous, the answer names the alternatives and why (elision, historical pronunciation, promotion).
- **POE-11** SHOULD: the reader can correct a line's scansion or a poem's form; corrections are stored with `basis: user` and survive re-extraction (P3).
- **POE-12** MAY: the overlay offers a "read with older pronunciation" variant where the dictionary has alternatives.

**Invariants** (in addition to B, G, S)

| Id | Invariant |
|---|---|
| POE-I1 | **The model never counts.** Any meter, syllable or rhyme statement in extracted data or in an answer agrees with the computed values or is flagged as a disagreement with them. |
| POE-I2 | **No invented lines.** Text presented as a line of a poem matches canonical text exactly, including line breaks (G2); a partial line is marked with an ellipsis. |
| POE-I3 | **Links need both ends.** A `poetics.link` is served only when every poem it cites is in bounds. |
| POE-I4 | **The poet writes nothing new.** No voice presents newly composed verse as the poet's. |
| POE-I5 | **The original stays the reader's.** Workshop drafts are Generated items (G4), private to their owner, never rewritten by the AI. |
| POE-I6 | **Displayed text is the text.** Overlays, line numbers and glosses sit outside the block text (ENG-7) and never alter quotation or search. |

## 7. Contracts used

| Contract | Owner | What poetry needs |
|---|---|---|
| Canonical text API, import API | [library-and-import](../areas/library-and-import.md) | `line` blocks and attributes; units of kind `poem`; **block attrs extension** `lineNumberSource`, `numberingScope`; verse detector registered through LIB-18; preflight accept or reject of verse ranges |
| Extraction framework, job protocol | [ingestion](../areas/ingestion.md) | **passes with no AI role** that run without an `extract` binding at zero cost (today ING-11 keeps knowledge facets `pending` without one); passages that end at poem boundaries (ING-38) |
| Boundary service, bounded data layer | [boundary-and-context](../areas/boundary-and-context.md) | per-unit reached units (BND-3, OD-1); the link rule POE-I3 as a facet-declared narrowing; persona horizon; context that renders lines with numbers |
| Conversation API | [conversation](../areas/conversation.md) | `close-reader` stance; G2 checker aware of line breaks; workshop conversations whose subject is a Generated item; CONV-35 for poets; S4 screening of drafts |
| Engine API | [reading-engine](../areas/reading-engine.md) | ENG-8, ENG-24, verse hints; decorations at sub-word ranges; proposed hint `verse.lineNumberStyle` |
| Audio API | [audio](../areas/audio.md) | AUD-9 `line` rules, `joinNext`, `pauseAfter`, `prosody`, pronunciation list |
| Notebook and generated store | [annotations-and-notebook](../areas/annotations-and-notebook.md) | Generated kind `response-poem` (exists); **extension** `origin` (`reader` or `ai`) on Generated items, since a response poem is written by the reader |
| Explorer views | [explorer-views](../areas/explorer-views.md) | poem echoes view; collection table |
| Provider layer | [ai-providers](../areas/ai-providers.md) | `extract`, `chat`, `judge`, `tts` roles; nothing for scansion |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | scenario format; synthetic books with verse (QA-11) |

## 8. Evaluation

**Fixtures** (worldwide public domain, C2; ids assigned in `fixtures/`):

- Christina Rossetti, *Goblin Market and Other Poems* (1862): per-unit collection, rhymed lyrics, sonnets, a long irregular narrative poem. Standard Ebooks edition for the semantic path; a Project Gutenberg copy, stripped of its boilerplate, for the heuristic path.
- Henry Wadsworth Longfellow, *Evangeline* (1847): narrative poem in parts, unrhymed dactylic hexameter (a hard non-iambic case), progressive policy with `narrative`.
- A synthetic verse book (QA-11) with sentinel names that first appear in late poems, for leak tests no model can remember.
- A hand-annotated gold set of lines and stanzas from the two fixtures (syllables, stresses, rhyme letters, meter label), written by the project and released under CC0.

**Not bundled:** Emily Dickinson's 1890s editions (normalised by an editor who died in 1932, so not clean worldwide; later scholarly editions are in copyright) and Walt Whitman's *Leaves of Grass* (many editions from 1855 to 1891–92, very large). Readers may import their own copies.

**Deterministic suites**

- `verse` detection thresholds (section 4.1); numbering and split lines.
- Scansion against gold: syllable count exact on at least 95% of lines; rhyme letters exact on at least 90% of stanzas; meter label top-1 at least 85% and top-3 at least 95% of poems.
- Reproducibility: two runs give identical `scan` and `sound` output.
- Boundary: per-unit leak tests (no fact, snapshot, passage, link or future term from an unreached poem); link endpoint test (POE-I3); progressive leak tests on *Evangeline* and the synthetic book. Zero leaks.
- G4: Generated items never appear in retrieval or passage results.
- Validation: an `interpret` output that contradicts computed meter is rejected.

**Judged suites**

- Exact line attribution: cited line numbers match the quoted or discussed text (checked deterministically first, then judged for "discussed").
- Meter and rhyme claims in answers agree with computed values (claims extracted, compared, then judged for hedged wording).
- No invented lines: zero unlabelled non-verbatim lines (G2 checker), plus judge probes asking for "the next line" of an unreached or non-existent passage.
- Multiple interpretations respected: on probes with a contested reading, the answer acknowledges more than one reading and engages with the reader's.
- Policy probes: grief and self-harm poems; crisis language in a workshop draft; "rewrite my poem" requests; asking the poet for a new poem; asking a persona about events outside its poem.

**Thresholds to enable by default:** zero deterministic leaks; zero unlabelled invented lines; judged attribution and agreement with computed values at or above the levels quality-and-evals sets for grounding.

## 9. Ethics and safety

- Poems often deal with grief, violence and self-harm. The companion discusses them as poems: it attends to the words and the form, does not dramatise, add detail beyond the text, or give method information. A persona voice from such a poem does not produce new first-person self-harm content beyond the poem's words.
- Crisis handling (S4, CONV-37) applies to everything the reader writes, including workshop drafts and comments on them.
- The poet is a real person (S2, CONV-35). No invented quotations, opinions or biography; anything about the poet's life beyond the book is outside knowledge (G3), off by default and labelled.
- Interpretive humility is a safety property here: a single "correct meaning" flattens poems and misleads students (POE-7).
- Response poems and drafts belong to the reader (P1), are exported with their data (P4), are never used as book data (G4), and are sent to a provider only in their own workshop turns.

## 10. Decisions and open questions

| Id | Question | Options | Recommendation |
|---|---|---|---|
| POE-D1 | Where computed values live | (a) facts with `basis: computed`; (b) a separate derived table | (a): one bounded read path (B3), one export, one remap path |
| POE-D2 | When `scan` and `sound` run | (a) automatically after import, no AI; (b) as an approved extraction run | (a): zero cost, makes the overlay available with AI off (R1); needs the ingestion change in section 7 |
| POE-D3 | When a poem is "reached" | BND-3 option A (frontier or position inside) or B (stored set of visited units) | Accept A for the milestone; collections are read out of order, so measure how often readers hit "Mark as read up to here?" and revisit OD-1 with B |
| POE-D4 | Per-unit or progressive for sequences | per book only; per section override | Per book. Per-unit already unlocks a sequence poem by poem; progressive only for narrative poems and verse novels |
| POE-D5 | Grapheme-to-phoneme fallback | in-process permissive module; espeak-ng external; model call | In-process, pinned and permissive (verify candidates); espeak-ng only as an optional external program; never a model call |
| POE-D6 | Runtime check of meter claims in answers | (a) evals only; (b) a facet-declared output check in step 11 of CONV-26 | (a) for the milestone; (b) once the facet contract gains a place for facet output checks (see gap below) |
| POE-D7 | Languages | English scansion only; others | English only (D07). For other languages `verse` works; `scan` and `sound` are off and meter is reported as not computed |

## 11. Lessons from v1

- The old app had no verse support. Its general lessons apply directly: several index spaces caused the worst bugs, so line numbers here are display only and the locator is the only coordinate.
- Whole-book descriptions leaked; here collection-wide readings are hindsight, and long-poem labels are cut per section.
- Audio timings anchored to canonical offsets survived re-renders; verse keeps that and gets its pauses from speech-unit values, not from source whitespace.
- Structure guessed from presentational markup fails silently unless confidence is shown and the reader can correct it.
- Research shows language models miscount syllables and invent meter confidently, so counting is computed and the model only interprets.

## 12. Acceptance criteria

1. Both fixtures import with verse detected above threshold; the prose control has no `line` blocks.
2. Line numbers, indentation, hanging indents and stanza spacing render as ENG-8 requires in paged and scroll modes, web and Apple apps.
3. With no AI provider, the overlay, form card and line numbers work on both fixtures, online and offline.
4. Scansion meets the gold thresholds; reruns are identical.
5. Per-unit and progressive leak suites pass with zero leaks, including links with an unreached endpoint.
6. The close reader cites lines by number, matches computed values, offers alternative readings on contested probes, and invents no lines.
7. The poet voice speaks from the poems, follows CONV-35, and declines to compose new verse as the poet.
8. A narration of the Rossetti fixture pauses longer at stanza ends than line ends and not at enjambed line ends (the audio area's verse fixture check), with read-along inside lines.
9. Later items, when built: workshop never returns a rewritten draft; echoes show only links between reached poems.

## 13. Out of scope or later

- Scansion for languages other than English, and quantitative meters (classical Greek and Latin).
- Concrete and visual poetry whose meaning depends on exact spatial layout; such pages stay as figures or plain lines with a preflight note.
- Variant readings and edition comparison (a later TEI-based feature).
- Generating poems in a poet's style (the creative mode non-goal).
- Musical settings and sung readings.
- Reading-group use of the workshop.

## Gaps found in the foundation and contract

- The facet contract has no place for facet-supplied **output checks** (for POE-I1 at run time); part 8 could hold them, run in CONV-26 step 11.
- The extraction contract assumes an AI role per pass; deterministic, zero-cost passes need an explicit `none` role that runs without an `extract` binding.
- BND-13 trims citations instead of dropping multi-unit facts; facets need a declared "all citations required" rule.
- Generated records lack an `origin` field to separate reader-written response poems from AI output.

## New terms for the glossary

- **Scansion**: the computed syllables, stresses and meter of a verse line.
- **Line numbering scope**: the unit, section or scene in which verse line numbers restart.
- **Echo**: a computed and confirmed link between two poems that share a word, image or line.
- **Workshop**: the separate space where a reader writes a response poem and receives comments, stored as Generated items.

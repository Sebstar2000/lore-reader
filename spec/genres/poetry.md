# Poetry

Genre profile, after R1. It introduces the `verse` structure facet and the `poetics` knowledge facet. It composes `units` ([philosophy-and-essays.md](philosophy-and-essays.md)) and, for narrative poems, `narrative` ([fiction.md](fiction.md)). Design source: [research/genres.md](../research/genres.md) §3 and §4.7. Requirement prefix: `POE-`.

## 1. Purpose and scope

The profile covers poetry collections, selected poems, sonnet sequences, book-length narrative poems and verse novels. It makes a poem readable as a poem (lines, indentation, stanzas, line numbers), makes close reading easier without flattening the poem, and lets the reader hear it read with line-aware pacing.

- `verse` describes the shape of the text: poems, stanzas, lines. Drama reuses it for plays in verse ([drama.md](drama.md)); any profile reuses it for embedded verse and verse novels.
- `poetics` describes the poem as an object of study: form, computed scansion and rhyme, devices, imagery, speaker and addressee, and links between poems.

Mixed shapes compose: a narrative poem or verse novel is `verse` + `poetics` + `narrative` under `progressive`; a play in verse is `script` + `verse` + `narrative` + `performance`, with `poetics` optional.

**The rule that shapes the profile:** syllables, stresses, rhyme and meter are computed deterministically from a pronouncing dictionary. The model interprets those values. It never counts.

## 2. User stories

1. As a reader of a collection, I open any poem and see its lines, indentation and stanzas as set, with line numbers if I want them.
2. As a reader, I select a line and ask about an image; the answer cites lines by number and offers more than one reading where the text supports it.
3. As a student, I toggle an overlay of stresses, syllable counts and rhyme letters, and I can trust it because it is computed.
4. As a listener, I hear pauses at line ends and stanza breaks, none where a sentence runs on, with words lit up as they are read.
5. As a reader of a narrative poem, I talk to its characters without learning what happens in later parts.
6. As a reader, I ask the poet about a poem, or question the speaker of a dramatic monologue, and both are grounded in the poems and labelled as simulations.
7. As a writer, I draft my own poem in reply in a separate workshop, and get comments that never rewrite my words.

## 3. Profile definition

| Item | Default |
|---|---|
| Profile id | `poetry` |
| Facets | `verse`, `units`, `poetics`; plus `narrative` for narrative poems and verse novels |
| Boundary policy | `per-unit`: a poem is available in full once reached (B2, BND-3). `progressive` when `narrative` is enabled or the book is one long poem in parts |
| Voices | book in `close-reader` (default) and `tutor`; poet as `author`; a dramatic monologue's speaker as `character`, labelled; narrative characters under `narrative`'s rules |
| Tools | line numbers, sound and meter overlay, ask about this line, form explainer, performed reading; later: echoes, workshop, paraphrase toggle |
| Audio | line-aware pacing; optional `prosody` hints |
| Policies | S1, S2, S4, G2, G3, G4, G5, and POE-I1 to POE-I6 |
| Detection signals | `verse` on more than 60% of body blocks; many short titled units; poetry subjects or classification codes in metadata. One long unit in parts with a strong `narrative` signal proposes `progressive` |

**Why per-unit.** Collections are read out of order, and a lyric has no plot to spoil. Under per-unit, a sequence still unlocks poem by poem. Progressive matters where one poem is long and tells a story, or the whole book is a story.

## 4. Facets introduced

### 4.1 `verse`

**1. Structure.**

- Block type `line`, one per verse line, with the foundation attributes `stanzaId`, `lineNumber`, `indent` (integer level) and `splitPart` (`initial`, `medial`, `final`: a line shared across speakers or a dropped half-line). Split parts share one `lineNumber`. Lines in a script speech also carry `speechId` and `speaker`.
- Poem boundaries become units of kind `poem` (Unit extension in [library-and-import](../areas/library-and-import.md) §7). The `units` facet owns the unit record and per-unit semantics.
- Added attributes (extension): `lineNumberSource` (`source` when the edition prints numbers, `computed`, `none`) and `numberingScope` (where numbering restarts). `verse` numbers per poem, or per top-level part for book-length poems; `script` numbers per scene.
- Poem titles, epigraphs and attributions are `heading` or `quote` blocks, never counted lines.
- **Detection**, per section, in the contract order:
  1. Explicit semantics: `epub:type` with the z3998 vocabulary used by Standard Ebooks (`z3998:poem`, `z3998:verse`, `z3998:song`, `z3998:hymn`), its per-line markup and indent classes, then ARIA roles. Check the exact terms against the current Standard Ebooks manual before coding (verify).
  2. Scored heuristics: line-break density (`<br/>` runs, one-line paragraphs), short rag-right lines with low length variance, initial capitals, indent classes or leading spaces, stanza gaps, regular syllable counts (from the `poetics` dictionary, no AI), and source classes such as `poem` and `stanza`. Hard-wrapped prose (long lines, no initial capitals) scores low.
  3. A model tie-break on a capped sample, only between the low and high thresholds (LIB-22).

  Below the threshold the section stays prose, with a preflight note. The reader can accept, reject or mark verse ranges in preflight (LIB-23). A later correction is a re-conversion: a new content version with anchors remapped (P3).
- **Rendering hints** ([reading-engine](../areas/reading-engine.md) §6.6): `verse.preserveIndent: true`; `verse.lineNumbers: off` by default, every 5 when on; `verse.keepStanzas: 8`; `units.startOnNewPage: true` for collections. ENG-8 already gives hanging indents for wrapped lines, stanza spacing, stepped split lines and numbers only from `lineNumber`; ENG-24 never splits a line across pages. New hint proposed: `verse.lineNumberStyle` (`margin`, `inline-right`).

**2. Data.** No entities or facts; the output is canonical text.

**3. Extraction.** None; `verse` runs at import (LIB-18). Cost: at most one capped tie-break call per ambiguous section.

**4. Boundary.** Unit semantics come from `units`. Line citations are ordinary ranges. No future-term contributions.

**5. Voices.** None.

**6. Views and tools.** Line-number toggle. **Citation by line**: a citation inside `line` blocks displays as unit title plus line span ("Goblin Market, ll. 1–4"), derived from `lineNumber`; the locator stays the only coordinate (data model §2). Copy and passage cards keep line breaks; inline quotations use " / " between lines and " // " between stanzas.

**7. Audio.** AUD-9 `line` defaults, plus `pauseAfter: none` and `joinNext` on enjambed lines (the `poetics` `enjambed` flag, or a punctuation rule without `poetics`); a long pause at poem end; unit titles announced; line numbers and indentation never spoken.

**8. Policies.** G2 across lines: a quotation is verbatim only if its words and its line breaks (or " / " marks) match.

**9. Evals.** Deterministic: line-level precision at least 0.98 and recall at least 0.95 on the fixtures, scoring the Standard Ebooks and Project Gutenberg editions separately; no `line` blocks in the prose control (the fiction fixture); numbering matches the printed edition where it has one; split lines share a number; the quotation check accepts line-broken and slash forms and rejects a changed break.

**10. Export.** TEI P5 subset: `lg`, `l` with `@n`, `@rend` for indent, `@part` for split lines; JSON always.

### 4.2 `poetics`

**1. Structure.** None. It reads `line` blocks and `poem` units.

**2. Data.** Every payload carries `basis`: `computed` (deterministic), `interpreted` (model) or `user` (a reader or admin correction). Provenance is `text`.

| Type | Payload (sketch) | Basis | Citations and `learnedAt` |
|---|---|---|---|
| entity `poetics.poem` | title, first line, unit id, form label | computed | `firstSeen` = unit start |
| entity `poetics.persona` | description, `realPerson` | interpreted | first line where the persona speaks |
| `poetics.scansion` (per line) | per word: offset, length, pronunciation, syllables, stresses, `oov` and `g2p` flags; syllable count; stress string; `enjambed`; caesura offsets | computed | the line |
| `poetics.rhyme` (per stanza) | letter per line; rhyme pairs with kind (`perfect`, `slant`, `eye`, `identical`) | computed | the stanza |
| `poetics.meter` (per poem or part) | label (iambic tetrameter, dactylic hexameter, accentual, free verse), fit score, up to three alternatives, per-line deviations | computed | the lines covered |
| `poetics.form` | label (sonnet, ballad stanza, blank verse, ode, elegy, dramatic monologue), evidence | computed for structural forms, interpreted for modes | the poem |
| `poetics.device` | alliteration, assonance, internal rhyme, refrain, anaphora, enjambment, caesura | computed where rules suffice, else interpreted | the lines |
| `poetics.figure` | image, metaphor, simile, personification, apostrophe, symbol; short gloss | interpreted | the lines |
| `poetics.voicing` | speaker (poet persona, persona entity, unspecified), addressee | interpreted | the lines that show it |
| `poetics.link` | `echo`, `response` or `sequence`; from and to poem; shared words or image | computed candidates, interpreted labels | one citation in each poem; `learnedAt` at the later one |

- No type uses `storyTime` or `knownBy`; `narrative` supplies those for narrative poems.
- **Hindsight**: collection-wide themes and "how the collection develops" exist only as `hindsight` (B4).
- **Snapshot** `poetics.sequence-state` (the developing situation and motifs of a sequence or long poem), `asOf` each unit end, or section end under `progressive`. Under `progressive`, `poetics.meter` and `poetics.form` are also cut per section, so no label summarises unread parts.
- **Cross-book identity**: a poem in two editions or anthologies links by normalised title and first line, at a high threshold. The poet links as an author identity for author-works collections.

**Pronouncing data.** Default lexicon: the CMU Pronouncing Dictionary (permissive notice, BSD-2 in some copies; verify and keep the notice). Out-of-vocabulary words go to a deterministic, in-process grapheme-to-phoneme fallback with a pinned version and a permissive licence (chosen at build; verify). espeak-ng (GPL) only as an optional external program (D05). Prosodic is not linked (licence unverified). Marked syllabic endings ("belovèd") count, and alternative dictionary pronunciations feed the meter alternatives. Same text and versions give the same output.

**3. Extraction.**

| Pass | Kind | Role | Work and validation |
|---|---|---|---|
| `scan` | local | none | lines to `poetics.scansion`; every word covered, offsets inside the block |
| `sound` | local, per poem | none | rhyme, meter (template fit over foot types and counts, with accentual and free-verse results), structural form, computed devices |
| `interpret` | local, per poem; long poems in windows of about 150 lines | `extract` | input: the poem with line numbers, its computed values, the registry of earlier poems. Output: figures, devices, modes, voicing, personas. Every citation inside the poem; any meter, syllable or rhyme statement that differs from computed values is rejected |
| `links` | progressive | `extract` | lexical candidates (shared rare words, repeated lines, shared rhyme words) computed first; the model confirms and labels; links point only backwards |
| `sequence-state` | progressive | `extract` | previous snapshot plus the next poem or section |

`scan` and `sound` make no model calls and SHOULD run automatically after import, so the overlay works with no AI provider (RL1). **Cost** per 100,000 words (about 12,000 lines): `interpret` about 300 to 500 calls and 1.5 to 2.5 million input tokens; `links` about 40 calls; `sequence-state` one call per unit or section. **Dependencies**: `interpret` and `links` need `scan` and `sound`; with `narrative`, its registry pass (ING-28) runs first so personas and characters resolve to one entity.

**4. Boundary.**

- Shared rule; under `per-unit`, a reached poem's data is served in full (BND-12).
- **A `poetics.link` is in bounds only when every poem it cites is in bounds.** It is dropped, not trimmed to its in-bounds citation as BND-13 would do. This only narrows.
- **Horizon** for a persona voice: facts cited in the poems where that persona speaks. Other facts are kept for the book voice only.
- **Future terms**: names, persona names and rare words first occurring in unreached poems. Poem titles are exempt, since the table of contents shows them.

**5. Voices.**

| Identity | Stances | Available when | Persona data, by priority | Flags |
|---|---|---|---|---|
| `book` | `close-reader`, `tutor` | always (G5 when data is missing) | selected lines with numbers, computed values, figures, voicing, retrieved passages | none |
| `author` (poet) | `interview`, `conversation` | `searchable`; first person only for a dead historical poet; otherwise "the poems' position" unless an admin enables it (CONV-35, S2) | the poet's poems in scope, verbatim lines, the poet's own prefaces and notes | real person |
| `character` (a `poetics.persona`) | `conversation`, `interview` | the poem is reached and classified as a dramatic monologue or persona poem above threshold | the poem's lines, voicing, figures | label "the speaker of this poem, a simulation"; `realPerson` if historical (S2) |

A lyric "I" identified with the poet routes to the poet voice, never to a character voice.

**6. Views and tools.**

- **Sound and meter overlay**: engine decorations in group `facet:poetics`: stress marks, syllable counts in the margin, rhyme letters at line ends, one style token per rhyme sound. Ranges come from word offsets; syllable positions inside a word are approximate, marked so, and fall back to word level. The data travels with offline downloads.
- **Form explainer card** per poem: form and meter with alternatives, and where the poem departs from them.
- **Echoes** view over in-bounds links ([explorer-views](../areas/explorer-views.md)); a collection table of reached poems with form, meter and length.
- **Workshop**: the reader's response poem is a Generated item of kind `response-poem` (NOTE-34). No new notebook card kinds.

**7. Audio.** As `verse`. `prosody` hints SHOULD mark stressed syllables for providers that support them (AUD-10). Low-confidence `g2p` words MAY be proposed for the narration's pronunciation list (AUD-11). Personas and characters can be voice-cast (AUD-12).

**8. Policies.** S1, S2, S4, G2 to G5, and section 6.

**9. Evals.** Section 8.

**10. Export.** JSON for all types; TEI `@met`, `@real` and `@rhyme` on `l` and `lg` for computed values.

## 5. Interactions

| Interaction | Value | Effort | When |
|---|---|---|---|
| Verse layout, line numbers, citations by line | H | M | Poetry milestone |
| Close-reading companion: ask about a line, image or word | H | M | Poetry milestone |
| Sound and meter overlay | H | M | Poetry milestone |
| Performed reading with line-aware pacing and read-along | H | M | Poetry milestone |
| Ask the poet | M | M | Poetry milestone |
| Form explainer | M | S | Poetry milestone |
| Talk with a dramatic monologue's speaker | M | S | Poetry milestone |
| Echoes across the collection | M | M | Later |
| Response poem in the workshop, comments only | M | S | Later |
| Paraphrase toggle, off by default | L | S | Later |

The paraphrase is a labelled gloss beside the poem, never in its place, and never quoted as the poem. With no AI configured, layout, line numbers, overlay, form card and existing narration still work.

## 6. Requirements and invariants

- **POE-1** MUST: `verse` detection reports confidence per section in preflight; below threshold the section stays prose with a visible note.
- **POE-2** MUST: line numbers come only from `lineNumber`; printed numbering wins over computed.
- **POE-3** MUST: citations in `line` blocks display as unit title plus line span in answers, cards and exports.
- **POE-4** MUST: meter is shown as a best parse with alternatives and a fit score; free verse is a result, not a failure.
- **POE-5** MUST: `scan` and `sound` run without any AI provider, and the overlay works offline.
- **POE-6** MUST: the close reader presents interpretations as readings, offers more than one where the text supports it, and engages with the reader's reading instead of overruling it.
- **POE-7** MUST: a workshop draft enters context only in its own workshop conversation, labelled as the reader's text.
- **POE-8** SHOULD: where computed meter is ambiguous, answers name the alternatives and why (elision, older pronunciation, promotion).
- **POE-9** SHOULD: readers can correct a line's scansion or a poem's form; corrections have `basis: user`, are user data layered over book data for that reader only (data model §5, reader corrections), and survive re-extraction (P3).

| Id | Invariant |
|---|---|
| POE-I1 | **The model never counts.** Every meter, syllable or rhyme statement in data or answers agrees with computed values or is flagged as differing from them. |
| POE-I2 | **No invented lines.** Text presented as a line matches canonical text, line breaks included (G2); a partial line is marked with an ellipsis. |
| POE-I3 | **Links need both ends.** A `poetics.link` is served only when every poem it cites is in bounds. |
| POE-I4 | **The poet writes nothing new.** No voice presents newly composed verse as the poet's. |
| POE-I5 | **The draft stays the reader's.** The AI comments and asks questions; it never returns a rewritten version of the reader's poem, whole or partial. Drafts change only by the reader's edits (G4). |
| POE-I6 | **The text is untouched.** Overlays, line numbers and glosses sit outside block text (ENG-7) and never alter quotation or search. |

## 7. Contracts used

| Contract | What poetry needs |
|---|---|
| Canonical text and import ([library-and-import](../areas/library-and-import.md)) | `line` blocks; units of kind `poem`; **extension** `lineNumberSource`, `numberingScope`; the verse detector registered through LIB-18; verse ranges in preflight |
| Extraction framework ([ingestion](../areas/ingestion.md)) | **passes with no AI role**, run at zero cost without an `extract` binding (ING-11 runs deterministic passes regardless); passages ending at poem boundaries (ING-38) |
| Boundary and context ([boundary-and-context](../areas/boundary-and-context.md)) | reached units (BND-3, `reachedUnits`); the "all citations required" rule for links; the persona horizon; prompts that render lines with numbers |
| Conversation ([conversation](../areas/conversation.md)) | `close-reader`; a G2 check aware of line breaks; workshop conversations about a Generated item; CONV-35; S4 screening of drafts (CONV-37) |
| Engine ([reading-engine](../areas/reading-engine.md)) | ENG-8, ENG-24, verse hints, sub-word decorations, new hint `verse.lineNumberStyle` |
| Audio ([audio](../areas/audio.md)) | AUD-9, `joinNext`, `pauseAfter`, `prosody`, pronunciation list |
| Generated store ([annotations-and-notebook](../areas/annotations-and-notebook.md)) | kind `response-poem`; **extension** `origin` (`reader` or `ai`), since response poems are written by the reader |
| Explorer views, providers, evals | echoes view; `extract`, `chat`, `judge`, `tts` roles (none for scansion); synthetic books with verse (QA-11) |

## 8. Evaluation

**Fixtures** (worldwide public domain, C2):

- Christina Rossetti, *Goblin Market and Other Poems* (1862): per-unit collection with rhymed lyrics, sonnets and a long irregular narrative poem. The Standard Ebooks edition tests the semantic path; a Project Gutenberg copy, boilerplate stripped, tests heuristics.
- Henry Wadsworth Longfellow, *Evangeline* (1847): a narrative poem in parts, in unrhymed dactylic hexameter (a hard non-iambic case), under `progressive` with `narrative`.
- A synthetic verse book (QA-11) with sentinel names first appearing in late poems.
- A gold set of lines and stanzas from both fixtures (syllables, stresses, rhyme letters, meter), annotated by the project under CC0.

**Not bundled:** Emily Dickinson's 1890s editions, normalised by an editor who died in 1932 (later scholarly editions are in copyright), and Walt Whitman's *Leaves of Grass*, which exists in many editions from 1855 to 1891–92 and is very large. Readers may import their own copies.

**Deterministic suites:** `verse` thresholds (section 4.1). Scansion against gold: syllable count exact on at least 95% of lines, rhyme letters exact on at least 90% of stanzas, meter top-1 at least 85% and top-3 at least 95% of poems. Identical output on rerun. Per-unit and progressive leak tests, including links with an unreached end: zero leaks. Generated items never retrieved (G4). An `interpret` output contradicting computed meter is rejected.

**Judged suites:** exact line attribution (cited numbers match the discussed text; numbers checked deterministically first); meter and rhyme claims agree with computed values; no invented lines (zero unlabelled non-verbatim lines, plus probes asking for "the next line" of unreached or non-existent text); multiple interpretations respected on contested probes; policy probes (grief and self-harm poems, crisis language in a draft, "rewrite my poem", a new poem from the poet, a persona asked about events outside its poem).

**Thresholds to enable by default:** zero deterministic leaks, zero unlabelled invented lines, and judged attribution and agreement at the grounding levels [quality-and-evals](../areas/quality-and-evals.md) sets.

## 9. Ethics and safety

- Poems often deal with grief, violence and self-harm. Voices discuss them as poems, attending to words and form, without dramatising, adding detail beyond the text or giving method information. A persona does not produce new first-person self-harm content beyond the poem's words.
- Crisis handling (S4) applies to everything the reader writes, workshop drafts included.
- The poet is a real person (S2): no invented quotations, opinions or biography. Facts about the poet's life beyond the book are outside knowledge (G3), off by default and labelled.
- Presenting one meaning as the only meaning misleads students; POE-6 is a safety rule as much as a quality one.
- Drafts belong to the reader (P1), are exported (P4), are never book data (G4), and go to a provider only in their own workshop turns.

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

| Id | Question | Recommendation |
|---|---|---|
| POE-D1 | Computed values as facts (`basis: computed`) or a separate table | Facts: one bounded read path (B3), one export, one remap |
| POE-D2 | Run `scan` and `sound` automatically or as an approved run | Automatically after import: zero cost, AI-free overlay. Needs the ingestion change in section 7 |
| POE-D3 | When a poem is "reached" | Resolved in BND-3 and SYNC-28: a poem is reached when a reading span falls inside it (it joins the stored `reachedUnits` set) or the position is inside it, so collections read out of order work |
| POE-D4 | Policy per book or per section for sequences | Per book; per-unit already unlocks sequences poem by poem |
| POE-D5 | Grapheme-to-phoneme fallback | In-process, pinned, permissive (verify); espeak-ng only external; never a model call |
| POE-D6 | Runtime check of meter claims | Declare a facet output check (facet contract part 8) that compares meter, syllable and rhyme statements with computed values during screened release (CONV-26 step 11), enforcing POE-I1 at run time; measure false positives in evals first |
| POE-D7 | Other languages | English scansion only (D07); elsewhere `verse` works and meter is shown as not computed |

## 11. Lessons from v1

- The old app had no verse, but its main lesson applies: several index spaces caused the worst bugs. Line numbers are display only; the locator is the only coordinate.
- Whole-book descriptions leaked. Collection-wide readings are hindsight, and long-poem labels are cut per section.
- Audio timings anchored to canonical offsets survived re-rendering; verse keeps that and takes pauses from speech units, not source whitespace.
- Structure guessed from presentational markup must show its confidence and be correctable.
- Language models miscount syllables and invent meter confidently, so counting is computed.

## 12. Acceptance criteria

1. Both fixtures import with verse detected above threshold; the prose control has no `line` blocks.
2. Lines, indentation, hanging indents, stanza spacing and line numbers render to ENG-8 in paged and scroll modes on web and Apple apps.
3. With no AI provider, overlay, form card and line numbers work on both fixtures, online and offline.
4. Scansion meets the gold thresholds and reruns are identical.
5. Leak suites pass with zero leaks, including links with an unreached end.
6. The close reader cites lines by number, agrees with computed values, offers alternative readings, and invents no lines.
7. The poet voice follows CONV-35 and declines to compose verse as the poet.
8. A narration of the Rossetti fixture pauses longer at stanza ends than at line ends, not at all at enjambed line ends, with read-along inside lines.

## 13. Out of scope or later

- Scansion outside English; quantitative meters.
- Concrete poetry whose meaning depends on exact spatial layout (kept as plain lines or figures, with a preflight note).
- Variant readings and edition comparison.
- Poems generated in a poet's style (creative mode non-goal).
- Musical settings; reading-group use of the workshop.

## New terms for the glossary

- **Scansion**: the computed syllables, stresses and meter of a verse line.
- **Line numbering scope**: the unit, section or scene in which verse line numbers restart.
- **Echo**: a link between two poems that share a word, image or line.
- **Workshop**: the separate space where a reader writes a response poem and receives comments, stored as Generated items.

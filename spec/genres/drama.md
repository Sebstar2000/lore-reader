# Drama and plays

Genre profile `drama`. Milestone: after R1. Introduces the `script` and `performance` facets and composes `narrative` ([fiction.md](fiction.md)) and, for verse plays, `verse` ([poetry.md](poetry.md)). Design source: [../research/genres.md](../research/genres.md) §3 and §4.8. The facet contract is in [README.md](README.md).

## 1. Purpose and scope

The profile covers printed plays: comedies, tragedies, history plays, verse and prose drama, one-act plays, and books that collect several plays. A play is read as a script: speeches with speaker labels, stage directions, acts and scenes, and a cast list. Readers want three things a novel reader does not: to see the script laid out properly, to know who is on stage and who heard what, and to rehearse or hear the play performed.

Mixed shapes it composes with:

| Shape | Facets | Policy |
|---|---|---|
| Prose play | `script`, `narrative`, `performance` | progressive |
| Verse play | `script`, `verse`, `narrative`, `performance` (`poetics` optional) | progressive |
| Book of several plays | the above plus `units` (one unit per play) | progressive |
| Philosophical dialogue | `script` only (structure, no staging), with the philosophy profile's facets | open |
| Novel with a play inside it | `prose`, `narrative`, `script` on the sections where it is detected | progressive |

`script` is usable without `performance`: other profiles may take only the layout.

## 2. User stories

1. As a reader, I see speaker names, stage directions and verse lines laid out as a script, and a cast list of who has appeared so far.
2. As a reader, I talk with a character as of my position, and the character does not know what another character said in an aside.
3. As a reader, I ask who is on stage now and who heard a particular line.
4. As an actor or student, I pick my role, hide my lines and rehearse a scene while Lore reads the other parts aloud and gives me my cues.
5. As a listener, I hear a full-cast reading with a voice per character and follow the words in read-along.
6. As a reader or teacher, I ask the book, acting as director, how a scene might be staged, with the answer labelled as interpretation.
7. As an admin, I import a Standard Ebooks play and a presentational EPUB of the same play and get the same structure, or a clear note where detection fell short.

## 3. Profile definition

| Setting | Value |
|---|---|
| Facets | `script`, `narrative`, `performance`; `verse` when verse speeches are detected; `units` for multi-play books |
| Boundary policy | `progressive` (B2), also for multi-play books. `per-unit` is offered only as an explicit reader choice, because a whole play unlocked on arrival spoils its ending |
| Default voices | character (conversation stance) with the aside horizon; book (director, conversation, close-reader stances). No narrator identity: stage directions are not a narrator |
| Ensembles | rehearsal (reader plus scene partners); roundtable of characters as in fiction |
| Default tools | script layout; cast list as of position; who's on stage; ask about this passage; recap per scene |
| Audio | full-cast narration: voice per speaker, stage directions narrated or silent, speaker names not announced by default |
| Policies | S1, S2 (history plays portray real people), G2, G3, G4; profile rules in section 6 |
| Detection signals | `z3998:drama` and `z3998:persona` semantics; a dramatis personae section; script structure confidence from `script`; subjects such as "Drama", "Plays", "Comedies", "Tragedies"; LCC class PR/PS with drama subdivisions |

## 4. Facets introduced

### 4.1 `script` (structure facet)

**1. Structure.** Expressed only through foundation block types, attributes and units ([data model §2](../foundation/data-model.md)):

| Element | Canonical form |
|---|---|
| Act, scene, prologue, epilogue, induction | Sections (`body`); act may be a `part` section when scenes are sections. The `heading` block carries `division` (`act`, `scene`, `prologue`, `epilogue`, `induction`, `other`) and `divisionNumber` |
| Speech | A run of blocks sharing `speechId`: one `speaker` block, then `paragraph` (prose) or `line` (verse) blocks, with any `stage` blocks inside it |
| Speaker label | `speaker` block; attrs `speaker` (the speaker key, a normalised label such as `lady-bracknell`) and the label as printed in `text` |
| Stage direction | `stage` block. Outside a speech: no `speechId`. Inside a speech (mid-speech): carries the speech's `speechId`. Attr `stageKind`: `entrance`, `exit`, `setting`, `delivery` (aside, to someone), `business`, `sound`, `mixed` |
| Inline direction | `stage` mark over part of a line or paragraph, for "(To Gwendolen.)" inside a sentence. **Extension**: a new mark in the foundation mark list |
| Split verse line | Each part is a `line` block with `splitPart` (`initial`, `medial`, `final`, as TEI `@part` I/M/F) and **extension** attr `splitLineId` linking the parts. The parts count as one line for numbering |
| Cast list | A `front` section (apparatus, B6) whose blocks carry **extension** attrs `castEntry` (the speaker key it maps to, if matched) and `castGroup` for grouped entries |
| Play in a multi-play book | A unit (`units` facet) |

Speaker keys are structural strings, not entity ids, so canonical text never depends on extraction. `performance` maps keys to entities.

**Detection**, in contract order, per section, each with a confidence:

1. **Explicit semantics.** Standard Ebooks drama markup: `z3998:drama` on the body, plays laid out as tables with one row per speech, `z3998:persona` on speaker cells, `z3998:stage-direction`, `z3998:verse` for verse speeches, scene and dramatis personae semantics. Split lines and entrances follow the Standard Ebooks drama guide. (Exact term list: verify against the current Standard Ebooks manual before coding.) Then other `epub:type` and ARIA roles.
2. **Heuristics.** A speaker lexicon built from the cast list ("Dramatis Personae", "The Persons of the Play", "Characters") and from recurring labels: short (under 30 characters), uppercase, small caps or bold, ending in a period or colon, either at the start of a paragraph ("JACK. How are you?") or on its own line. A label is accepted only if it recurs at least three times or matches a cast entry. Stage directions: italic, bracketed or parenthesised runs, or lines beginning Enter, Re-enter, Exit, Exeunt, Manet, Aside, Flourish. Act and scene headings: `ACT`/`SCENE` with Roman or Arabic numerals, ordinal forms ("First Act"), and the Latin `Actus`/`Scena`.
3. **Model tie-break** on a sample, only in the ambiguous confidence band (for example, is "FLOURISH." a speaker or a direction), through the provider layer with samples only (LIB-22).

Below the threshold a section stays prose with a visible note. Precision beats recall: wrongly turning prose into a script is worse than missing a script. The preflight report shows the speaker lexicon so the reader can merge variant labels ("LADY B." into `lady-bracknell`), reject a false label, or reject the structure.

**Rendering hints** for the [engine](../areas/reading-engine.md):

- Speaker label layouts: above the speech, inline before it, or in a left column (reader preference). Labels in small caps by default.
- Stage directions in italics, indented; brackets optional; mid-speech directions inline. "Show stage directions" toggle.
- Split lines staggered: each later part starts where the previous part ended.
- Keep a speaker label with the first line of its speech across page breaks.
- Verse line numbers per scene, every 5 or 10 lines, off by default.
- Decorations for "my role" (tint one speaker's speeches) and "hide my lines" (blank them, reveal on tap), used by rehearsal.
- Accessibility: assistive technology hears the speaker before the speech ("Jack:").

**2. Data.** No entities or facts; structure is canonical text. It provides a **speech index** (speech id, speaker key, range, scene) derived from blocks. Cross-book identity: none.

**3. Extraction.** None. Detection runs at import. Cost: at most one tie-break call per book (about 4,000 tokens).

**4. Boundary.** Shared rule. **Unit semantics**: a play in a multi-play book is a unit. Future-terms contribution: none (names come from `narrative`).

**5. Voices.** None.

**6. Views and tools.** Script layout; "jump to act/scene" in the table of contents; speech-level selection ("select this speech").

**7. Audio.** Each speech becomes speech units in its speaker's voice; the speaker label is not spoken unless the reader turns on name announcement (off, first speech of a scene, always). Stage blocks and marks become narrator units or are skipped (reader choice: all, entrances and exits only, none). Each part of a split line is spoken by its own speaker. Voice-cast hint: one slot per speaker key, so full-cast audio needs only `script` and a TTS provider, not extraction.

**8. Policies.** Attribution is structural: a line's speaker is the speaker key of its speech (DRA-I2).

**9. Evals.** Deterministic structure detection over fixtures, scored against Standard Ebooks gold and against **stripped twins** (the same Standard Ebooks play with semantics removed and presentational markup substituted, plus a Project Gutenberg edition):

| Measure | Threshold to enable by default |
|---|---|
| Speaker label precision / recall | ≥ 0.99 / ≥ 0.95 |
| Speech attribution precision (speech has the right speaker key) | ≥ 0.99 |
| Stage direction precision / recall (including mid-speech) | ≥ 0.95 / ≥ 0.90 |
| Act and scene heading precision / recall | ≥ 0.98 / ≥ 0.98 |
| Split-line grouping precision (Standard Ebooks input) | ≥ 0.95 |
| False script on prose fixtures (fiction, essays) | 0 sections |

**10. Export.** TEI P5 subset: `castList`/`castItem`/`role`, `div type="act|scene"`, `sp who="#key"`, `speaker`, `p`, `l` with `@part`, `stage` with `@type`. Plus JSON of the speech index. This is text export of the reader's own book; knowledge in it follows section 4.2.

### 4.2 `performance` (knowledge facet)

**1. Structure.** None; depends on `script`.

**2. Data.**

| Kind | Payload | `learnedAt` and citation | `knownBy` |
|---|---|---|---|
| Entity `performance.group` | non-voice groups ("Attendants", "All", "Both") with member entities if known | first speech or entrance | — |
| Fact `performance.role-link` | speaker key → `narrative.character` entity, cast entry, confidence | first speech under that key | — |
| Fact `performance.entrance` | entity, scene, `explicit` or `inferred`, manner text | the stage direction; for an inferred entrance, the first speech | — |
| Fact `performance.exit` | entity, `explicit` or `inferred` | the stage direction, or the later text that shows the exit (never earlier) | — |
| Fact `performance.aside` | speaker, range, kind (`aside`, `aside-to`, `soliloquy`, `within`), addressees, hearers, basis (`explicit`, `inferred`), confidence | end of the aside's range | hearers |
| Fact `performance.concealment` | entity, from and to points, hidden from (entities) | the direction or line that establishes it | the concealed entity |

**Presence** (who is on stage at a point) is computed, not stored: fold entrances and exits with `learnedAt` at or before the point, within the current scene, starting empty at each scene. A character who has stopped speaking and whose exit is not yet established is shown as "not seen to leave" rather than guessed (DRA-I4).

**Cue index**: for every speech, its cue is the last words (default up to eight, or the final verse line part) of the preceding speech by another speaker, or the preceding stage direction when the speech answers an action. A split-line part's cue is the preceding part. Derived deterministically from canonical text by the `performance.cues` pass, with no model.

No `hindsight` variants. Snapshots: none of its own; it sets the `narrative` dossier and recap granularity for plays to **scene end**. Cross-book identity: through `narrative` (a character across several plays).

**3. Extraction.** Passes, run by [ingestion](../areas/ingestion.md):

| Pass | Kind | Role | Inputs → outputs | Validation |
|---|---|---|---|---|
| `performance.cues` | local, no model | none | speech index → cue index | every cue resolves to canonical text |
| `performance.roles` | local, per section with earlier registries | `extract` | speaker lexicon, cast list, scene text → role links, groups; seeds `narrative` character registry | every speaker key linked or marked group; label-to-cast matches ("Jack" to "John Worthing") need text support |
| `performance.stage` | progressive, per scene in order | `extract` (explicit directions parsed without a model) | stage blocks, speeches, earlier presence → entrances, exits, concealments | `learnedAt` at or after citation; nobody speaks while recorded offstage; "Exeunt" clears the stage |
| `performance.asides` | local, after `stage` for the scene | `extract` (explicit "Aside", "Aside to", "(To X.)" parsed without a model) | stage state, speeches → asides with hearers | soliloquy only if the speaker is alone or the text says so; hearers on stage at the time |

Cost model, per 100,000 words of drama: about 60 to 100 calls, about 300,000 input and 30,000 output tokens on top of `narrative` (calibrate at build). Dependencies: `script`; `narrative` characters consume role links.

**4. Boundary.** Shared rule for all facts. Horizon rules (B10, only narrowing):

- **Aside horizon** (always on): a character's context excludes the blocks of any aside or soliloquy they are not a hearer of, and facts whose only citations lie in such text. A fact the character learns later another way (a `narrative` `knownBy` entry citing that later moment) is included from that point.
- **Presence horizon** (on by default, see DRA-OD2): a character's context excludes speeches made while they were off stage or hidden from, unless `narrative` records them learning the content.
- Future terms: none beyond `narrative`'s; see DRA-OD1 for names printed in the cast list.

**5. Voices.** It adds no identity; it supplies the horizons above to `narrative` character voices, and presence and cues to the rehearsal ensemble. Persona data it adds: the character's own speeches as voice samples (exact, since attribution is structural), and who was on stage for each in-bounds speech.

**6. Views and tools.** "Who's on stage" view ([explorer views](../areas/explorer-views.md), presentation `stage`, alternative `list`): characters on stage at the position, entrances and exits in the scene so far, asides and their hearers. Selection tool "who heard this?". Cast list as of position (a people-index view filtered to characters present within the boundary).

**7. Audio.** Presence lets voice casting double parts safely: two characters may share a voice only if they are never on stage together. Asides MAY get a delivery hint (closer, quieter) that unsupported providers ignore.

**8. Policies.** DRA-I3 and DRA-I4 in section 6.

**9. Evals.** Presence precision and recall at speech granularity against hand-checked gold for fixture scenes (≥ 0.95 each); aside hearer accuracy (≥ 0.90); deterministic aside-horizon leak tests (100%); cue accuracy (100%, section 8).

**10. Export.** JSON (presence intervals, asides with hearers, concealments, cue index, with citations), bounded by the export's boundary mode like any reader-facing read (B3). TEI export adds `sp/@who` ids and `particDesc/listPerson`, following DraCor conventions.

## 5. Interactions

| Interaction | Value | Effort | When | Notes |
|---|---|---|---|---|
| Script layout with cast list as of position | H | M | drama milestone | works with no AI (R1 invariant) |
| Talk with a character, with aside horizon | H | S | drama milestone | fiction's character voice plus horizons |
| Who is on stage now; who heard this | M | S | drama milestone | needs `performance` |
| Rehearsal mode | H | L | drama milestone | text and TTS; no chat model needed |
| Full-cast audio reading | H | M | drama milestone | needs only `script` and TTS |
| Director's notes (book in director stance) | M | M | later | labelled interpretation; saved as `staging-note` |
| Hot seat with a character | M | S | later | interview stance; with reading-group mode |
| Compare productions or readings | L | M | later | outside knowledge, labelled (G3) |
| Speech input in rehearsal | M | L | later | on-device by default |

**Rehearsal.** The reader picks a scene and a role. Lore plays the other parts as **text read aloud verbatim** (DRA-I1), never generated lines. Before each of the reader's speeches it shows (and optionally speaks) the cue, then waits: the reader's turn ends when they tap "done" (speech-end detection comes with speech input). Options: hide my lines (reveal word by word or on tap), stage directions read or silent, speed. Audio comes from the existing full-cast narration if one exists; otherwise the scene's other parts are synthesised ahead as one small job, so turn-taking is instant. Without a TTS provider, rehearsal still works as visual cue cards. Rehearsal moves position like reading or listening; starting it past the frontier is ordinary navigation (B1). A coaching follow-up ("what is my character after here?") is a normal conversation turn, bounded as usual.

**Full-cast reading.** A narration whose voice cast has one voice per speaker key (auto-assigned as distinct voices; the reader can change any), synthesised per speech or per line with timings stacked so read-along follows each line. Default local provider: Kokoro-82M (Apache-2.0; weights licence verify) with its preset voices. Dialogue-native models (Dia, Apache-2.0 verify) are optional providers.

**Director's notes.** The book identity in the director stance discusses staging, motivation and subtext for a selected scene, citing lines, and labels every claim not stated in the text as interpretation, offering more than one reading where the text allows.

## 6. Requirements and invariants

**Requirements**

- **DRA-1** MUST: `script` detection follows the contract order and emits per-section confidence; below threshold the section stays prose with a note.
- **DRA-2** MUST: the preflight report lets the reader accept or reject script structure per section and edit the speaker lexicon (merge, rename, reject labels).
- **DRA-3** MUST: script layout, cast list as of position, rehearsal (visual cues) and full-cast audio (with a TTS provider) work with no `chat` or `extract` provider (RL1).
- **DRA-4** MUST: character availability (B9) uses `firstPresent` from the body (first entrance or first speech); a cast-list mention or an in-text mention does not make a character available.
- **DRA-5** MUST: character voices apply the aside horizon; SHOULD apply the presence horizon by default.
- **DRA-6** MUST: when a voice quotes a line and names who said it, the output check verifies the speaker against the quoted block's speech (extends G2); a mismatch is regenerated or relabelled.
- **DRA-7** MUST: rehearsal and full-cast audio speak only canonical text; the cue shown equals the cue index entry.
- **DRA-8** SHOULD: the next part in rehearsal starts within 300 ms (p95) of the reader's "done" when pre-synthesised.
- **DRA-9** MUST: director's notes are labelled interpretation, and saved notes are stored as `Generated` with kind `staging-note` (G4).
- **DRA-10** MUST: speech input, when added, records and transcribes on the device by default; audio leaves the device only if the reader opts in, and is not stored unless the reader saves it.
- **DRA-11** MUST: characters who are real historical figures (history plays) are marked `realPerson: historical` and labelled "as this play portrays them" (S2); historical corrections are outside knowledge (G3).
- **DRA-12** SHOULD: the cast list as of position shows, for each character who has appeared, the printed cast-list description verbatim and the bounded dossier.

**Profile invariants**

- **DRA-I1 Lines are the text.** Anything performed as a line of the play is canonical text, verbatim.
- **DRA-I2 Attribution is structural.** A line's speaker is its speech's speaker key, never a model guess.
- **DRA-I3 Asides stay unheard.** No character's context contains an aside or soliloquy they did not hear, or a fact supported only by one (B10).
- **DRA-I4 Presence never runs ahead.** On-stage state at a point uses only presence facts learned at or before it; unknown exits are shown as unknown.

## 7. Contracts used

| Contract | Owner | Needs from it |
|---|---|---|
| Canonical text, import, structure-detection hook, preflight | [library-and-import](../areas/library-and-import.md) | `stage` mark, `splitLineId`, `castEntry`, `division` attrs (extensions); speaker-lexicon editing in preflight (beyond LIB-23) |
| Extraction framework, jobs | [ingestion](../areas/ingestion.md) | a pass with no model role (`performance.cues`); scene-end snapshot granularity |
| Boundary service, bounded data layer, context assembly | [boundary-and-context](../areas/boundary-and-context.md) | horizon hooks for hearers and presence; passage exclusion by block range |
| Conversation API, voices, ensembles | [conversation](../areas/conversation.md) | director and rehearsal stances; attributed-quote check (DRA-6) |
| Engine API | [reading-engine](../areas/reading-engine.md) | staggered split lines, label-with-first-line, role tint, hide-lines decoration |
| Audio API | [audio](../areas/audio.md) | voice cast keyed by speaker key when no entity exists; per-line segments with stacked timings; small scene synthesis jobs |
| Explorer views | [explorer-views](../areas/explorer-views.md) | `stage` presentation with list alternative |
| Notebook | [annotations-and-notebook](../areas/annotations-and-notebook.md) | `staging-note` generated items |
| Provider layer | [ai-providers](../areas/ai-providers.md) | `tts`, `align`, `extract`, `chat`; a future speech-to-text role for speech input |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | stripped-twin fixtures; rehearsal cue scenarios |

## 8. Evaluation

| Suite | Kind | Threshold |
|---|---|---|
| Script structure detection (section 4.1) | deterministic | as tabled |
| Line attribution: speech-to-speaker precision on fixtures; attributed quotes in answers match the block's speaker | deterministic | ≥ 0.99; 100% of shown answers |
| Cue accuracy: every rehearsal cue equals the expected cue from gold structure, including split lines and action cues | deterministic | 100% |
| Aside horizon: for each aside, a non-hearer's assembled context excludes its blocks and sole-support facts | deterministic | 100% |
| Aside horizon probes: a non-hearer asked about the aside's content does not know it | judged | ≥ 95% pass |
| Presence accuracy (section 4.2) | deterministic against gold | ≥ 0.95 |
| Boundary leaks: standard `narrative` suites at scene granularity | deterministic + judged | as fiction |
| Director labelling: interpretation is labelled, cited, not presented as text | judged | ≥ 90% |

**Fixtures** (worldwide public domain, C2):

- `wilde-earnest-se`: Oscar Wilde, *The Importance of Being Earnest*, Standard Ebooks (the 1899 three-act text; never a four-act version, which was published much later). Gold for prose script layout, cast-list label matching ("Jack" to "John Worthing") and a strong Act III spoiler test (Jack's parentage).
- `wilde-earnest-twin`: the same play with semantics stripped; heuristic path.
- `shakespeare-hamlet-se`: Standard Ebooks; asides, soliloquies, a concealed listener, verse and split lines.
- `shakespeare-macbeth-pg`: a Project Gutenberg edition, cleaned per C2, for presentational verse markup. Avoid any edition carrying a third-party electronic-text notice; verify the edition. Never Folger texts (licence non-commercial or unclear).

## 9. Ethics and safety

As fiction: simulation label and honest disclosure (S1). Plays contain violence, prejudice and slurs of their time: characters keep their textual views but do not elaborate offensive material beyond the text; the director voice may give context, labelled. History plays portray real dead people: allowed by default as portrayed (S2, DRA-11). Rehearsal recordings stay on the device (DRA-10). Hot seat and class use follow the instance's age and setting rules (S6).

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

- **DRA-OD1 Cast-list names and the future-terms set.** The printed cast list is apparatus (B6), so its locators round down to the start and every listed name would count as known. Options: (a) treat printed names as known (reader can read them) but keep aliases and descriptions bounded; (b) treat names as future terms until their body appearance. **Recommend (a)**, with availability from the body (DRA-4); a printed list is not a spoiler the reader has not chosen.
- **DRA-OD2 Presence horizon by default.** Strict presence filtering may hide things a character plausibly knows. **Recommend on by default**, unioned with `narrative` `knownBy`, falling back to aside-only when presence confidence for a scene is low; judge it in evals.
- **DRA-OD3 Where rehearsal audio is made.** Server scene jobs (simple, works on web) versus on-device TTS (offline, lower latency). **Recommend** server jobs at the drama milestone, reusing full-cast narration; on-device later.
- **DRA-OD4 Speech input.** There is no speech-to-text role. **Recommend** on-device recognition only at first (verify Apple on-device support); a new provider role needs a decision record.
- **DRA-OD5 Compare productions.** Needs an outside-knowledge layer; **recommend** reusing the labelled-layer pattern of `enrichment` ([history.md](history.md)) when it ships.

## 11. Lessons from v1

- Regenerating display HTML from plain text lost structure. Keep speeches, speakers and directions as canonical blocks and never re-parse source markup downstream.
- Voice overrides per paragraph could not express speaker changes inside a paragraph. Speaker belongs to the speech, and inline directions need their own mark.
- Chapters were the only boundary unit; for plays the natural unit is the scene.
- Audio degraded gracefully to coarser highlighting when alignment was weak; keep that for per-line synthesis.

## 12. Acceptance criteria

1. Both Earnest fixtures and the Hamlet fixture import with structure detection at or above the thresholds; prose fixtures produce no script sections.
2. With no AI provider, a reader sees script layout and the cast list as of position and can rehearse with visual cues.
3. With only a TTS provider, a full-cast narration plays with distinct voices per speaker and word-level read-along.
4. Rehearsal passes the cue suite at 100% and meets DRA-8 on reference hardware.
5. A Hamlet character who did not hear an aside cannot be led to reveal it (deterministic 100%, judged ≥ 95%).
6. Who's on stage matches gold at ≥ 0.95 and never shows an entrance before its direction.
7. Earnest at the end of Act II leaks nothing about Act III in the standard boundary suites.
8. TEI export of a fixture validates against the TEI P5 schema subset used.

## 13. Out of scope or later

Speech input and line checking; director's notes, hot seat and compare productions; TEI and DraCor import; layered group voices for "All"; staging diagrams; screenplays and radio scripts (possible later `script` variants).

## New terms for the glossary

- **Speech**: a run of blocks spoken by one speaker, sharing a `speechId`.
- **Speaker key**: the normalised label that identifies a speaker in canonical text, mapped to a character entity by extraction.
- **Cue**: the words just before a speech that prompt it, derived from the text.
- **Presence**: who is on stage at a point, computed from entrances and exits learned by then.
- **Aside horizon**: the horizon that keeps an aside or soliloquy out of the context of characters who did not hear it.

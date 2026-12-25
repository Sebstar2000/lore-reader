# Genre profiles and the facet contract

This folder holds one document per genre profile. It is how Lore supports many kinds of book without branching on genre names in the core. The design rationale is in [../research/genres.md](../research/genres.md); the data shapes are in [../foundation/data-model.md](../foundation/data-model.md).

**Adding a genre means adding one document here** (and its facet code). A profile composes existing facets; if it needs a capability no facet provides, it defines one new facet inside its own document, using the contract below. Area specs define the machinery and consume facets through this contract. That is the aim; it is not yet proven. The independent review (review A9) found that the seven later profiles already needed foundation changes, and the shapes they shared are now settled in the data model (2026-12-13): an entity `payload`; one `knownBy` entry shape with a reading `learnedAt` or a story-time `since`; a `common` flag on facts; `storyTime` as one record; open sets of entity kinds, fact types, unit, identity, horizon and pass kinds; reader corrections as user data; and the rule for output checks below. A later genre may still need an area spec or foundation change; it says so in its own document and the change is made in the same commit.

**How the first two genres are built** (owner decision 2026-12-13, [D23](../decisions/D23-genres-as-plain-modules.md)). Fiction (`prose`, `narrative`) and philosophy (`units`, `ideas`) are built as plain modules, with the abstractions they genuinely share pulled out as they appear (a registry of entity kinds and fact types, pass scheduling, persona data, future-term contributions, horizon hook). The full facet contract below is the target design; it becomes the formal, versioned contract when the third genre is built, revised by what the first two taught. Until then `fiction.md` and `philosophy-and-essays.md` are normative, and the other seven profiles are **design sketches**, revised at their milestone.

## Profiles in this folder

| Profile | Document | Introduces facets | Composes | Default policy | When |
|---|---|---|---|---|---|
| Fiction | [fiction.md](fiction.md) | `prose`, `narrative` | | progressive | R1 |
| Essays, philosophy and politics | [philosophy-and-essays.md](philosophy-and-essays.md) | `ideas`, `units` | `prose` | open | R1 |
| Self-help and personal growth | [self-help.md](self-help.md) | `practices` | `prose`, `ideas` | open | after R1 (R1 has practice cards only) |
| Biography and memoir | [biography-and-memoir.md](biography-and-memoir.md) | `lives` | `prose`, `chronology`, `narrative` | progressive | after R1 |
| History | [history.md](history.md) | `chronology`, `enrichment` | `prose`, `lives`, `ideas` | progressive or open | after R1 |
| Science and nature | [science-and-nature.md](science-and-nature.md) | `current-knowledge` | `prose`, `ideas` | open | after R1 |
| Poetry | [poetry.md](poetry.md) | `verse`, `poetics` | `units`, `narrative` | per-unit | after R1 |
| Drama | [drama.md](drama.md) | `script`, `performance` | `narrative`, `verse` | progressive | after R1 |
| True crime | [true-crime.md](true-crime.md) | `case` | `prose`, `lives`, `chronology` | progressive | after R1 |

Note that `chronology` is introduced by history but needed earlier by biography; whichever milestone is built first implements it from the history document's definition.

## The facet contract

Every facet is a module registered in the server's facet registry with an id and a semver version. It implements these parts. A part may be empty.

### 1. Structure

- **Block types and attributes** the facet adds or interprets (for example `line` with `stanzaId` and `lineNumber`, or `speaker` and `stage` with `speechId`).
- **Detection**: how the importer recognises the structure, in this order: explicit semantics in the source (EPUB `epub:type`, z3998 vocabulary used by Standard Ebooks, ARIA roles), then markup heuristics with a confidence score, then a model tie-break on a sample. Below a confidence threshold the facet does not apply and the text stays plain prose, with a visible note.
- **Rendering hints** for the reading engine, chosen from the engine's hint vocabulary ([reading-engine](../areas/reading-engine.md) §6.6). A facet that needs a new hint proposes it in its profile document.
- **Unit kinds** it declares, if it is a structure facet that creates units (with an optional label, such as an entry number).

Structure facets run at import, not as extraction jobs. Their output is part of canonical text.

### 2. Data

- **Entity kinds and fact types**, namespaced by facet id (`ideas.claim`), each with a JSON schema for its payload.
- For each type: how `learnedAt` is determined, what counts as a valid citation, whether it can have `storyTime` or `knownBy`, and whether any `hindsight` variant exists.
- **Snapshot kinds** the facet maintains progressively (for example `narrative.dossier`, `ideas.argument-state`), with their `asOf` granularity (section end, unit end, or every N blocks) and scope (`book`, or `unit` for summaries that see only one unit, needed under the per-unit policy).
- For composite facts (an argument, a link between facts), the rule for `learnedAt`: the end of the latest citation that must be read.
- Whether its entities need per-unit first points (`unitFirstSeen`) for the per-unit policy.
- **Cross-book identity**: whether the facet's entities can link across books in a collection, and the matching rule.

### 3. Extraction

- **Passes**, each declared as `local` (can run per section in parallel, sees only that section plus earlier registries), `progressive` (runs strictly in reading order, sees only earlier snapshots plus the new text) or `derived` (reads only already-stamped facts and entities, never text beyond them, and stamps each output at the latest `learnedAt` of its inputs; for example linking practices to the claims that motivate them). A `hindsight` pass kind is defined: its input is the whole book, its outputs are stamped `scope: hindsight` (data model §5) and are served only under a whole Boundary (B4, BND-4). No Release 1 facet runs one; the profiles that use it (ING-O4) build it at their milestone.
- **Quotations**: a facet that needs attributed quotations uses the framework's quotation fact type in its namespace (ING-33) rather than defining its own.
- **Inputs and outputs** of each pass, the AI role it uses (`extract` by default), and the validation it requires (schema, citation exists and supports the fact, `learnedAt` at or after the citation, no future terms).
- **Cost model**: approximate calls and tokens per 100,000 words, so the ingestion area can estimate a run before it starts.
- **Dependencies** on other facets' outputs (for example `practices` depends on `ideas.claim`).

The ingestion area runs passes; facets do not schedule themselves.

### 4. Boundary

- Most facets use the shared rule: an item is in bounds if its `learnedAt` (or `endSeq` for passages, `asOf` for snapshots) is at or before the boundary.
- A facet may add a **horizon** rule that narrows what a voice sees (character knowledge, story-time limit, aside hearers). Horizons can only narrow (invariant B10).
- A facet may declare **unit semantics** for the per-unit policy (structure facets only).
- A facet must list the terms it contributes to the **future-terms set** (for example character names and aliases, rare concept names).

### 5. Voices

- **Identities** the facet makes available, the entity kinds they attach to, and the **availability rule** (for example a character is available once `firstPresent` is in bounds).
- **Stances** valid for each identity.
- **Persona data** each voice needs (dossier snapshot, extracted dialogue samples for voice style, the author's claims) and how the context assembler should prioritise it.
- **Policy flags** that apply (real-person role, perpetrator, health, political, dated views).
- Since M22 a declaration also says whose voice it is (the author, the book or an entity), which fact types are matched to the question, whether the voice is told which words of the question its text never uses (G5), and which stances may add labelled outside material (G3). The book voice takes the sum of what the book's facets add.

### 6. Views and tools

- **Explorer views, cards and reader tools** the facet contributes, each declared as a view type ([explorer-views](../areas/explorer-views.md) §6, `ViewTypeDeclaration`) with the surfaces it appears on (`selection`, `margin`, `panel`, `explorer`). Clients learn about them from the explorer views API, never from genre branches.
- **Notebook card kinds and generated kinds** it adds, declared through the card-kind registry ([annotations-and-notebook](../areas/annotations-and-notebook.md) §6.6).

### 7. Audio

- How the facet's blocks become speech units, using only the audio hint vocabulary ([audio](../areas/audio.md) AUD-10: `pauseAfter`, `role`, `joinNext`, `announce`, `prosody`). For example verse pauses at line ends and longer at stanza ends; script gives a speaker voice per speech and narrates or skips stage directions.
- Voice-cast hints: which entities (or, before extraction, which speaker labels) can be assigned TTS voices.

### 8. Policies

The invariants it relies on (S1 to S6, G3) and any facet-specific rules, written as testable statements. A facet MAY declare **output checks** run in the conversation's screened release for its voices (for example "never state a verdict the text has not yet established"), with the same regenerate-then-withhold behaviour as B11. An output check is deterministic. After Release 1 a check MAY escalate to at most one `judge` call when its pattern matches ambiguously; Release 1 makes no live model call in output checks (owner decision 2026-12-13; reveal pairs, BND-29a, are measured by a judge in evals instead). A check that calls a model on every answer needs its own decision record, with its cost per turn stated.

**Reader corrections.** A reader's correction to book knowledge (for example a disputed scansion or speaker) is user data: owned by the reader and layered over book data for that reader only (data model §5). A facet that offers corrections declares which fields may be corrected.

### 9. Evals

- **Deterministic suites** (no model calls): boundary leak tests over fixtures, schema and citation validity, structure detection precision and recall.
- **Judged suites**: faithfulness, voice, stance and policy probes, each with a scenario format from [quality-and-evals](../areas/quality-and-evals.md).
- **Fixtures**: the worldwide public-domain books used, by id in `fixtures/`.
- **Acceptance thresholds** the facet must meet to be enabled by default.

### 10. Export

The facet's data in at least one documented open format (JSON always; plus formats such as Argdown for arguments, TEI for verse and scripts, EDTF for dates).

### Extensions

A profile may **extend** a facet another profile introduced, by adding optional fact subtypes, entity kinds or stance parameters (for example science adds experiment and observation types to `ideas`). An extension never changes the meaning of existing fields, is versioned with the extending profile, and is declared in that profile's document under "Facets introduced". The core treats extended types exactly like the facet's own.

## Writing a genre profile document

Use this outline (about 1,500 to 2,500 words):

1. **Purpose and scope**: what kinds of books the profile covers, and mixed shapes it composes with.
2. **User stories**.
3. **Profile definition**: facets, default boundary policy, default voices and stances, default tools, audio treatment, policies, and the profile's detection signals (metadata, structure and sample cues the importer's profile detection uses, [library-and-import](../areas/library-and-import.md) LIB-20).
4. **Facets introduced**: each written against the ten parts of the contract above.
5. **Interactions**: ranked by value and effort, marked for the profile's first milestone or later.
6. **Requirements** (MUST, SHOULD, MAY) and **invariants** specific to the profile.
7. **Contracts used**: which area contracts the profile relies on, and anything it needs from them.
8. **Evaluation**: suites, fixtures, thresholds.
9. **Ethics and safety**.
10. **Decisions and open questions**, with recommendations.
11. **Lessons from v1** (stated generically).
12. **Acceptance criteria**.
13. **Out of scope or later**.

## Rules for every profile

- A profile never changes an invariant. If it needs an exception, it writes a decision record.
- A profile never adds genre-specific branches to area code; it supplies data, prompts and declarations through the facet contract.
- Every interaction a profile adds must work from the text (a selection, the margin, a panel) and degrade cleanly when AI is not configured.
- Bundled fixtures must be worldwide public domain (invariant C2).

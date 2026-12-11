# Audit 11: Nonfiction and genre work so far

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What exists (built vs designed)

Almost everything in this area is designed, not built. A grep of the source tree finds no nonfiction, genre, or book-profile code. The only "profile" code is per-character voice profiles for the fiction chat, plus unrelated auth and reader-typography profiles.

- **Built (substrate only):** highlights, bookmarks, passage notes and a per-book notebook (WI-069, done), with passage anchors and offline sync. Source images and PDF support are in review or in progress. Narration and offline audio shipped. Book chat is spoiler-bounded and assembled from narrative-shaped ingest output (characters, scenes, events).
- **ADR-025 (accepted, built):** readable, explorable and chat-ready are separate capability flags. A book can be readable from static files alone. Explore and chat need canonical runtime knowledge-graph rows. The ADR rejects falling back to static artifacts and showing empty Explore shells. This is the only genre-adjacent decision actually in force, and it is a one-line rationale.
- **Designed, not built:** text-structure profiles (Wave 1), the AI-assisted idea notebook (Wave 2), the reader-side knowledge graph (Wave 3), group councils (Wave 5), creative continuation (Wave 6), multimodal media (Wave 4), the reading familiar (spec accepted; prototype WI-071A still "proposed"), and the school pilot. Most idea files are at "seed" status with a proposed research memo as next step and no checkpoint reached.
- **Notebook spec status:** parked, a brainstorm and not an implementation plan. Its continuation is the nonfiction-reading idea file, which has only a drafted, not-yet-run "capture trial".

## The profile model as proposed

The core reframe: books differ in internal knowledge shape, so the product should expose the interaction pattern that fits the shape, not branch on genre labels. Each shape pairs a "kind of intelligence" with extraction outputs:

- Character intelligence (narrative), idea intelligence (nonfiction), interpreter intelligence (philosophy/arts), tutor intelligence (textbook), historian intelligence (history/biography), coach intelligence (procedural).
- The principle is to select the dominant interaction contract per book, not to build six products.
- Books may carry several profiles at once (a dystopian novel is narrative plus political ideas; a habits book is ideas plus procedure; a textbook is conceptual plus procedural). The spec favours profile composition over rigid genre templates.
- Open questions: whether profiles are automatic, manual or admin-selected; whether nonfiction is a separate UI mode or an extension of book chat; minimum data model (concepts only, or concepts, claims and quotes).
- Proposed sequence: narrative trunk first, then idea notebook, then philosophy/arts, then textbook (deferred because it drags toward tutoring, mastery tracking and overlap with a separate learning product).
- Explicit non-goals, confirmed by the owner in October: no all-book-types abstraction, no many profiles at once, no generic PDF chatbot or NotebookLM clone, no textbook mastery system early, no weakening the fiction reader.

## Per-profile notes (data, boundary, partners, interactions)

| Profile | Data | Interactions / conversation partner |
|---|---|---|
| Narrative | characters, scenes, events, relationships, timeline, secrets | Character chat and book chat; boundary is the reader's story position (the shipped model) |
| Idea / nonfiction | claims, concepts, frameworks, anecdotes, evidence, principles, practices, quotes, applications | Partner is the "book/author as ideas", not a character: explain claim, apply, challenge, connect, save |
| Argument / philosophy | arguments, objections, terms, distinctions, tensions, quote anchors, traditions | Close-read, reconstruct argument, compare interpretations, debate the author or persona; must preserve productive difficulty |
| Textbook | concepts, definitions, prerequisites, examples, exercises, misconceptions, objectives | Tutor: quiz me, identify gaps, study sheet |
| Historical | people, dates, places, events, cause/effect chains, context windows, source-sensitive claims | Historian: what happened, why, whose perspective |
| Procedural | steps, tools, warnings, checklists, troubleshooting pairs, routines | Coach: checklist, what to do next |
| Essay/criticism (waves doc only) | thesis, supporting moves, rhetorical structure | Map argument, compare essays |

Boundary handling is thinly specified outside narrative. Nonfiction has no natural "spoiler" frontier, so the boundary becomes "book up to the reader's position" versus labelled outside knowledge. One concrete finding: a book that is only prepared (readable, never ingested) has no retrieval data, so chat would rest on model memory limited only by prompt instructions. A notebook must therefore bring its own grounding from prepared chapter text. Chapters run roughly 10-17k words and whole books about 120k words (about 160k tokens), so a chapter, or everything read so far, fits in one long-context call.

## The reading familiar and idea notebook

**Reading familiar ("Lore Guide", WI-071 spec accepted, prototype proposed).** A modest, reader-bound, utility-first companion, explicitly not an in-world character or autonomous agent. Capabilities: explain reader controls, explain the current passage or chapter up to the server-resolved story boundary, draft a note from selected text (user confirms before any write), and suggest next actions. Hard limits: no autonomous tool loop, no full-book or scholar mode, no future search, no generated images, no creative continuation, no silent writes or deletes. Design rules: server owns the boundary; non-story sections never advance the boundary; future search must filter by chapter before retrieval; citations must point to allowed text; AI drafts but user saves; a separate guide route instead of overloading character chat; refusals redirect to a safe alternative. Future tools (bounded search, notebook search, source-image lookup, study planner, creative mode) each carry a gating rule. Open: label, AI-assisted metadata on notes, whether conversations persist.

**Idea notebook.** Capture-first, chosen by the owner as the main line of attack over dialogue-first and return-first loops. Flow: highlight, "Save idea", producing a card (anchored quote, kind, one-line restatement, saved apply/challenge threads). Action grounding: restate uses the book up to position; apply uses the book plus the reader's answer to a question back; challenge compares a book-internal steelman against labelled outside knowledge (untested); connect uses the reader's earlier cards. Who writes the restatement (AI, reader with AI pushback, or kind-only) is to be settled by a trial. Success signals: the reader reads more, saves ideas worth returning to, and the assistant helps think rather than summarize. The proposed trial is hand-simulated, read-only, with no app calls: cards produced twice (chapter-only versus everything-read-so-far grounding), with keep/edit/ignore tallies. It has not been run.

## Strongest ideas to carry forward

1. Interaction contract chosen per book from its knowledge shape, with composable profiles.
2. Capability separation (ADR-025): readable, explorable and chat-ready as independent flags, so unprocessed books still work as plain readers.
3. Capture-first notebook anchored to passages, where the reader's act of marking triggers AI help, which keeps reading central.
4. AI drafts, human confirms: no silent writes to user-owned data.
5. Server-resolved boundaries, with search filtered before retrieval, and non-story sections never advancing the frontier.
6. Labelling of grounding source: book-so-far versus outside knowledge; canon versus critic voices; simulation versus textual evidence.
7. Per-participant source scope and knowledge boundary as the precondition for councils and debates.
8. Generated or creative content stored apart from canon and never fed back into reader context; public-domain-only default.
9. Smallest-proof discipline: one book, one personally relevant use, hand-simulate before building.
10. School pilot framed as one teacher, one class, one rights-cleared text, a capped support budget, and evidence of repeat use rather than novelty.

## Weaknesses and open questions

- Nearly all of this is unvalidated; the only user evidence is one owner's stated preference. The capture trial and every "next step" memo are unrun.
- Profile assignment (automatic, manual or admin) and the data model are undecided; no schema exists for claims, concepts or cards, and ingest is narrative-only.
- The boundary model for nonfiction is weak: without a plot frontier, "reader-safe" has little meaning, and the outside-knowledge challenge mode is explicitly untested.
- Prepared-only books have no grounding path today; a notebook needs chapter-text grounding the retrieval stack lacks.
- Cost and latency of whole-book or read-so-far grounding is unmeasured.
- Several wave docs (Wave 0, near-term sequence) are stale; the 2026-04 notebook spec cites a deleted brief.
- Familiar open questions (naming, AI-note metadata, persistence) are unresolved, and the prototype is not built.
- Reader knowledge graph: its original shaping item was superseded; privacy, deletion and a concrete benefit beyond notes plus search are unproven.
- Education: the default LLM provider's terms exclude under-18 use; embeddings are tied to that provider; no consent or retention design exists. Competing products already offer writing support and character simulation.
- Rights: school curriculum lists are dominated by in-copyright titles, which blocks hosting them. The reading-lists research file is a pasted model answer, partly unsourced and internally inconsistent (see below).
- Councils, creative mode and generated media are all listed under "do not build before outreach" in the sale-readiness roadmap.

## Public-domain examples already identified

Staged or listed as public-domain EPUB candidates (ingest and promotion not completed):

- A Christmas Carol (Dickens), The Wonderful Wizard of Oz (Baum), The Call of the Wild (London), Frankenstein (Shelley; choose between 1818 and 1831 editions), Adventures of Huckleberry Finn (Twain; needs content-handling review), The Picture of Dorian Gray (Wilde).
- A 1920s American novel marked public domain in the US by its source page. Flag: its author died after 1925, so it is not public domain worldwide; the old sourcing notes were inconsistent about it. Not usable as a fixture.
- Shakespeare plays (Macbeth, Othello, Henry IV) and alternative 19th-century classics (Jane Eyre, Great Expectations, Pride and Prejudice, Tom Sawyer, Dracula): described as safely public domain.
- Flag: 1984 (Orwell, died 1950) is out of term in Australia, the UK and the EU but in copyright in the US until 2045, so it is never hosted or committed. The vision doc uses 1984 as an example text but it is not a safe sample. Published-edition (typographical) rights can also apply to modern prints.
- Philosophy example named in the multi-profile list: Marcus Aurelius's Meditations is itself ancient, but translation and edition rights vary; the nonfiction test books named in the idea file are modern in-copyright titles and are not named here.

## Key sources consulted (file paths only)

- /home/user/lore/docs/ideas/nonfiction-reading.md
- /home/user/lore/docs/specs/nonfiction-idea-notebook.md
- /home/user/lore/docs/specs/reading-familiar.md
- /home/user/lore/docs/ideas/reader-knowledge-graph.md
- /home/user/lore/docs/ideas/group-conversations.md
- /home/user/lore/docs/ideas/creative-continuation.md
- /home/user/lore/docs/ideas/multimodal-companion.md
- /home/user/lore/docs/ideas/school-pilot.md
- /home/user/lore/docs/ideas/business-model.md
- /home/user/lore/docs/decisions/ADR-025-book-capability-tiers.md
- /home/user/lore/docs/research/education-book-sources.md
- /home/user/lore/docs/research/school-pilot-books.md
- /home/user/lore/docs/product/VISION.md
- /home/user/lore/docs/product/product-waves.md
- /home/user/lore/docs/product/direction-discussion.md
- /home/user/lore/src (grep only, no nonfiction or genre code found)

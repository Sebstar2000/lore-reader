# Glossary

Foundation document. One meaning per term, used the same way in every spec. If a spec needs a new term, add it here in the same change.

| Term | Meaning |
|---|---|
| **Admin** | A user with the `admin` role: manages users, providers, budgets, the shared library and content settings for an instance. |
| **Alias** | Another name for an entity, stamped with the point where the reader learns it. |
| **Anchor** | How user data points into the text: a range plus a text-quote selector, tied to a content version. |
| **Apparatus** | Sections that are not part of the work's flow: front matter, back matter, notes. Always readable; never advance position or frontier. |
| **Book** | One imported work in the library, with a stable id, metadata, a profile and canonical text. |
| **Block** | The smallest addressable piece of canonical text: a paragraph, heading, verse line, speaker label, stage direction, figure and so on. Has a stable id and a `seq`. |
| **Boundary** (reading boundary) | The part of a book (or collection) a reader has unlocked in a given context. Computed by the server from reading state, policy and boundary mode. |
| **Boundary layer** | The single data-access layer that filters every reader-facing read of book knowledge by the boundary. |
| **Boundary mode** | A conversation's choice of boundary: `follow` (default, policy-based), `furthest` (use the frontier), `whole` (the whole book), `up-to-here` (lower an open book to progressive). |
| **Boundary policy** | A book's rule for what "spoiler" means: `progressive`, `per-unit` or `open`. |
| **Canonical text** | The one internal structure every book is converted into: sections, blocks, units. |
| **Capability tier** | How far a book has been processed: `readable`, `searchable`, `full`. |
| **Citation** | A range in the text that supports a fact or an answer. |
| **Collection** | A group of books: `series`, `author` works, reading `list` or ad hoc `comparison`. |
| **Content version** | A hash identifying a specific canonical text of a book. |
| **Engine** (reading engine) | The shared web component that renders canonical text for reading, in the web app and inside the Apple apps. |
| **Entity** | A thing the book is about: a character, person, place, concept, poem, case item. Namespaced by facet. |
| **Explorer view** | A reader-facing view over boundary-filtered book knowledge: timeline, map, relationship graph, argument map, case board, concept map. |
| **Facet** | A composable capability with a fixed contract (structure, data, extraction, boundary rules, voices, views, audio, policies, evals). |
| **Fact** | A cited, position-stamped piece of knowledge extracted from the text, of a facet-defined type. |
| **Frontier** | The furthest point the reader has actually read in a book. Advances through reading, not by jumping. |
| **Future-terms set** | Per book and boundary: names, aliases and rare terms that first appear after the boundary. Used to screen outputs (B11). |
| **Hindsight** | Knowledge written with the whole book in view. Hindsight data is only served when the boundary is the whole book. |
| **Horizon** | A narrowing of what a voice draws on: what a character witnessed, a date in the book's chronology, who heard an aside. |
| **Identity** (cross-book) | A link between entities in different books that are the same character, person or concept. |
| **Learned at** | The point where the reader first learns a fact or alias. |
| **Locator** | `{ blockId, offset }`, with offset in UTF-16 code units of the block's normalised text. |
| **Narration** | A generated audiobook for a content version: audio tracks plus timing tracks, with a voice cast. |
| **Notebook** | A user's cards and annotations for a book (and across books): passages, ideas, practices, questions, saved answers. |
| **Outside knowledge** | Information not from the book's text (current-knowledge layer, enrichment). Always labelled. |
| **Passage** | A retrieval unit: a run of blocks within one section, with an embedding. |
| **Point** | The comparable form of a locator: `(seq, offset)`. |
| **Position** | Where the reader is now, as a locator. |
| **Profile** | A named preset of facets and defaults (`fiction`, `philosophy-essays`, and so on). A book's profile is detected and editable. |
| **Provider** | An implementation of an AI role (chat, extract, embed, judge, tts, align): a hosted API or a local model server. |
| **Range** | `{ start, end }` locators. |
| **Recap** | A "previously in this book" summary built only from bounded snapshots. |
| **Role** (AI role) | One of `chat`, `extract`, `embed`, `judge`, `tts`, `align`, each bound to a provider and model. |
| **Snapshot** | A progressively generated summary valid from a point onwards (a dossier, a recap, the state of an argument). |
| **Stance** | How a voice engages: conversation, interview, tutor, coach, sparring, steelman, Socratic, close reader, director, rehearsal, investigator, moderator. |
| **Source scope** | The books (or collection) a voice draws on. |
| **Unit** | A self-contained part of a book with its own title: a poem, essay, story, letter, play or case. |
| **Voice** | A conversation partner: an identity (character, person, author, narrator, book, witness) in a stance, with a source scope and an optional horizon. |
| **Worker** | An optional process on another machine that leases heavy jobs (extraction, embeddings, TTS, alignment) from the server. |

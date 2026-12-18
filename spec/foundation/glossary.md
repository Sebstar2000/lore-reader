# Glossary

Foundation document. One meaning per term, used the same way in every spec. If a spec needs a new term, add it here in the same change.

| Term | Meaning |
|---|---|
| **Access level** | A route's declared requirement: `public`, `user`, `admin` or `worker` ([server-and-admin](../areas/server-and-admin.md)). |
| **Admin** | A user with the `admin` role: manages users, providers, budgets, the shared library and content settings for an instance. |
| **AI draft** | AI-proposed values for notebook card fields, held only until the reader accepts, edits or dismisses them. |
| **Alias** | Another name for an entity, stamped with the point where the reader learns it. |
| **Alternates** | Conflicting versions of reader-written text kept on a record until the reader resolves them (sync `keep-both`). |
| **Anchor** | How user data points into the text: a range plus a text-quote selector, tied to a content version. |
| **Anchor status** | The result of resolving an anchor in the current content version: `exact`, `moved`, `fuzzy` or `orphaned`. |
| **Apparatus** | Sections that are not part of the work's flow: front matter, back matter, notes. Always readable; never advance position or frontier. |
| **Argument state** | The `ideas` snapshot kind: theses, positions, concepts defined and open objections as of a point ([philosophy-and-essays](../genres/philosophy-and-essays.md)). |
| **Baseline summary** | The committed compact record of a suite's last accepted live eval run. |
| **Block** | The smallest addressable piece of canonical text: a paragraph, heading, verse line, speaker label, stage direction, figure and so on. Has a stable id and a `seq`. |
| **Book** | One imported work in the library, with a stable id, metadata, a profile and canonical text. |
| **Book package** | A portable archive of one book (source, canonical text, optional knowledge and narration, no user data) for moving between instances. |
| **Boundary** (reading boundary) | The part of a book (or collection) a reader has unlocked in a given context. Computed by the server from reading state, policy and boundary mode. |
| **Boundary layer** | The single data-access layer that filters every reader-facing read of book knowledge by the boundary. |
| **Boundary marker** | The visible statement of what a view or the reader shows relative to the boundary ("Showing what you know up to Chapter 7"). |
| **Boundary mode** | A conversation's choice of boundary: `follow` (default, policy-based), `furthest` (use the frontier), `whole` (the whole book), `up-to-here` (lower an open book to progressive). |
| **Boundary policy** | A book's rule for what "spoiler" means: `progressive`, `per-unit` or `open`. |
| **Boundary stamp** | The per-book record of the boundary used for a turn or saved item (content version, reading pass, policy, point, reached units or whole), stored as `boundaryAt`. A stamp from another reading pass is never contained (SYNC-25a). |
| **Budget reservation** | An amount held against budgets before a call or job, settled to the actual cost afterwards. |
| **Call record** | The stored metadata of one provider call (role, model, purpose, tokens, cost, latency, outcome), without content. |
| **Canonical text** | The one internal structure every book is converted into: sections, blocks, units. |
| **Canonical text bundle** | The single serialisation of a content version's canonical text and assets, reused by offline packages and book packages. |
| **Capability tier** | How far a book has been processed: `readable`, `searchable`, `full`. |
| **Cassette** | A recorded set of provider exchanges replayed in tests and evals at zero spend. |
| **Change feed** | The per-user list of synced records changed after a cursor, in change-number order. |
| **Check-in** | An opt-in, scheduled return to one practice card at a cadence the reader sets ([self-help](../genres/self-help.md)). |
| **Citation** | A range in the text that supports a fact or an answer. |
| **Citation peek** | A popover that shows a cited passage without moving the reading position. |
| **Collection** | A group of books: `series`, `author` works, reading `list` or ad hoc `comparison`. |
| **Commonplace book** | A cross-book notebook organised under the reader's own headings (after R1). |
| **Compare** | One question answered independently by two or more voices, each within its own scope and boundary, shown side by side. |
| **Content version** | A hash identifying a specific canonical text of a book. |
| **Context lint** | The check of an assembled context against the future-terms set; a hit is a data defect. |
| **Context recipe** | A surface's configuration of the one context assembly engine (layers, floors, budget profile). |
| **Context trace** | The record of exactly what a model was given, per layer, with sources and stamps. |
| **Contributor** | A library-level record of a person credited on books (author, translator, editor, illustrator), distinct from an entity inside a book. |
| **Conversation dock** | The panel or sheet that holds a conversation beside or over the text. |
| **Decoration** | Something the engine paints over text without changing it: a highlight, note marker, read-along word, boundary marker, search hit, citation or facet cue. |
| **Derived pass** | An extraction pass that reads only already-stamped knowledge and stamps its output at the latest `learnedAt` of its inputs. |
| **Deterministic suite** | Tests that make no model calls; the main proof of the boundary. |
| **Device account** | A signed-in user on one instance, held on one device; a device can hold several. |
| **Device read-aloud** | Reading a book aloud with the browser's or operating system's own speech voices, with word highlighting from the platform's speech callbacks. The first audio feature; generated narration is later ([audio](../areas/audio.md) §4.0, D18). |
| **Device session** | A bearer session issued to a native app through device sign-in. |
| **Embedding space** | The model, revision, dimensions and normalisation a vector was made with; searches never mix spaces. |
| **Engine** (reading engine) | The shared web component that renders canonical text for reading, in the web app and inside the Apple apps. |
| **Ensemble** | A conversation with two or more voices that reply in turn, each from its own scope, boundary and horizon. |
| **Ensemble director** | The engine component that chooses the next speaker in an ensemble. Not the `director` stance. |
| **Entity** | A thing the book is about: a character, person, place, concept, poem, case item. Namespaced by facet. |
| **Explorer view** | A reader-facing view over boundary-filtered book knowledge: timeline, map, relationship graph, argument map, case board, concept map. |
| **Extension** | A profile's additive change to another profile's facet (new optional fact subtypes, entity kinds or stance parameters). |
| **Extraction run** | One execution of a facet's passes against one content version, with pinned bindings and facet version; one run per facet is active for serving. |
| **Facet** | A composable capability with a fixed contract (structure, data, extraction, boundary rules, voices, views, audio, policies, evals). |
| **Fact** | A cited, position-stamped piece of knowledge extracted from the text, of a facet-defined type. |
| **Feed token** | A per-user, revocable credential for OPDS feeds (after R1). |
| **Follow-text** | A playback mode in which the engine turns pages or scrolls with the audio. |
| **Frontier** | The furthest point the reader has actually read in a book. Advances only through reading spans (including continuous listening) and mark-as-read, never by jumping. |
| **Future-terms set** | Per book and boundary: names, aliases and rare terms that first appear after the boundary. Used to screen outputs (B11). |
| **Generated item** | A record in the generated store: letters, response poems, staging notes and similar. Never book data. |
| **Gold set** | Human-labelled answers used to calibrate the judge. |
| **Guardian** | An `admin` or `member` responsible for a `supervised` user; sets which shelves, profiles and voices that user may use (D20). |
| **Hindsight** | Knowledge written with the whole book in view. Hindsight data is only served when the boundary is the whole book. |
| **Horizon** | A narrowing of what a voice draws on: what a character witnessed, a date in the book's chronology, who heard an aside. |
| **Horizon hook** | The boundary module's single entry point for facet horizons: takes an already-bounded item set, a voice's entity and the Boundary, and returns a subset (BND-22). |
| **Idea card** | A notebook card of kind `idea`: anchored quote, kind of idea, one-line restatement. |
| **Identity** (cross-book) | A link between entities in different books that are the same character, person or concept. |
| **Identity reveal** | The point where the text shows two entities the reader met separately are one; stored as a same-as link ([fiction](../genres/fiction.md)). |
| **Input horizon** | The latest point any input to an extraction step may cover. |
| **Instance** | One running Lore server with its own users, library and data directory. |
| **Instance config** | Boot-level options from the config file and environment; changing them needs a restart. |
| **Instance key** | The key that encrypts secrets at rest; kept in a key file, outside the config file and backups by default. |
| **Instance settings** | Options admins change at runtime, stored in the database. |
| **Judged suite** | Tests whose verdicts come from the `judge` role, run from cassettes in CI. |
| **Learned at** | The point where the reader first learns a fact or alias. |
| **Lease** | A time-limited, fenced claim by a runner or worker on a job, renewed by heartbeat. |
| **Legal status** | The stage the legal process has reached on an allegation as of a point: alleged, charged, convicted, acquitted, overturned or ended without verdict ([true-crime](../genres/true-crime.md)). |
| **Location number** | A book-wide position number derived from canonical text alone (150 UTF-16 code units per location). |
| **Locator** | `{ blockId, offset }`, with offset in UTF-16 code units of the block's normalised text. |
| **Model catalogue** | The admin-editable list of models with capability, price, data-policy, licence and eval metadata. |
| **Movement** | The kind of change behind a position report: `open`, `restore`, `read`, `jump`, `reflow`, `follow-audio` or `assistive`. Only reading movements may advance the frontier. |
| **Mutation** | A queued client change (create, update, delete) with a mutation id and a base revision. |
| **Narration** | A generated audiobook for a content version: audio tracks plus timing tracks, with a voice cast of TTS voices. |
| **Notebook** | A user's cards and annotations for a book (and across books): passages, ideas, practices, questions, saved answers. |
| **Offline package** | The manifest and hashed files of one content version, downloaded for offline reading. |
| **Orphan** | An anchor with status `orphaned`: shown for repair, never painted. |
| **Outbox** | A client's owner-keyed queue of mutations and reading reports not yet confirmed. |
| **Output check** | A deterministic check a facet declares for its voices, run during screened release (for example verdict words in true crime). |
| **Outside knowledge** | Information not from the book's text (current-knowledge layer, enrichment). Always labelled. |
| **Passage** | A retrieval unit: a run of blocks within one section, with an embedding. |
| **Persona instructions** | The instructions composed for a voice from identity, stance and policy templates plus facet persona data. |
| **Point** | The comparable form of a locator: `(seq, offset)`. |
| **Position** | Where the reader is now on a device: the visible range, from the first to the last character on screen (whole spread or viewport). Its start, a locator, is the resume point. The boundary uses the reader point, not the position's start. |
| **Reader point** | The point up to which the reader is taken to have read, computed by the server for the `follow` and `up-to-here` modes from the stored frontier and the visible range. If the visible range starts at or before the frontier plus the tolerance, it is the end of the visible range, capped at the frontier plus the tolerance. Otherwise (the reader has jumped ahead) it is the frontier. A reader who has gone back is bounded at the end of what is on screen (BND-2). |
| **Practice card** | A notebook card of kind `practice`: description, linked claim and passage, optional cadence. |
| **Preflight report** | The import summary the reader or admin confirms before a book becomes readable. |
| **Profile** | A named preset of facets and defaults (`fiction`, `philosophy-essays`, and so on). A book's profile is detected and editable. |
| **Provider** | An implementation of an AI role (chat, extract, embed, judge, tts, align): a hosted API or a local model server. |
| **Range** | `{ start, end }` locators. |
| **Re-anchoring** | The job that carries user anchors to a new content version and records their status. |
| **Reached unit** | A unit available in full under the per-unit policy: in the reading state's `reachedUnits`, or containing the position. |
| **Read-along tier** | `word`, `sentence` or `none`, chosen per timing entry from its coverage. |
| **Reader chrome** | The controls around the engine on the reader page: bars, scrubber and panel buttons. |
| **Reader host** | The native component that embeds the engine, serves it local content and carries the bridge. |
| **Reading span** | A reported, contiguous movement in reading order; the only movement that advances the frontier. |
| **Ready through** | The point up to which a facet's data is complete for its active run. |
| **Recap** | A "previously in this book" summary built only from bounded snapshots. |
| **Remap table** | The stored mapping of blocks from one content version to the next, used to remap anchors and points. |
| **Rendering hint** | A declarative layout instruction a facet chooses from the engine's hint vocabulary. |
| **Role** (AI role) | One of `chat`, `extract`, `embed`, `judge`, `tts`, `align`, each bound to a provider and model. |
| **Reveal pair** | Two entity references, or an entity and a role, whose connection the text establishes at a stamped point; an answer asserting the connection before that point is screened out (BND-29a). |
| **Same-as link** | A link, stamped with `learnedAt`, showing that two entities in one book are the same, revealed at that point. |
| **Scenario** | A data file describing one eval case: fixture, reader state, voice, question and expectations. |
| **Screened release** | Releasing generated text to the client only after citation, quotation, future-term, labelling and facet output checks pass. |
| **Setup token** | The one-time token, printed in the server logs, that authorises first-run setup. |
| **Shelf** | A set of books with a set of members. Every user has a `personal` shelf; the instance has one `library` shelf; admins may make `shared` shelves. A user sees a book they own or one on a shelf they belong to (data model §3, D20). |
| **Signpost** | A voice's explicit note that material comes from later in the book or from a collection member the reader has not started. |
| **Snapshot** | A progressively generated summary valid from a point onwards (a dossier, a recap, the state of an argument). |
| **Source scope** | The books (or collection) a voice draws on. |
| **Speech** | In a script, a run of blocks spoken by one speaker, sharing a `speechId` ([drama](../genres/drama.md)). |
| **Speech hash** | A hash over everything that determines a section's narration; a change makes the section stale. |
| **Speech unit** | A piece of spoken text built from canonical blocks, with an offset map back to them, a cast role, a pause and hints. |
| **Stance** | How a voice engages: conversation, interview, tutor, coach, sparring, steelman, Socratic, close reader, director (staging notes), rehearsal, investigator, moderator. A stance may take parameters (for example an explanation level). |
| **Story-time horizon** | A horizon given as a date (and optionally a place) in the book's own chronology ([history](../genres/history.md)). |
| **Structural revision** | A content version that changes only section roles or unit boundaries, with all block text unchanged; knowledge carries forward by locator (LIB-41). |
| **Supervised user** | A child or student account with guardians, access only to granted shelves, providers permitted for minors, and restricted voices and profiles (D20). |
| **Synthetic book** | A generated fixture with invented sentinel tokens and a truth manifest, which no model can remember. |
| **Term index** | Per book and content version: names, aliases and rare terms with their first point in counting text. The future-terms set is derived from it. |
| **Tombstone** | A deleted record kept as its envelope with `deleted` set, so deletes sync. |
| **TTS voice** | A provider's synthetic voice (binding, voice id, settings). Distinct from a Voice, the conversation partner. |
| **Unit** | A self-contained part of a book with its own title: a poem, essay, story, letter, play or case. |
| **Unresolved stamp** | A knowledge or turn stamp whose block does not exist in a content version; the item is not served in that version (data model §2). |
| **Username** | A user's unique, case-insensitive sign-in identifier for password sign-in; never a foreign key (D08). |
| **Verified configuration** | A recorded set of models per role on which a facet's suites passed its thresholds. |
| **View type** | A facet-declared kind of explorer view, card or reader tool, with a presentation, a bounded query, an element schema, surfaces and export formats. |
| **Voice** | A conversation partner: an identity (character, person, author, narrator, book, witness) in a stance, with a source scope and an optional horizon. |
| **Voice cast** | A narration's assignment of TTS voices to roles (narrator, speaker entities, stage directions). |
| **Well-known book** | A book flagged `wellKnown`; readers are told once that a model may remember it (FIC-9, D19). |
| **Worker** | An optional process on another machine that leases heavy jobs (extraction, embeddings, TTS, alignment) from the server. |
| **Worker token** | The credential a registered worker uses for the job protocol, and nothing else. |

Genre-specific terms (for example *speech*, *cue*, *check-in*, *evidence label*) are defined in the genre profile that introduces them.

# Product definition

Foundation document. What Lore Reader is, who it is for, what makes it distinct, what the first public release contains and what it will not do. The genre design behind it is in [../research/genres.md](../research/genres.md); owner decisions are in [../PROGRESS.md](../PROGRESS.md).

## Vision

Lore Reader is a self-hosted e-reader where you can talk with your books. Pause anywhere and talk to a character, the author, the person a book is about, or the book itself. Every answer is grounded in the text and never goes past what you have read.

It is a genuinely good reader first: beautiful typography, accessibility fonts, themes, paged and scroll modes, highlights and notes, read-aloud with word highlighting (generated narration later), offline reading on iPhone, iPad and Mac, and sync across devices. Then it is a way to think with books: the book becomes structured data you can explore, question and build on.

It is open source and self-hosted. A household, a school or one person runs their own instance with their own library. The project ships software, never content. AI is provider-agnostic: bring your own keys or run local models, with cost controls.

## Who it is for

1. **Readers who run their own library**: a household on one instance, a shared library by default, private books when wanted.
2. **Readers of idea-heavy nonfiction** who want to think with a book: question the author, capture ideas, test arguments, turn advice into practice.
3. **Fiction readers** who want to talk with characters as they read, without spoilers.
4. **Children in the household, and later school students**, through supervised accounts on per-user shelves (designed in now, built soon after the first running web version; [D20](../decisions/D20-shelves-and-supervised-readers.md)).
5. **Later**: teachers and reading groups running an instance for a class or a club, and schools that license or are hosted a copy.

**First user** (owner decision, 2026-12-13, [D17](../decisions/D17-first-audience-and-order-of-work.md)). The first release is for the owner's beta household: one self-hosted instance on the owner's own machine, shared with testers and people close to the owner. The earlier Lore aimed first at students with assigned reading; the rebuild starts with the household because that is where it will be used and tested every day. Children and students follow within the year, which is why per-user shelves and supervised accounts are in the data model from the start.

**Order of work.** Web first: the server and web reader come first, and the Apple apps are built once a web version is running. The Apple apps remain part of the first release.

## What makes it distinct

1. **Spoiler-bounded conversation.** Lore never gives the AI what you have not read. Everything Lore supplies to a model (passages, facts, summaries, earlier conversation) stops at your boundary, where that matters for the book. This is enforced in the server's data layer and tested, not requested in a prompt. A model may still remember a well-known book from its training. Lore manages what the model sees, instructs it against using what it remembers, screens answers for names and known reveals from later in the book, and measures how often something slips through, but it cannot guarantee that it never will; for well-known books Lore tells you so ([D19](../decisions/D19-honest-spoiler-promise.md)).
2. **Position-aware voices.** You can only talk to characters or people who have appeared by the point you have reached, and what each knows reflects that point.
3. **Grounded, faithful voices.** Answers cite the text. Quotations are verbatim. An author's voice represents their actual arguments; a character keeps their voice.
4. **Every kind of book.** Fiction, philosophy, self-help, biography, history, science, poetry, drama and true crime are handled by a composable model of facets and profiles, designed in from the start. Mixed books compose.
5. **Groups of books.** A philosopher across their works, a series in reading order, two books compared on one question.
6. **The book as structured data.** Ingestion turns a book into cited, position-stamped data that powers conversation, explorer views and export.
7. **Reading comes first.** Everything above sits on top of a reader that is excellent with AI switched off.

Commercial readers now offer position-limited book Q&A. None offer character or author voices, genre-aware tools, groups of books, self-hosting or open data.

## Principles

- The text is the authority; outside knowledge is labelled.
- Boundaries are enforced in data, not prompts.
- Simulation is honest; real people get stricter rules than characters.
- Canon and creation stay separate.
- Composable over enumerated: a new genre is a new profile, not a new architecture.
- Earn complexity: ship the highest value per effort first.
- Self-hosting is a first-class experience: one container, one data directory, guided setup, backups.

## First public release (R1)

**Reading**
- Import EPUB (plus TXT and text-based PDF), public-domain importers (optional, admin-enabled), canonical text with stable anchors.
- Web reader and native iOS and macOS apps sharing one reading engine: paged and scroll modes, typography and accessibility fonts, themes, table of contents, search in book, footnote popovers, highlights, notes, bookmarks.
- Offline reading, annotations and listening in the Apple apps; sync across devices.
- Read-aloud with the device's own voices and word highlighting, in the web app and the Apple apps ([D18](../decisions/D18-read-aloud-first.md)). Generated narration is a later upgrade.

**Talking with books**
- Profiles and facets, detected at import and editable; boundary policies (progressive, per-unit, open) with explicit overrides.
- **Fiction**: talk with characters in voice, ask the book, "who is this?" cards, recaps, series collections.
- **Essays, philosophy and politics**: ask the author across their works, idea notebook, steelman and challenge, Socratic dialogue, idea-to-practice cards; launched with a Stoic collection.
- **Groups of books**: series and author-works collections, collection-scoped voices, compare two books on a question.
- Ask about a selected passage; save answers and passages to the notebook; export everything.

**Running it**
- One container, guided first-run setup, local accounts with invites, a username and a passkey or password, optional OIDC, admin and member roles.
- Per-user shelves: your own shelf plus access to the wider library; the data model for shared shelves and supervised accounts from the start (D20).
- Provider bindings per AI role, budgets and cost estimates, local model support, a small bundled embedding model.
- Scheduled backups and restore; data export and account deletion.
- Automated evals for boundary safety, grounding, voice and faithfulness for both R1 genres.

## After R1

Genre milestones on the same foundation, in recommended order: self-help (practices, check-ins), biography and memoir, history, drama, poetry, science and nature, true crime. Cross-genre additions: supervised accounts for children and students (soon after the first running web version, D20), generated narration with a choice of voices and audiobook-style output (D18), explorer views (timelines, argument maps, relationship maps), roundtables and debates, the second-reading mode, a commonplace book, Android, reading-group mode, and other languages (D07). See [../roadmap.md](../roadmap.md).

## Business model

Lore is an open-source project maintained in the owner's own time. The copyright holder (today the owner personally, possibly later a company the owner solely owns) intends to offer non-AGPL licences to schools, and possibly to host instances for them; the contributor licence agreement exists for that ([D05](../decisions/D05-licence.md)). Nothing in the product depends on it.

## Non-goals

- Hosting, distributing or fetching copyrighted books. Public-domain importers only, respecting each source's terms.
- A generic document chatbot or notebook tool. Lore is a reader with grounded voices.
- DRM removal or integration with commercial stores.
- Social features, public communities or public sharing of generated content.
- Classroom management, grading, mastery tracking or LMS integration (a later school edition may revisit some of this).
- Training or fine-tuning models on users' books.
- Generated images, video or music.
- Creative continuations or fan fiction in R1 (later, at most a labelled, opt-in creative mode).
- Telemetry to the project.

## How we will know it works

- Readers in the beta household finish books in Lore by choice and, by their own account, use a voice in most sittings (there is no telemetry, so this is asked, not measured).
- No spoiler leaks in the deterministic suites, and none above the agreed threshold in judged suites, for every enabled genre.
- A typical novel (about 100,000 words) can be fully prepared for about one to two US dollars of model cost on a named budget configuration (for example a low-cost hosted model or an open-weight model), with the figure published with each release ([D21](../decisions/D21-extraction-cost-target.md)). A configuration that costs much more (ten dollars a novel is too much) is not a recommended default.
- A new admin goes from `docker run` to reading a sample book in under ten minutes with the setup guide.
- An author voice's answers are judged faithful to the author's position on the gold set.
- A contributor can add a genre profile by writing one profile document and its facet code, without changing the core.

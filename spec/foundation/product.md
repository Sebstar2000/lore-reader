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

1. **Spoiler-bounded conversation.** When Lore answers you, it never gives the AI anything past where you are ([D27](../decisions/D27-budget-estimates-and-the-spoiler-promise.md)). Everything Lore supplies to a model for an answer (passages, facts, summaries, earlier conversation) stops at your boundary, where that matters for the book. This is enforced in the server's data layer and tested, not requested in a prompt. A model may still remember a well-known book from its training. Lore manages what the model sees, instructs it against using what it remembers, screens answers for names and known reveals from later in the book, and measures how often something slips through, but it cannot guarantee that it never will; for well-known books Lore tells you so ([D19](../decisions/D19-honest-spoiler-promise.md)).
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

## Release 1, in three stages

Owner decisions, 2026-12-13 ([D17](../decisions/D17-first-audience-and-order-of-work.md), [D24](../decisions/D24-release-1-scope-and-stages.md)). Release 1 is reached in three stages, each usable on its own. The milestones are in [../roadmap.md](../roadmap.md).

**Stage 1: web alpha** (for the owner's household and testers)
- One container on the owner's machine; first-run setup; local accounts by invite, signing in with a username or email and a password; per-user shelves (your own shelf plus the library); database backups from the first migration.
- EPUB and TXT upload, open to every user; canonical text with stable anchors and instance-independent content ids.
- The web reader: paged and scroll modes, table of contents, basic typography and themes, "hide chapter titles I have not reached".
- Reading state with reading passes: in-order page turns advance your progress, jumps ask first, "move my progress back to here", "start again".
- Highlights, notes and bookmarks, private to you; export.
- Fiction: the book voice and character voices inside your boundary, "who is this?", "Where was I?" recaps, "Explain this" for a word or reference.
- An admin activity log (metadata only), one provider adapter with one budget, the owner's handcrafted eval cases, a prompt-tuning environment, deterministic tests as the gate.

**Stage 2: household beta** (web)
- A Project Gutenberg importer, and an adapter interface for other free ebook sources.
- Essays, philosophy and politics: the author voice across their works, steelman, challenge, Socratic and tutor stances, idea cards; real-person voices immersive and grounded (D22); a Stoic collection set up by a setup-guide recipe.
- Series and author-works collections with collection-scoped voices.
- The notebook: per-book and cross-book, saving answers and passages.
- Reader excellence on the web: typography and accessibility fonts, in-book search, footnote popovers, accessibility gate.
- Device read-aloud with word highlighting ([D18](../decisions/D18-read-aloud-first.md)).
- Supervised accounts for children, with shared shelves and guardians ([D20](../decisions/D20-shelves-and-supervised-readers.md)); passkeys; admin pages for providers, budgets, policies, users and the activity log; data export and account deletion.

**Stage 3: Apple apps, then Release 1**
- iPhone and iPad first, then the Mac: the same reading engine in a native shell, offline reading and annotations, sync, conversations, read-aloud and the notebook.
- Release 1 hardening: security and licence audits, App Store submission with a review instance and one bundled public-domain demo book readable with no server.

## After Release 1

- **Reader and notebook**: a vocabulary list from looked-up words, "what next in my library" from your own shelves and notes, sharing a quote as text or an image card, sealed questions and predictions, "quiz me", resurfacing your highlights, importing highlights from other readers, Markdown export to a notes folder, sharing annotations with a household or a class through an allow list, reading statistics from the session log, showing earlier reading passes.
- **Conversation and books**: compare two books, practice cards and AI drafts, ensembles (roundtables and debates), cross-book identity suggestions, the second-reading mode, a commonplace book, explorer views (timelines, argument maps, relationship maps).
- **Running it**: an OPDS feed and position sync with other readers, personal API tokens and webhooks, teacher question lists and hot seat (with any school work), Google sign-in (OIDC), text PDF import, a remote worker, book packages and shared knowledge packs for public-domain books, generated narration with a choice of voices and audiobook-style output (D18), Android, other languages (D07).
- **Genres**, in recommended order: self-help (practices, check-ins), biography and memoir, history, drama, poetry, science and nature, true crime.

## Business model

Lore is an open-source project maintained in the owner's own time. The copyright holder (today the owner personally, possibly later a company the owner solely owns) intends to offer non-AGPL licences to schools, and possibly to host instances for them; the contributor licence agreement exists for that ([D05](../decisions/D05-licence.md)). Nothing in the product depends on it.

## Non-goals

- Hosting, distributing or fetching copyrighted books. Public-domain importers only, respecting each source's terms.
- A generic document chatbot or notebook tool, or a read-later tool for web articles. Lore is a reader with grounded voices.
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
- A typical novel (about 100,000 words) can be fully prepared for about one to two US dollars of model cost on a named budget configuration (for example a low-cost hosted model or an open-weight model), with the figure published with each release ([D21](../decisions/D21-extraction-cost-target.md)), and a typical conversation turn costs under one US cent on the recommended low-cost chat configuration. A configuration that costs much more (ten dollars a novel is too much) is not a recommended default.
- A new admin goes from `docker run` to reading a sample book in under ten minutes with the setup guide.
- An author voice's answers are judged faithful to the author's position on the gold set.
- A contributor can add a genre profile by writing one profile document and its facet code, without changing the core.

# Prompt for the independent review session

Paste everything below the line into a new session that has both repositories attached (`lore`, read-only, and `lore-reader`).

---

# Independent review of the Lore Reader rebuild

## Your role

You are an independent reviewer: part senior product strategist, part software architect, part critical friend. A previous session produced a spec pack for a from-scratch, open-source rebuild of my app, Lore. Before I start building, I want a fresh, honest second opinion on three things:

1. **Verification.** Is the spec pack sound, consistent and buildable? Would a fresh building session get stuck, build the wrong thing, or hit a contradiction?
2. **Direction.** Am I making mistakes with the product, the scope or the plan? What would you change?
3. **What's missing.** Are there simple ideas, features or concepts that fit Lore well and that I haven't thought about? I especially want to hear about anything that would be expensive to add later if it isn't designed in now, because I don't want to regret not widening or changing the scope at the start.

Be candid. I'd rather hear "this part is over-engineered" or "this will not ship as planned" now than discover it six months in. Don't soften findings to be polite, and don't invent problems to look thorough. Separate **findings** (something in the pack is wrong, missing or contradictory, with a file reference) from **opinions** (judgement calls where reasonable people could differ), and say how confident you are in each.

## What Lore is

Lore is an e-reader with AI features. You read a book, pause anywhere, and talk with it: its characters, its author, the person it's about, or the book itself. Answers are grounded in the text and never go past what you've read. Its distinctive ideas are:

- spoiler-bounded conversation, enforced on the server;
- position-aware voices;
- grounded, faithful voices;
- the book as structured data;
- reading comes first: a genuinely good e-reader, "next-generation Kindle".

The rebuild is:

- open source and self-hosted (a household on one instance);
- provider-agnostic AI (bring your own keys or local models);
- native iOS and macOS first, alongside a web reader;
- designed from day one for many genres through a composable model of "facets" and "profiles".

The first public release (R1) is fiction plus essays and philosophy, plus groups of books. The other genres come as later milestones.

The old app works and runs as a private beta for friends. The rebuild exists because of:

- copyright hygiene;
- an awkward ingestion workflow;
- ties to particular infrastructure and providers;
- a process that had grown too heavy.

## Where things are

- **The spec pack**: in the `lore-reader` repository, under `spec/`, on the branch `claude/confident-dijkstra-8p1ks8`. Check that branch out (or read from it) before you start.
- **The old app**: the `lore` repository. **Read-only.** Use it only for context.

The pack's structure:

- `spec/README.md`: reading order, index, decision log, the hand-off prompt for building sessions.
- `spec/PROGRESS.md`: how the pack was made, and every decision I confirmed at the checkpoint (D01 to D11).
- `spec/foundation/`: product, glossary, data model, invariants and architecture. Every building session reads these.
- `spec/areas/`: 14 area specs for the shared machinery.
- `spec/genres/`: `README.md` (the facet contract), plus 9 genre profiles.
- `spec/decisions/`: D01 to D16.
- `spec/roadmap.md`: milestones M00 to M30. R1 is M18.
- `spec/research/`: the material the pack was built from. This includes 11 audits of the old app and 8 landscape scans. It also includes `genres.md` (the genre and interaction design), `checkpoint.md` (what I was asked and shown before I decided), `WRITER-BRIEF.md` and `mechanical-checks.md`.

How the pack was made:

1. An orchestrator session wrote the foundation, the decisions, the facet contract and the roadmap.
2. Opus subagents wrote the area specs and genre profiles.
3. The orchestrator read everything and resolved about 70 cross-spec conflicts.
4. A Sonnet subagent ran mechanical checks on links, ids, structure and hygiene.

Known limits: the specs run 3,500 to 6,000 words each, longer than the 1,500 to 2,500 target, and many licences are marked "verify".

## Rules

- **Don't modify the old repository at all.** In it, don't read book content or generated data: skip `data/`, `static/books/`, `output/`, extraction outputs, databases and fixtures.
- **Don't run anything that makes live LLM or paid API calls.**
- **Don't edit the existing spec files.** This session is a review. Put proposed changes in your review document, with the file, the section and suggested wording where that helps. I'll decide what to apply.
- **Copyright and privacy hygiene in everything you write.**
  - Name no copyrighted book titles, characters, quotes or real people from copyrighted books. *1984* is the one allowed example, and you must not quote it. Public-domain works are fine.
  - Include no personal details from the old repository: names, emails, hostnames, deployment details or keys.
- **Don't open the abandoned earlier spec pack** on the branch `claude/lore-rebuild-spec-pack-t8kqi0`.
- **Subagents.** You may use subagents for reading-heavy cross-checks (for example tracing one contract through every spec, or a targeted licence check). The judgements, opinions and ideas in the review must be your own. Tell me what you delegated.

## How to read

1. **In full:**
   - `spec/README.md` and `spec/PROGRESS.md`;
   - the five foundation docs;
   - `spec/genres/README.md` and `spec/research/genres.md`;
   - `spec/research/checkpoint.md`;
   - `spec/roadmap.md`;
   - `spec/decisions/README.md`.
2. **The specs on the critical path to R1, in full:**
   - `boundary-and-context`, `conversation`, `ingestion`, `library-and-import`, `reading-engine`, `sync-and-offline`, `apple-apps`, `annotations-and-notebook` and `quality-and-evals`;
   - the genre profiles `fiction` and `philosophy-and-essays`.
3. **The remaining area specs and genre profiles**: in full if your budget allows, otherwise skimmed with targeted checks.
4. **For context on my original intent**, in the old repository:
   - `docs/product/VISION.md`, `docs/product/direction-discussion.md`, `docs/product/product-waves.md`;
   - `docs/ideas/` (all files);
   - `docs/CURRENT_STATUS.md`.

   Use these to spot anything from my original vision that the rebuild dropped or deferred without saying so clearly. Examples:
   - book discovery and recommendations;
   - translation and modernising text;
   - generated images;
   - creative continuation;
   - the school pilot;
   - the business model.

At the end of your review, list exactly which documents you read in full and which you skimmed or delegated.

## What to produce

### Part A: Verification of the pack

Look for:

- **Contradictions** between documents: contracts that don't line up, terms used differently, invariants that a spec quietly weakens.
- **Gaps** a building session would fall into: things assumed but never specified, ownership that is unclear between areas, and "how does X get Y" questions with no answer.
- **Testability.** Can each foundation invariant actually be tested as written? Are the acceptance criteria concrete enough to say "done"?
- **The core mechanisms.** Stress-test the spoiler boundary end to end. Try to construct a leak path through:
  - ingestion and snapshots;
  - the bounded data layer;
  - context assembly;
  - output screening;
  - explorer views and search;
  - sync and offline;
  - audio "pause and ask";
  - collections.
- **The data model and coordinate system.** Will one canonical format with block ids and UTF-16 offsets hold up across EPUB, TXT, PDF, verse, scripts, re-imports and audio timings?
- **The roadmap.**
  - Is the order right?
  - Are milestones sized for one session?
  - Are dependencies missing?
  - Is the "thin slice first" really thin?
  - Is R1 achievable for a solo developer working with AI coding sessions?
- **Licences and dependencies.** Any risk to the AGPL/MPL plus CLA plan, or to App Store distribution.
- **Over-specification.** Where would the pack slow building down, or lock in a design too early? Which parts would you trim or defer?

### Part B: Direction and mistakes

Give me your honest opinion on:

- **The product bet and the audience.** Self-hosted, open source, a household instance, native Apple apps first. Who will actually run this, and does that match the effort going into native apps, sync and offline?
- **The competition.** Commercial readers now offer position-limited book Q&A. Is the differentiation (voices, genres, groups of books, self-hosting, open book data) strong enough? Is it the right differentiation?
- **Scope of R1.**
  - Is fiction plus philosophy plus groups of books plus native apps plus audio plus sync too much for a first release?
  - What would you cut, defer or pull forward?
  - Should the first release be smaller and ship sooner?
- **The genre model.** Is the facet and profile design the right abstraction, or over-engineered for where the project is? Does designing all nine genres up front pay for itself?
- **AI risks.** Cost per book and per conversation; models' memory of famous books; small local models; quality of the evaluations.
- **Practical risks.** Maintenance burden, the CLA, App Store review for a self-hosted app, legal exposure, the name.
- **Mistakes in my decisions** (see `PROGRESS.md`). Which would you reverse or revisit, and why?

### Part C: What's missing

Brainstorm ideas, features and concepts that fit Lore naturally and that the pack doesn't cover, or covers only as "later". Favour simple, high-value ideas over grand ones, and go beyond the obvious.

Some areas to consider, as seeds rather than a list to copy:

- reading habits and stats without guilt;
- dictionary and word lookup;
- importing highlights from other readers;
- spaced review of your own highlights;
- household features (shared shelves, reading together, recommendations within the household);
- children and young readers;
- accessibility beyond fonts;
- discovery within your own library;
- integrations (OPDS, Calibre, note-taking tools);
- sharing a quote;
- "explain this word or reference";
- book clubs;
- teachers;
- language learners;
- re-readers.

For each idea, give a ranked table with these columns:

| Column | Content |
|---|---|
| Idea | one line |
| Value | H, M or L |
| Effort | S, M or L |
| Fits | which area spec or genre profile it fits into |
| Retrofit cost | **cheap** (easy to add later on the current foundation) or **expensive** (needs a data model, sync, boundary or architecture decision now) |
| Recommendation | R1, soon after R1, later, or skip |

The **expensive-to-retrofit** column matters most to me. Call those ideas out separately, together with any foundation changes they'd need.

Also list things from my original vision that the rebuild dropped or deferred, and say whether you agree.

### Part D: Readiness verdict

- **Verdict:** ready to start M00, ready with changes, or not yet, with your reasons.
- **Must fix before starting M00:** a numbered list. For each item give the files and the change needed.
- **Decide now because it's expensive to change later:** for example the data model, the coordinate system, licence and CLA, the name, sync semantics, multi-language support, accounts for children, multi-instance support, and the export format. Include anything else you think belongs here.
- **Questions for me:** only the questions you can't resolve yourself, each standing on its own.

## Deliverable

1. Write your review to `spec/review/fable-review.md` in the `lore-reader` repository. Use this structure:
   - an executive summary of one page at most, with your verdict;
   - what's strong;
   - Part A findings by severity (blocking, should fix, minor), each with file and section references;
   - Part B;
   - Part C, including the ranked table and the expensive-to-retrofit list;
   - Part D;
   - an appendix of what you read in full, what you skimmed and what you delegated.
2. If you have concrete wording changes, put them in `spec/review/proposed-edits.md`, grouped by file. Don't apply them to the specs.
3. Commit and push on the branch this session is set up to use. Don't push to the default branch, and don't open a pull request.
4. Finish with a summary in chat: the verdict, the five most important findings, the five best missing ideas, and your questions for me.

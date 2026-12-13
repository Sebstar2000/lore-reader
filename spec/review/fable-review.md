# Independent review of the Lore Reader spec pack

Reviewer: an independent Claude session, 2026-12-13. Reviewed at commit `ec9144b` of `claude/confident-dijkstra-8p1ks8`. No spec file was changed; proposed wording is in [proposed-edits.md](proposed-edits.md).

Each item is marked **Finding** (the pack is wrong, missing or contradictory; file reference given) or **Opinion** (a judgement call), with confidence **H**, **M** or **L**.

## 1. Executive summary

**Verdict: ready to start M00 with changes.** The foundation is good and I would not restart it. Three things need fixing first: a handful of boundary defects, the roadmap, and the size of R1.

1. **The boundary design is sound in its architecture and has four concrete holes.** Unforgeable boundary values, one read path, progressive snapshots and source-grounded future terms are the right design. But as written:
   - re-imports move knowledge stamps in the unsafe direction (A1);
   - the page the reader is looking at is outside the boundary, so "ask about this passage" fails on the current page (A2);
   - facts can carry hindsight from later in the same chapter (A3);
   - the output screen cannot catch a paraphrased reveal, including the reveal in the pack's own flagship fixture, while the product statement promises that nothing is ever revealed (A4).
2. **The roadmap will not run as written.** About 3 of 31 milestones fit one session. R1 is nearer 40 to 45 sessions than 19, several dependencies point the wrong way, and the "thin slice" builds most of the heavy machinery before the first answer (A6).
3. **R1 is too big for one person.** It is a server, a web app, three native apps, sync, offline, generated audio with alignment, two genres, collections, a notebook, importers, PDF, OIDC and a judged eval programme. I would ship a public web alpha at the slice, then the Apple reader, then R1, and cut or defer about a third of R1 (section 4.3).
4. **The genre model is the right data abstraction, built one step too early as a framework.** Seven later profiles already needed foundation changes the contract says they would not (A9). Keep the data shapes; build fiction and philosophy concretely; freeze the contract after the third genre.
5. **Licences: the split is fine, three named dependencies are not.** Both recommended local TTS runtimes pull a GPL phonemiser in-process, no permissively licensed alignment model is named, and one of the two importer sources restricts its feeds (A8).
6. **Decide a few things now** because they are expensive later: reading passes for re-readers, a reading-session log, per-user shelves for children, a work identity above editions, instance-independent content ids, and the name (section 6).

The pack's real risk is not a wrong design. It is that 170,000 words of specification, about 115 open decisions and a 40-session roadmap recreate the "process that had grown too heavy" that the rebuild exists to escape.

## 2. What is strong

- **One coordinate system** (D06, `foundation/data-model.md` §2). It removes the old app's worst class of bug, and every area uses it consistently. I found no second index space anywhere.
- **Boundaries as unforgeable values** (BND-10, BND-20) with a static check, plus BND-I2 (stripping boundary instructions from prompts changes no deterministic result). This is the correct way to make "enforced, not requested" true.
- **Progressive generation** (D14) and same-as links for identity reveals (ING-31). Hindsight is excluded by construction, not patched at serving time.
- **Future terms from the text, not from extraction** (BND-25). This fixes the false-positive problem properly.
- **The eval design** (`areas/quality-and-evals.md`): synthetic books with sentinel tokens and a truth manifest, automatic separation of data leaks from model memory, pairwise grading, a cross-family judge, no accepted-leak registry, a hashed forbidden-terms list. This is the best document in the pack.
- **Frontier versus position** (D03) and "opening is not reading" (B6). The concept is right even though the mechanism needs work.
- **User data is separate from book data** (P3), with visible orphans and four anchor statuses.
- **Honest "lessons from v1" sections.** They are specific and they explain most of the design.
- **Philosophy as the second R1 genre** (D01). It is open-boundary, so it carries far less spoiler risk than a second progressive genre, and it has clean public-domain texts.

## 3. Part A: verification findings

### 3.1 Blocking

**A1. Re-import moves knowledge stamps in the unsafe direction.** Finding, H.
- `areas/library-and-import.md` LIB-45: "Point remapping (frontier, position, snapshot `asOf`, `learnedAt`) MUST round down, never up." LIB-I5 repeats it. `areas/conversation.md` §7 remaps turn `boundaryAt` "rounding down".
- Rounding down is safe for reader points: the reader is treated as having read less. It is unsafe for knowledge and turn stamps. A fact whose `learnedAt` moves earlier is served before the reader reaches it. A turn whose `boundaryAt` moves earlier re-enters history after the reader goes back (B5).
- Fix: reader points round down; knowledge stamps and boundary stamps round up, or the item is invalidated.

**A2. The page the reader is looking at is not inside the boundary.** Finding, H.
- Position is "the start of the visible page" (`foundation/glossary.md`; `areas/reading-engine.md` §6.3). The boundary is min(position, frontier) (BND-2).
- SYNC-23, D-ENG-3 and the glossary all say a dwelt-on page "counts as read, so the boundary includes what the reader is looking at". No mechanism does this. A reading span is "the range the reader just moved past", `dwellMs` describes "the previous view", and reports are sent only on settled movement (ENG-48). And min(page start, frontier) is the page start whatever the frontier is.
- Consequences: a selection on the current page ends past the boundary and is refused (BND-34, CONV-18) with "Mark as read up to here?"; a character introduced on this page is unavailable; "who is this?" fails for a name on screen. These are the most common moments to ask.
- BND-1 blocks the obvious fix: "a client position hint MUST only ever lower a boundary".
- Fix: under `follow`, the reader point is the end of the visible range when the visible range starts at or before the frontier plus tolerance. The turn carries the visible range; the server validates it against the stored frontier.

**A3. Facts can carry hindsight from later in the same section.** Finding, H.
- `local` passes see the whole section (ING-17). A fact's `learnedAt` is the end of its earliest citation. The hindsight lint (ING-34) and the terms check (ING-25) both exempt any term that is "in the step's input", which for a local pass is the whole section.
- So a fact cited in paragraph 3 can have payload text shaped by paragraph 40, with later names, and still pass. The boundary is point-level, so a reader mid-chapter is served it. The fiction profile's own lesson says "chapter-level stamps could not bound spoilers inside a chapter".
- The serve-time context lint (BND-29) catches the cases with a future name. It cannot catch paraphrase.
- Fix: lint payload text against terms first appearing after the item's own `learnedAt`, regardless of the input; and make support verification check that the payload states nothing beyond its cited ranges and earlier text.

**A4. The spoiler promise is stronger than the mechanism, and the gap has no owner.** Finding, H.
- `foundation/product.md`: "Nothing the AI says reveals, hints at or references text past the reader's boundary... Enforced in the server's data layer and tested, not requested in a prompt." That is true of what Lore gives the model. It is not true of what a model remembers.
- B11 screens names and rare terms that first appear after the boundary. The reveal in the flagship fixture (Stevenson) involves two names that both appear early, so B11 gives it no protection at all.
- The fiction profile knows this: FIC-6 requires "reveal pairs" in output screening and FIC-D7 proposes a pattern check that escalates to a judge. But `areas/boundary-and-context.md` defines no reveal-pair screening and defers "semantic screening" to after R1 (§11). Fiction's acceptance criterion 1 and its "zero direct reveal answers" threshold cannot pass without it.
- Elsewhere the pack is honest: `research/genres.md` §11 says the risk "cannot be fully closed", QO3 allows 2% on adversarial probes, FIC-9 (only a SHOULD) tells readers. The product statement should match.
- Fix: reword the promise; give reveal-pair screening an owner and put it in R1; make FIC-9 a MUST; consider a per-book "well-known book" notice.

**A5. What happens to knowledge when the text changes is contradictory and costly.** Finding, H for the contradiction; M for the cost.
- `library-and-import.md` §6.4 says ingestion applies remap results to "fact citations and `learnedAt`". ING-44, ING-O1 (option A) and BND-15 say knowledge is never served across content versions and must be re-extracted.
- LIB-41 and LD3 make a new content version for any change to a section role or unit boundary. So correcting "this is a preface, not a chapter" (user story 4) switches off every AI feature for the book and queues a paid re-extraction. A converter upgrade does this to every book at once.
- "Cached steps make re-runs cheap" (ING-O1) holds only for local steps. Progressive passes chain: a different first snapshot changes the input hash of every later step.
- Stamps are stored as points `(seq, offset)`, and `seq` shifts whenever a block is inserted.
- Fix: store stamps as locators (`blockId`, `offset`) and derive `seq` per content version. Then knowledge whose cited blocks are unchanged carries forward mechanically, and only sections with changed text re-run.

**A6. The roadmap cannot be executed as written.** Finding, H. Detail from a delegated traceability check, which I spot-checked.
- **Sizing.** About 3 of 31 milestones fit one session. M02, M04, M07 and M10 to M15 are too big but not marked "split risk". M06 and M17 are several sessions each. Honest count to R1: 40 to 45 sessions.
- **Dependencies that point the wrong way.**
  - M04 depends only on M01 but needs canonical text from M02.
  - Backups arrive in M17, but R6 requires one before migrations (M01), re-imports (M02) and bulk deletes (M05).
  - M05 reads through the bounded data layer (ING-24), which M06 builds.
  - M06 needs the frontier rules that M07 specifies, and a web chat UI, but `web-app.md` is not on its Read line.
  - M03 needs WKWebView on a real iPhone before any Apple project exists.
  - M12 needs `reachedUnits` from M07 and changes M02's import.
  - M16 and M17 depend on work in M10, M11 and M14.
- **Work with no milestone.** The eval harness and synthetic book generator (consumed in M06); the explorer view framework (first needed in M15); the per-unit policy; the web framework choice (needed by M01's setup page); image publishing; the App Review demo instance.
- **Mismatches.** QA-42 says the smoke gate is "blocking from day one" but M00 has no server. M00's fixture list is smaller than QA-10 and the fixture lists in `fiction.md` §8 and `reading-engine.md` §10. AI-3 says three adapters; M04 builds two. M14 builds the generated-items store that ND5 says to defer.
- **Traceability.** No spec names a milestone, so a building session cannot tell which requirements of a 5,000-word spec belong to its milestone.
- **The slice is not thin.** Before the first answer the roadmap builds two adapters, reserve-and-settle budgets, cassettes, leases with fencing, cost estimates with approval, the full `narrative` facet, output screening and a judged suite.

**A7. Password sign-in has nothing to look up.** Finding, H. Needed in M01.
- `data-model.md` §10: User has "display name, optional email (attribute only, never a key)". There is no username. Email is also described as unique and used for OIDC matching (`server-and-admin.md`), which sits badly with "never a key".

### 3.2 Should fix

**Boundary and leak paths**

| # | Finding | Where | Conf. |
|---|---|---|---|
| A8 | See licences below | | |
| A10 | `searchText` returns "text hits plus a count beyond the boundary" in the interface table; BND-17 says "nor their count" | `boundary-and-context.md` §6 vs BND-17 | H |
| A11 | Future-term screening of view strings is a SHOULD (EXP-14) but acceptance criterion 1 tests it as a MUST. Cards and recaps show model-written snapshot text | `explorer-views.md` | H |
| A12 | Admins are usually also readers. Admin entity and classification screens (WEB-48, SRV-44) list a whole book's people and policy roles through the unbounded module. The data model says a role such as `convicted` must never reach a client; SRV-44 has admins edit it | `server-and-admin.md`, `web-app.md`, `data-model.md` §5 | H |
| A13 | Outside knowledge can spoil. Current-knowledge notes are `scope: bounded` and visible at their target's `learnedAt`. Under a progressive history or true-crime book, what the model knows from outside is exactly what the book reveals later | `genres/science-and-nature.md` §4.1, `history.md`, `true-crime.md` | H |
| A14 | Pause-and-ask position. AUD-39 passes the listening position as the reader's position; BND-1 lets a hint only lower. After listening with the screen locked the frontier has moved and position has not, so the ask resolves to the old position. It fails safe, but the feature is broken | `audio.md`, BND-1 | H |
| A15 | Listening advances the frontier "through the timing track" (SYNC-27), but playback must work with no timing track (AUD-32). No rule for stale sections either | `sync-and-offline.md`, `audio.md` | H |
| A16 | No way to pull the frontier back. Falling asleep with audio on, or a child paging ahead, inflates it; the only undo is a full reset (SYNC-25) | `sync-and-offline.md` | H |
| A17 | The verbatim-quote check treats "a match found only past the boundary" as a hit. That needs a whole-text search from a reader-facing module, which the bounded layer does not offer and BND-20 forbids | `conversation.md` §6.4 | M |
| A18 | "Matches later in the book are hidden" (ENG-38). The spec does not say whether the line appears only when later matches exist. If so, searching a name tells you it recurs | `reading-engine.md` | M |
| A19 | After R1: timing tracks carry speaker entity ids per segment, outside the bounded layer, and a multi-voice cast can reveal a disguised speaker by ear | `audio.md` | M |
| A20 | Future-term hits are logged "with the term" and can surface in the admin error view (SRV-I7 says no book text in logs) | `conversation.md` §6.4 | M |

**Stress test of the boundary, path by path.** Ingestion and snapshots: sound except A3. Bounded data layer: sound; A1 and A5 are the exceptions. Context assembly: sound. Output screening: sound for names, blind to paraphrase (A4). Explorer views: sound on counts, ordering and empty states; A11. Search: A10, A18. Sync and offline: sound, because no knowledge is downloaded (SYNC-43). Audio: A14 to A16. Collections: sound; one oddity (re-reading book 1 of a finished series while a series-scoped voice still uses all of book 2) is worth a sentence in BND-6.

**Contracts that do not line up**

| # | Finding | Where | Conf. |
|---|---|---|---|
| A21 | `structured` is bound to the `extract` role, but notebook drafts and the ensemble director call it under `chat` | `ai-providers.md` §6, CONV-25, `annotations-and-notebook.md` §2 | H |
| A22 | Device sign-in differs between server and app specs (when the device name is sent; the `redirect` parameter). The redirect has no allowlist | `server-and-admin.md` §6.1, `apple-apps.md` §6.2 | H |
| A23 | Admins can download a backup archive (SRV-52) containing every user's data and private books, unencrypted; SRV-I9 and P2 say admins never get these | `server-and-admin.md` | H |
| A24 | The model catalogue is "in instance config" (AI-13, restart needed) and also admin-editable at runtime | `ai-providers.md`, SRV-11 | H |
| A25 | Error names differ for the same error (`selection_beyond_boundary` and `selection-outside-boundary`; `boundary_unavailable` and `boundary-unavailable`), and so does the withhold message | `conversation.md`, `boundary-and-context.md` | H |
| A26 | Traces: "readable by admins" (CONV-28) versus "admins see metadata only" (BND-44) | | H |
| A27 | `speak` and `align` signatures differ between audio and the provider spec | `audio.md` AUD-13, `ai-providers.md` §6 | M |
| A28 | "Who is this?" is a selection action in the Apple apps in R1 (APP-25); `apple-apps.md` §11 puts explorer views in the apps after R1 | | M |

**Gaps a building session would fall into**

- **A29. The crisis-language screen has no mechanism.** CONV-26 step 3 runs before any model call. Keyword list, classifier or model call is not stated, so S4 cannot be tested as written. Finding, H.
- **A30. "Launched with a Stoic collection" is undefined.** The project ships no content (C1). The collection has two authors, so it is a `list`, not an `author` collection. Is it an importer recipe, a fixture, or a setup step? `product.md`, D01 and M15 all assume it exists. Finding, H.
- **A31. How a worker's models and prices reach the server** is not specified (ING-8, AI-36). Finding, M.
- **A32. Book packages carry the source file and extracted knowledge between instances.** For an in-copyright book that is distribution, which sits against C1. Finding, M.

**A8. Licences and dependencies.** Findings from a delegated check with live lookups for the first three.

| Item | Problem | Conf. |
|---|---|---|
| Default local TTS (`audio.md`, `architecture.md` §7) | Both recommended runtimes for the default voice model depend on a GPL-3 phonemiser in-process (one as a WASM payload whose package metadata says Apache). This breaks D05, and the CI licence gate will not see it | H on the dependency |
| Forced alignment (`audio.md`) | The named aligner's code is BSD but its default weights are non-commercial. "A wav2vec2 checkpoint; verify" names no model | H |
| Standard Ebooks importer (LIB-57, D10) | Its OPDS feed and bulk downloads are restricted to patrons and approved projects. A research report in the pack noted this; D10 and LIB-57 dropped it | H |
| Project Gutenberg importer | Use the offline catalogue and a mirror; filter out works distributed by permission; a "generic client name" across many instances looks like a crawl | M |
| CI licence gate (QA-42) | Scope omits `views/` and `apple/`; the allowlist omits licences that will certainly appear (0BSD, Unlicense, Zlib, CC-BY-4.0 data packages); it checks metadata only; nothing stops MPL directories importing AGPL code | H |
| CLA (D05) | The App Store does not need it: the apps are MPL and no copyleft code is proposed for them. Its only job is a possible school licence. The grantee is undefined | M |

The AGPL and MPL split itself is sound, and MPL-2.0 is fine for App Store distribution.

**A9. The foundation does not yet hold the shapes the later genres use.** Finding, H. From a delegated check of the seven later profiles.
- Entities have no payload field, yet profiles add per-kind fields (`lifeRole`, place type, evidence kind).
- `knownBy` has three shapes: a reading point (fiction, with `mode` and a `common` flag the data model lacks), a story-time `since` (biography, true crime) and plain hearers (drama).
- `storyTime` is an EDTF string in the area specs and a record with reckoning and precision in `history.md`.
- Horizon kinds, cross-book identity kinds and unit kinds all exceed the lists in `data-model.md`.
- The contract says output checks are deterministic. History HIS-5 is a judge call on every answer, and true crime TC-4 needs semantic judgement.
- Three profiles use the `hindsight` pass kind the contract only reserves.
- Reader corrections to book knowledge (poetry POE-9) have no owner: per user, or shared?
- Mathematics cannot be represented.

All seven follow the outline and none invents a policy, mode, identity or stance. But "no area spec needs editing" (`genres/README.md`) is already false.

**Policy contradictions**

- **A33. Real-person stances.** S2 and D04 allow a real person only a labelled "as portrayed" interview with "no invented opinions". Self-help's default is the author as `coach`, adapting advice to the reader. Poetry gives the poet `conversation`; science gives the author `socratic`. Either S2 is narrower than intended or these need a decision record. Finding, M.
- **A34. True crime "then and now".** Model-memory notes on the legal status of named, possibly living people, with sources forbidden by CK-3. I would not ship this. Finding, H.
- **A35. C2 and C5 contradict.** C5 bans copyrighted titles in docs; C2 and the README name one as the allowed example. State the exception in C5. Finding, H; trivial.

### 3.3 Minor

- "R1" means both the first release and invariant R1. Rename one. H.
- Block ids include an "occurrence index", so inserting an identical earlier block (a separator, a refrain, "Yes.") shifts later ids. The quote selector covers it; note it. M.
- Two idempotency mechanisms for sending a turn (SRV-62 header, CONV-11 client turn id). H.
- The instance key location is still listed open in `ai-providers.md` §8 though settled in `architecture.md` §3. H.
- The public route list has three versions (`architecture.md` §8, SRV-70, WEB-I6). H.
- ViewData's boundary descriptor cannot express per-unit or whole (`explorer-views.md`). M.
- The people index lists entities "present"; the bounded layer admits them at `firstSeen`. M.
- Sentence timings cannot span blocks, but speech units can (AUD-5). M.
- A note's point is its earliest reference, which is wrong for a note referenced twice. L.
- Chapter and unit titles are declared public (WEB-21). Titles can spoil; a "hide chapter titles ahead" preference is cheap. Opinion, M.

### 3.4 Testability

Most invariants are testable as written, and the property tests in QA-14 are well designed. Exceptions:

| Invariant | Problem |
|---|---|
| B2 | Its "dwelt page counts as read" clause has no mechanism (A2) |
| B11 | Testable, but narrower than its title: it tests terms, not reveals |
| G1 ("supports the claim"), G5, S1 to S5 | Judged only. Acceptable, but call them judged invariants with thresholds, not rules that "always hold" |
| S4 | No mechanism to test (A29) |
| P6 | The egress test covers only the no-provider case |
| `product.md` "How we will know it works", item 1 | "Uses a voice at least once per sitting" cannot be measured with no telemetry. Use the owner's own instance or drop it |

Acceptance criteria are concrete in boundary, ingestion, sync, library and evals. They are vague in `ai-providers.md` ("conservative", "a multiple of its estimate"), `server-and-admin.md` (rate limits without numbers) and `web-app.md` ("mid-range phone", "clear message").

### 3.5 The data model and coordinate system

**It will hold.** Opinion, H. Block id plus UTF-16 offset in normalised text is the right unit for the web engine and Swift, and it extends cleanly to verse lines, speeches and audio timings. Conditions:

1. Fix stamp storage and rounding (A1, A5).
2. Record the normalisation rules version in the content version. A Unicode or whitespace-rule change silently shifts offsets.
3. Derive ids from the source, not the instance. LD1 hashes the book id into section ids, so two instances importing the same file get different block ids and content versions (see idea 6 in section 5).
4. PDF is the weak format. Headers, columns, hyphenation and footnotes make unstable blocks. Treat it as best effort and out of R1.
5. Known strains from the later genres: split verse lines across speakers, act and scene numbering, knowledge that lives in footnotes (apparatus is not extracted), figures as evidence (caption text only), mathematics.

### 3.6 Over-specification

Opinion, H unless noted. These would slow building or lock design early:

- **Ingestion job protocol in the slice**: leases with fencing, a worker protocol, plan, approve and pinned bindings. Build a job table with resume first; add the worker when someone needs it.
- **Budgets**: reserve-and-settle, three periods, two units, fallback chains, a 20-field model catalogue. One instance budget and one binding per role covers R1.
- **The dwell rule** (SYNC-23): 15 percent of expected time at the reader's pace, with tolerance. It is a heuristic on the critical path, and its failure mode is "the voice does not know what I just read". Start with "consecutive page turns advance; jumps prompt".
- **Sync conflict handling**: client-side merge written twice (Swift and TypeScript) with an "alternates" UI, for a household where two offline edits of one note are rare.
- **Multi-account, multi-instance Apple app with shared book bytes** (APP-3, APP-19, SYNC-34). Keep the owner in every key; ship one active account.
- **Explorer view framework** with semver, back-compatibility and a third-party read API, for two R1 cards.
- **Conversation**: ensembles, variants and stream resumption specified in the R1 spec.
- **Character horizon by extracted `knownBy`** with five modes plus a `character-state` snapshot, required in R1 (FIC-4). It is the most ambitious extraction in the pack. With a strict horizon, a missed entry makes a character ignorant of what it witnessed. For R1, use presence in the scene (deterministic) plus `common` facts. M.
- **Strict cassette keys as a gate from M06** (QA decision 2). Every prompt change then needs a paid, manual re-record while prompts are still changing daily. Gate on deterministic suites and context snapshots until M15.
- **Spec length and open decisions.** About 115 "open, with recommendations" items. Adopt the recommendations in one record before M00 so sessions do not re-argue them.

## 4. Part B: direction and mistakes

All opinions.

### 4.1 The bet and the audience

- **Who will run this.** People who already self-host a library or media server and hold an API key or a GPU. That is a real but small and technical group. Household members benefit second-hand. H.
- **The mismatch.** Native apps, sync and offline are roughly 40 percent of the R1 effort. They serve the reading experience you want yourself, which is a legitimate reason. They are not what will make the first hundred self-hosters try it. Those people need `docker run`, a good web reader and one moment of "that is new". M.
- **An unstated pivot.** The old vision's primary candidate user was a student with assigned reading, and the direction discussion proposed a school pilot. The rebuild's first user is a self-hosting household. That may be right, but `product.md` should say it is a change and why. H.
- **Self-hosting plus App Store** works; other self-hosted projects ship clients this way. It commits you to an Apple developer account, a permanently running demo instance for review, and the release cadence of three platforms.

### 4.2 The competition

- Position-limited Q&A is now a commodity. Agreed with the pack. H.
- **Voices are the hook, not the moat.** Character chat demos well. Whether readers return to it is the original tracer-bullet question, and the pack cites no retention evidence from the beta. M.
- **The durable differentiators** are, in order: your own books on your own server with your own keys; the idea notebook for nonfiction; open, exportable book data. None of the commercial readers will offer these. M.
- **Nine genres are not a differentiator at launch.** Two done well are. H.
- **A sharper pitch**: "the private reading companion for the books you own". Lead with ownership and privacy, then voices.

### 4.3 Scope of R1

It is too much. I would cut the public R1 to this:

| Keep | Defer to R1.x | Cut from R1 |
|---|---|---|
| EPUB and TXT import | Generated narration with forced alignment | Text-PDF import |
| Web reader; iPhone and iPad reader with offline | Mac-specific windows, menus, toolbars | OIDC |
| Highlights, notes, bookmarks, export | Passkeys (keep the web sign-in flow they need) | Remote worker |
| Fiction: character and book voices, "who is this?", recap | Compare two books | Book packages |
| Philosophy: author and book voices, steelman, Socratic | Practice cards, AI drafts | Standard Ebooks importer |
| Series and author collections with scoped voices | Narrator voice, character index | Multi-account on one device |
| Idea cards | Cross-book identity suggestions | Ensemble model |
| Backups, one budget, cost estimates | Per-unit policy (poetry needs it, R1 does not) | Generated-items store |
| System read-aloud (idea 1, section 5) | | |

**Ship sooner, in three steps.** M.
1. **Alpha (public, web only)**: server, EPUB, reader, bounded book voice and character voice, annotations. About 12 to 15 sessions.
2. **Beta**: iPhone and iPad reader with sync and offline on TestFlight; philosophy; collections.
3. **R1**: notebook, hardening, App Store.

Public feedback on the alpha is worth more than any of the cut features.

**Pull forward**: backups (needed from M01), export, and the eval harness as its own milestone before M06.

### 4.4 The genre model

- **Right at the data level.** Namespaced kinds, stamps on everything, three policies, identity plus stance. Keep all of it. H.
- **Too early as a framework.** A ten-part contract, registries with versions and an extension mechanism, written before two facets exist. A9 shows the contract already failing its own promise on paper. Build `narrative` and `ideas` as plain modules behind a thin registry; extract the contract when the third genre is built. H.
- **Did designing nine genres pay?** Partly. It produced a useful list of what the R1 foundation must carry: block types for verse and scripts, `realPerson`, `provenance`, `scope`, `storyTime`, hooks for horizons. That list is worth having. The seven 4,000-word profiles are not worth maintaining as normative text. Mark them "design sketch, revised at its milestone". M.
- **Real size of the later genres** (delegated assessment, which I find plausible): true crime, science without the outside layer and self-help without check-ins are near configuration. History, drama and self-help check-ins are new product areas.

### 4.5 AI risks

- **Cost.** `fiction.md` estimates 1.0 to 1.5 million input and 0.3 to 0.5 million output tokens per 100,000 words, before support verification. That is roughly one unit of currency per novel on a budget model and around ten on a mid-tier one; check current prices. A 200-book household library is real money. Put a per-novel figure in `product.md` and restore the old vision's per-session cost target. M.
- **Model memory.** See A4. For famous books it is the main leak path and it is only partly controllable. Say so.
- **Small local models.** Chat on a good local model is plausible. Extraction with the `narrative` schema (scenes, events, relationship states, who-knows-what) and the inline citation and quotation markup in streamed chat (CONV-D2) are both doubtful on small models. Spike both on a local model in the slice. "Verified configurations" (QA-34) is the right honesty device; expect the verified list to be short. M.
- **Evals.** Strong design, heavy to run alone: a 100-item gold set with two labellers, paid live baselines, re-recording. Start with 30 gold items, one labeller, the synthetic story and one famous fixture. M.

### 4.6 Practical risks

- **Maintenance.** One person, a server, a web app, three native targets, an engine and an eval programme. Every cut in 4.3 is also a maintenance cut. H.
- **CLA.** It deters contributors and its one purpose is hypothetical. Use a DCO now. If a school licence ever matters, a licence-grant CLA to a named entity can be added then for new contributions. M.
- **AI-written code.** Whether purely machine-generated code is copyrightable is unsettled. That weakens both AGPL enforcement and relicensing. Record human review per change; take advice before selling a licence. M.
- **App Store.** Workable. Plan for the demo instance, in-app account deletion (already specified), and the disclosure and consent screen for sending text to third-party AI (APP-36 covers the notice).
- **Legal exposure.** The project ships no content, which is the right posture. The exposed features are real-person voices and true crime. Keep both off by default and late.
- **The name.** "Lore" is a crowded word in software and AI products. I did not run a search. Do it before M00, not at M18: the name goes into the repository, bundle id, URL schemes (`lore-book://`), config file and package names. L on the outcome, H on the timing.

### 4.7 Your decisions

| Decision | View |
|---|---|
| D01 philosophy as second genre | Keep. Good choice |
| D02 open boundary for nonfiction | Keep |
| D03 min(position, frontier) | Keep the rule. Fix the visible page (A2); add "move my frontier back to here" (A16) |
| D04 real-person voices | Keep. Reconcile the profile stances (A33). Add an instance-level default for living authors: per-book enabling will make "ask the author" third-person for nearly every in-copyright book |
| D05 licence | Keep AGPL and MPL. **Revisit the CLA** |
| D06 canonical format, disclosure | Keep. The best decision in the pack |
| D07 English first | Keep, but "language-neutral" is not yet true: the bundled embedding model is English-only and the term index assumes word boundaries. Make the embedding space and tokeniser per-language now (section 6) |
| D08 sign-in | Keep local accounts. **Defer OIDC.** Add a username (A7) |
| D09 architecture | Keep the server and the engine-in-a-web-view. **Revisit "native first" as an order of work**: web alpha first |
| D10 importers in R1 | **Revisit.** One importer (Gutenberg, done carefully) or none. Upload already works |
| D12, D15 | Keep the model; build it concretely first (4.4) |
| D13 engine spike | Keep. Do it early; it is the highest technical risk in the reader |
| D14 progressive generation | Keep. Accept the cost and publish it |
| D16 web online-only | Keep |

## 5. Part C: what is missing

### 5.1 Ranked ideas

Value H, M, L. Effort S, M, L. Ranked by value for effort, with expensive-to-retrofit items flagged.

| # | Idea | Value | Effort | Fits | Retrofit | Recommendation |
|---|---|---|---|---|---|---|
| 1 | **System read-aloud.** Use the operating system's speech voices with word callbacks for read-along. Free, offline, no generation, no licences. Generated narration becomes an upgrade | H | S–M | audio, apple-apps, web-app | cheap | R1, in place of generated narration |
| 2 | **Reading passes.** A re-read is a new pass with its own frontier; old conversations stay attached to the pass they were made in | H | M | data-model §6, sync, boundary | **expensive** | Design now, expose soon after R1 |
| 3 | **Reading session log.** Append-only record of sessions (book, start, end, span, device). Powers stats, time left, "finished on", streak-free habits. History cannot be backfilled | M | S | sync-and-offline | **expensive** (data is lost) | Capture in R1; show later |
| 4 | **"Where was I?"** On opening a book after some days, offer the bounded recap | H | S | fiction (recap), web-app, apple-apps | cheap | R1 |
| 5 | **Sealed questions and predictions.** Save a question or a guess to be answered when you reach a chosen point or finish. True crime's "theory" card generalised | H | S | annotations-and-notebook | cheap | Soon after R1 |
| 6 | **Shared knowledge packs for public-domain books.** If content ids depend only on the source file, an extraction done once can be shared between instances. Removes the cost barrier for classics | H | M | library-and-import (packages), ingestion | **expensive** (id derivation) | Fix ids now; build later |
| 7 | **Per-user shelves.** Book access by shelf, not only `library` or `private`. Needed for children and for "not for the kids" books | H | M | data-model §3, server-and-admin | **expensive** | Design now; R1 if children will use it |
| 8 | **Work identity above editions.** A `workId` linking editions and translations of one work: carry notes across, compare translations, parallel text | M | S now | data-model §3, library | **expensive** | Add the field now |
| 9 | **Shared highlights in the household.** An `audience` on annotations; "your partner highlighted this" | M | M | annotations, sync | **expensive** (feed is per owner) | Reserve the field and feed shape now; build later |
| 10 | **Explain this word or reference.** Bounded, one tap, from selection; system dictionary first, book-aware gloss second | H | S | reading-engine, conversation (tutor) | cheap | R1 (system lookup), soon after (gloss) |
| 11 | **Import highlights from other readers.** Quote selectors make matching easy | M | S | annotations-and-notebook | cheap | Soon after R1 |
| 12 | **Daily review of your own highlights and idea cards.** A few resurfaced each day, no streaks | M | S | annotations-and-notebook | cheap | Soon after R1 |
| 13 | **Notes folder export.** Write Markdown to a watched folder for note-taking tools | M | S | annotations (export) | cheap | Soon after R1 |
| 14 | **Demo book in the app.** One bundled public-domain book readable with no server. Helps App Review and first impressions | M | S | apple-apps | cheap | R1 |
| 15 | **Hide chapter titles ahead.** A reading preference | M | S | reading-engine | cheap | R1 |
| 16 | **Move my frontier back to here.** See A16 | M | S | sync-and-offline | cheap | R1 |
| 17 | **Quiz me on what I have read.** A tutor stance parameter; in the old vision | M | S | conversation | cheap | Soon after R1 |
| 18 | **Vocabulary list** for language learners: looked-up words as cards with their sentence | M | S | annotations (card kind) | cheap | Later |
| 19 | **Reading together.** Two readers, a shared thread grounded to the lower of their boundaries | M | L | boundary, conversation | medium (see 6.1) | Later |
| 20 | **What next in my library.** Suggestions from your own shelves and notes; no external catalogue | M | M | library | cheap | Later |
| 21 | **Share a quote** as text or an image card | L | S | apple-apps, web-app | cheap | Later |
| 22 | **OPDS feed and position sync with other readers** | M | M | library, sync | cheap | Later (already listed) |
| 23 | **Personal API tokens and webhooks** | M | M | server-and-admin | cheap | Later |
| 24 | **Teacher question lists and hot seat** | M | M | conversation | medium | Later, with any school work |
| 25 | **Web article import** | L | M | library | cheap | Skip; it pulls toward a read-later tool |

### 5.2 Expensive to retrofit: what to change in the foundation now

| Idea | Foundation change |
|---|---|
| 2 Reading passes | `ReadingState` gains a `passId`; boundary stamps on turns and saved cards record it; "reset progress" starts a new pass instead of destroying the frontier (replaces SYNC-25's reset) |
| 3 Session log | New synced, append-only `ReadingSession` record; the engine already reports the facts |
| 6 Knowledge packs | Section and block ids derive from the source hash and source reference, not the book id (LD1); a package identifies its content by content version alone |
| 7 Shelves | Book visibility becomes `library`, `private` or a set of shelves; users have shelf access; every book read checks it. P2's test already covers the route layer |
| 8 Work identity | Optional `workId` on Book; collections and identity links may key on it |
| 9 Shared highlights | An `audience` field on Annotation (only `private` in R1); the change feed defined as "records visible to me", not "records I own" |
| A5 Stamps | Stamps stored as locators |
| Languages | Embedding space chosen by book language; term-index normaliser and quotation detector are per-language plug-ins; `lang` drives all three |

### 5.3 Dropped or deferred from the original vision

| Original idea | In the rebuild | Stated clearly? | My view |
|---|---|---|---|
| Students with assigned reading as first user; school pilot | "Later: teachers"; classroom management is a non-goal | No. The change of first user is silent | Fine to defer. Say so, and keep `supervised` and shelves cheap to add |
| Parents with young readers | Absent | No | Shelves (idea 7) keep the door open |
| Business model, funding options | Absent, except the CLA's "schools later" | No | Add a paragraph: this is a maintained public project; hosting or licences are undecided |
| Book discovery and recommendations | Absent; not in non-goals | No | Agree to drop. Idea 20 is the cheap version |
| Translation, modernising, difficulty adaptation | Absent; D07 covers languages only | No | Agree to drop from R1. Add to "later" explicitly; `workId` is what it would need |
| Generated images, video, music | Non-goal | Yes | Agree |
| Creative continuation | Later, opt-in | Yes | Agree |
| Reading familiar (guide to the app and the book) | Absent | No | Agree to drop; the book voice in a tutor stance covers the useful half |
| Study tools: explain so far, quiz me | Only "explain at my level" in science, later | Partly | Cheap; idea 17 |
| Distinct character voices in audio; interrupt narration | After R1 | Yes | Agree |
| Reader knowledge graph | Commonplace book, later | Yes | Agree; the right small form |
| Cost per session target | Absent | No | Restore as a number |

## 6. Part D: readiness

### 6.1 Verdict

**Ready with changes.** The foundation documents are coherent, the invariants are mostly right, and the hardest design problem (the boundary) has the right architecture. Nothing requires a restart. But I would not hand M00 to a session until the items in 6.2 are done, because items 1 to 5 change shapes that M02 to M06 will freeze, and item 6 decides what gets built at all.

### 6.2 Must fix before starting M00

1. **Remap direction.** `library-and-import.md` LIB-45, LIB-I5, §6.4; `conversation.md` §7. Reader points round down; knowledge and boundary stamps round up or invalidate. (A1)
2. **The visible page.** `glossary.md` (Position), `invariants.md` B1 and B2, BND-1, BND-2, SYNC-23, `reading-engine.md` §6.3. Define the reader point as the end of the visible range when reading at the frontier. (A2)
3. **Stamps as locators; one rule for knowledge across content versions.** `data-model.md` §5, LIB §6.4, ING-44, ING-O1, BND-15. (A5)
4. **Intra-section hindsight.** ING-25, ING-34. (A3)
5. **The honest spoiler promise, and an owner for reveal-pair screening.** `product.md`, B11, `boundary-and-context.md` §4.4 and §11, FIC-9. (A4)
6. **Re-plan the roadmap.** `roadmap.md`. Thinner slice; correct dependencies; an eval-harness milestone; backups early; one session per milestone; tag each spec requirement with its milestone or with "R1" or "later"; one fixture list. (A6)
7. **Cut R1** to the table in 4.3, or decide explicitly not to. `product.md`, `roadmap.md`.
8. **A sign-in identifier.** `data-model.md` §10, `server-and-admin.md`. (A7)
9. **Settle the foundation shapes the genres already use**: entity payload, one `knownBy` entry shape, `storyTime`, open unit and identity kinds, whether output checks may call a model. `data-model.md`, `genres/README.md`. (A9)
10. **Adopt the open recommendations in one record**, at least those blocking M00 to M05: fixtures and the author-works split (PO-1), test runner, scenario format, web framework, password hash, who may add books (LO1), apparatus knowledge (OD-5), minimum OS, embedding model, ING-O1, ING-O2, FIC-D1, D4, D5, D7.
11. **Licence plan.** `decisions/D05`, `audio.md`, QA-42: choose DCO or CLA and name the grantee; fix the CI gate's scope and allowlist; name a GPL-free speech path or adopt idea 1; drop or redesign the Standard Ebooks adapter. (A8)
12. **Run the name search.**

Items 10 and 12 are an afternoon each. Items 1 to 5, 8 and 9 are edits of a few paragraphs; wording is in `proposed-edits.md`. Item 6 is the real work.

### 6.3 Decide now because it is expensive later

| Topic | Recommendation |
|---|---|
| Coordinate system | Keep. Store stamps as locators; version the normalisation rules |
| Content ids | Make them independent of the instance |
| Reading passes and session log | Add both records now |
| Book access model | Shelves, even if R1 exposes only `library` and `private` |
| Work identity | Add `workId` |
| Annotation audience and feed shape | Reserve now |
| Boundary for more than one reader | Let `resolve` accept a set of users and take the lowest boundary; costs nothing now and is the whole of "reading together" |
| Multi-language | Per-language embedding space, tokeniser and quotation rules as plug-ins; English is the only one shipped |
| Children | `supervised` role is reserved; add shelves and a per-user provider restriction (some providers exclude minors) |
| Licence and CLA | AGPL and MPL; DCO unless there is a concrete buyer |
| The name | Search now |
| Sync semantics | Keep revisions and compare-and-swap. Simplify conflicts before writing two client engines |
| Multi-instance in the apps | Keep instance and owner in every local key; defer the UI |
| Export format | Version the canonical text and knowledge schema from the first release; it is the "open data" promise |
| Entity and fact shapes | Settle A9 before M05 freezes the tables |

### 6.4 Questions for you

1. **Who is the first release for?** If it is you and the beta household, native-first is right and the public can wait. If it is other self-hosters, a web alpha should come first. Which?
2. **Is generated narration a must for you in R1**, or would system read-aloud with word highlighting do until R1.x?
3. **Who would hold the rights under a CLA**: you personally or a legal entity? And do you actually intend to sell a non-AGPL licence? If not, I recommend a DCO.
4. **Will you accept an honest spoiler statement** ("Lore never gives the model what you have not read; a model may still remember a famous book, and Lore screens for that but cannot guarantee it") in place of the absolute one?
5. **Will children use the household instance within a year?** It decides whether shelves and supervised accounts are R1.
6. **Do you want books in another language within a year?** It decides how much of "language-neutral" is built now.
7. **If the name search comes back crowded, will you rename now?**
8. **How many building sessions a week, and what budget for live evals and extraction?** At 40 to 45 sessions, R1 is a function of that number.

## Appendix: what I read

**Read in full by me**
- `spec/README.md`, `spec/PROGRESS.md`, `spec/roadmap.md`
- `spec/foundation/`: all five documents
- `spec/genres/README.md`, `fiction.md`, `philosophy-and-essays.md`
- `spec/research/genres.md`, `checkpoint.md`
- `spec/decisions/`: README and D01 to D16
- `spec/areas/`: `boundary-and-context`, `conversation`, `ingestion`, `library-and-import`, `reading-engine`, `sync-and-offline`, `apple-apps`, `annotations-and-notebook`, `quality-and-evals`
- Old repository: `docs/product/VISION.md`, `docs/product/direction-discussion.md`

**Skimmed by me**
- Old repository: `docs/product/product-waves.md` (first two thirds in full, the rest by headings); `docs/CURRENT_STATUS.md` (first third); `docs/ideas/` (front-matter summaries of all ten files only)
- The pack, by targeted search, for the items in section 5.3

**Not read by me**
- `spec/research/`: the eleven audits, eight landscape scans, `WRITER-BRIEF.md`, `mechanical-checks.md`
- The area specs and genre profiles listed under "Delegated"

**Delegated to subagents** (reading and cross-checking; they reported findings with references, and I chose what to include and how to weigh it)

| Task | What it read | Used in |
|---|---|---|
| Cross-check of `ai-providers`, `server-and-admin`, `web-app` against the foundation | those three in full, foundation in full | A7, A12, A21 to A26, A31, parts of 3.3 and 3.6 |
| Cross-check of `audio` and `explorer-views`, with leak-path construction | those two, foundation and the boundary spec in full | A11, A14 to A16, A19, A27, A28 |
| Conformance of the seven later genre profiles to the facet contract | the seven profiles, the contract, foundation, D02, D04, D12, D15 | A9, A13, A33, A34, section 4.4 |
| Roadmap traceability | roadmap, README, architecture in full; milestone, decision and acceptance sections of every spec | A6, item 10 of 6.2 |
| Licence and dependency inventory, with web lookups for four items | D05, D09, D10, D13, architecture; the pack by search | A8, A32, parts of 4.6 |

Findings I verified against the text myself: A1 to A5, A10, A17, A18, A25, A29, A30, A35, and the roadmap dependency and fixture mismatches in A6. Findings I took from a delegated report without re-reading the source spec in full: A7, A9, A11 to A16, A19 to A24, A26 to A28, A31 to A34 and A8. The live licence lookups were made by the subagent; I did not repeat them. The opinions in sections 4 to 6 are mine.

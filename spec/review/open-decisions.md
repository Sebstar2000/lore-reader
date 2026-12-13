# Open decisions

Every decision still waiting on the owner, in one place. Updated twice on 2026-12-13: after the first answers (part A) and after the answers on the held items (part B). Each item gives the question, the options, and a recommendation. Most recommendations come from the spec that raised the question; where the independent review ([fable-review.md](fable-review.md)) or today's answers change the picture, the **Notes** column says so.

**How to answer.** Reply with the item id and "agree", an option letter, or a note. "Agree with everything in a section except X" works too. Answers become decision records or edits to the spec that raised the item.

**When it is needed.** Each item in part D is tagged:
- **Early**: needed before or during the first milestones (server, import, reader, first bounded answer). The review's list of "adopt before M00" items is all tagged Early.
- **R1**: needed before Release 1 but not at the start.
- **Genre**: needed at that genre's milestone, after Release 1.
- **Later**: after Release 1.

## What still waits on you, in short

1. **Part B2: defaults applied without an explicit answer**: please confirm or change (Release 1 cuts taken from the review, passkeys kept, accused people still off by default, the activity log's privacy notice).
2. **Part B3: new ideas you did not mention** (demo book, vocabulary list, what-next suggestions, share a quote, personal API tokens, teacher lists, web article import).
3. **Part C items still open**: mostly mechanical; "apply all mechanical" settles most of them.
4. **Part D**: the pack's open decisions. The **Early** ones matter first (needed by M00 to M14).
5. **Part E**: questions raised by the changes, mostly for the supervised-accounts milestone (M27).

## Contents

- [Part A: settled today](#part-a-settled-today) (for reference; no action)
- [Part B: the held items, answered](#part-b-the-held-items-answered) (what your second answers settled, defaults to confirm, ideas not yet answered)
- [Part C: review findings not yet applied](#part-c-review-findings-not-yet-applied) (45 items; 14 settled by the second answers)
- [Part D: the pack's open decisions](#part-d-the-packs-open-decisions) (about 115 items, by area and genre)
- [Part E: new questions raised by today's changes](#part-e-new-questions-raised-by-todays-changes) (11 items; E8 settled)

---

## Part A: settled today

Your answers, recorded as decision records, and the review's blocking spec fixes. No action needed; listed so you can check them.

| Item | Where it is now | What changed |
|---|---|---|
| First audience; web first; name kept | [D17](../decisions/D17-first-audience-and-order-of-work.md), `product.md`, D09 amendment, roadmap banner | Beta household on a self-hosted machine; Apple apps once web runs |
| Read-aloud first | [D18](../decisions/D18-read-aloud-first.md), `audio.md` §4.0 (AUD-40 to AUD-46), `architecture.md` §7, WEB-39, APP-38a | Device voices with word highlighting; generated narration later; no GPL or non-commercial speech components bundled |
| Honest spoiler promise | [D19](../decisions/D19-honest-spoiler-promise.md), `product.md`, B11, BND-29a, BND-29b, FIC-6, FIC-9 (now MUST), FIC-D7 | Reveal-pair screening owned by the boundary spec and in R1; `wellKnown` flag on books |
| Shelves and supervised readers | [D20](../decisions/D20-shelves-and-supervised-readers.md), data model §3 and §10, P2, SRV-33, SRV-37, LIB-36, AI-37 | Personal shelf plus library for everyone; shared shelves; supervised role, guardians and provider restriction in the schema from the start |
| English only for now | D07 amendment | English-specific parts listed honestly; no plug-in work now |
| CLA kept, grantee named | D05 amendment | Grantee is the copyright holder (the owner today, possibly the owner's company later) |
| Extraction cost target | [D21](../decisions/D21-extraction-cost-target.md), `product.md` | About $1 to $2 per novel on low-cost models |
| A1 Remap direction | LIB-45, LIB-I5, §6.4, `conversation.md` §7, QA-20 | Reader points round down; knowledge and turn stamps round up or go unresolved |
| A2 The visible page | Glossary (Position, Reader point), B1, B2, BND-1, BND-2, SYNC-23, `reading-engine.md` §6.3, D-ENG-3, D03 amendment, QA-14 | Reader point = end of the visible range, capped at frontier plus tolerance; `furthest` = max(frontier, reader point) |
| A5 Stamps as locators | Data model §1 and §2, LIB-41, LD3, §6.4, ING-44, ING-O1, BND-15 | Knowledge on unchanged blocks carries forward; structure-only changes keep knowledge; normalisation version in the content version |
| A3 Intra-section hindsight | ING-25 (terms, support), ING-34, QA-20a | No exemption for terms elsewhere in the step's input; verifier sees only cited text and what precedes it |
| A7 Sign-in username | Data model §10, SRV-18, SRV-20, SRV-25, server data sketch, D08 amendment | Username for password sign-in; email unique when present, verified claims only for OIDC |
| A9 Foundation shapes for genres | Data model §5 and §8, `genres/README.md`, HIS-5 and TC-4 notes, POE-9 | Entity `payload`; one `knownBy` shape; `common`; `storyTime` record; open kind sets; horizon hook; `hindsight` pass kind defined; output checks may escalate to one judge call; reader corrections are user data |
| A14 Pause-and-ask position | AUD-39 | Listening position is used as the visible range |
| A15 Listening without timings | SYNC-27, AUD-35, AUD-44 | Frontier advances per block when no word timings exist |
| Pack items closed by the above | ING-O1, FIC-D7, BIO-D6 (adopted in the data model), audio A4 default TTS (replaced by D18) | |

---

## Part B: the held items, answered

### B1. Settled by your second answers (applied)

| Item | Your answer | Where it is now |
|---|---|---|
| Roadmap re-plan (review A6) | Web first, about one session per milestone; alpha, then household beta, then Apple; requirements tagged with milestones | [roadmap.md](../roadmap.md) rewritten (M00 to M36 to Release 1; M37 to M51 after); a "Milestones" section at the end of every area spec and both R1 genre profiles; [D24](../decisions/D24-release-1-scope-and-stages.md) |
| Release 1 scope and stages (review 4.3) | Alpha: server, EPUB import, web reader, book and character voices, highlights and notes | `product.md` "Release 1, in three stages"; D24 |
| Reveal-pair screening (C, A4) | No live model call in R1; judge in evals, periodically or manually | BND-29a, QA-20b, FIC-D7, D19, genres README (output checks) |
| Who knows what (C42) | Keep model extraction on long-context models; simplify later if needed | FIC-4 (C42 not applied) |
| Frontier (C37, C8, A16) | In-order page turns advance; jumps ask first; "move my progress back to here" | SYNC-23, SYNC-24, SYNC-25 |
| Backups | Build early | M01 (backup before every migration, scheduled backups, restore) |
| Evals (C43, C44, QO6) | Your handcrafted cases plus a prompt-tuning environment; deterministic tests gate, not paid re-records | QA-30, QA-35, QA-40a, QA decision 2; M11 |
| Sign-in | Local accounts by username or email, secure; Google sign-in optional later | SRV-20, SRV-25, data model §10, D08 amendment 2 |
| Books (LO1, C2, C3, D10) | Upload open to all users; importers for Gutenberg and other free sources | LIB-37, LIB-57, D10 amendment; M20 |
| Real-person voices (A33, B7) | Loosen: immersive, grounded in the book, says it is an AI simulation when asked | [D22](../decisions/D22-real-person-voices-loosened.md), S2, CONV-35, SRV-44, PHIL-7 |
| True crime "then and now" (A34, B8) | Drop for now | `true-crime.md` story 5, TC-6, acceptance 5 |
| Reading passes (idea 2) | Design in now | Data model §6 (ReadingPass, `passId`), SYNC-25, SYNC-25a, boundary stamps |
| Session log (idea 3) | Yes, as an activity log for admins | ReadingSession, SYNC-25b, SRV-39a, SRV-39, SRV-I9, P1 |
| Content ids (idea 6, LIB-O5) | Independent of the instance, using standard identifiers where available | LD1 amended, LIB-28a, data model §1 and §3 |
| Work id (idea 8) | Light setup only | Optional `workId` (LIB-28a, data model §3) |
| Annotation visibility (idea 9) | Private first; later household or class sharing with an allow list | `audience` on Annotation (data model §6) |
| Group boundary (idea 19, 6.3) | Not now | Not added; listed after Release 1 |
| R1 extras (ideas 4, 10, 15; C33) | "Where was I?", explain a word or reference, hide unreached chapter titles | WEB-58, WEB-59, CONV-47, WEB-21 |
| Later extras (ideas 5, 11, 12, 13, 17) | Sealed predictions, quiz me, resurfacing, highlight import, Markdown export | Roadmap M49; `product.md` "After Release 1" |
| Genre model (B6, review 4.4) | Plain modules with some shared abstraction; formal contract at the third genre | [D23](../decisions/D23-genres-as-plain-modules.md), genres README |

### B2. Defaults applied where your answers were silent: please confirm or change

| Id | Default applied | Why | Where |
|---|---|---|---|
| B2-1 | After Release 1: text PDF import, the remote worker, book packages, compare two books, practice cards, AI drafts, ensembles, the generated-items store, cross-book identity suggestions, the explorer view framework (two cards built directly) | The review's cut table; nothing in your answers needed them in R1 | D24; milestone tables |
| B2-2 | One account per device in the Apple apps (multi-account later) | Review C39 | D24; APP-3 after Release 1 |
| B2-3 | Passkeys kept in Release 1, in the household beta (M28) | The existing spec; "secure" sign-in | D08 amendment 2 |
| B2-4 | Mac app kept in Release 1, after iPhone and iPad (M35) | The existing product definition | Roadmap |
| B2-5 | Real-person safety floor kept: never victims or living private people; accused or convicted people off by default, admin-enabled per book; perpetrators under S3 | "Loosen" was read as loosening the stance and the first-person rule, not the safety floor | D22, S2 |
| B2-6 | Living authors and living public figures on by default, switchable instance-wide and per book | Follows "loosen"; the review suggested an instance-level default | D22, SRV-44 |
| B2-7 | The activity log shows reading sessions and conversation metadata (never content) to admins, tells every user so, and can be switched off | Your "activity log for admins (books added, pages read, conversations)" crosses the earlier "admins manage but do not read" rule; metadata only keeps text private | SRV-39a, P1 |
| B2-8 | One OpenAI-compatible adapter first, native adapters only if needed; one instance budget with a hard stop first, full budgets with the admin pages | Review C36 and AI-3, sequenced rather than cut | M10, M28 |
| B2-9 | Supervised accounts in the household beta (M27), before the Apple apps | "Near future" and children within the year | Roadmap |
| B2-10 | Uploads by supervised users go to their own shelf, only if a guardian allows | Combines "upload open to all" with D20 | LIB-37, E3 |

### B3. Ideas from the review you did not mention

| Idea | Review's recommendation | Options |
|---|---|---|
| 14 Demo book in the app (readable with no server; helps App Review) | Release 1 | adopt for M36 / later / drop |
| 18 Vocabulary list from looked-up words | Later | later / drop |
| 20 What next in my library (from your own shelves and notes) | Later | later / drop |
| 21 Share a quote as text or an image card | Later | later / drop |
| 22 OPDS feed and position sync with other readers | Later (already listed) | later / drop |
| 23 Personal API tokens and webhooks | Later | later / drop |
| 24 Teacher question lists and hot seat | Later, with any school work | later / drop |
| 25 Web article import | Skip | skip / later |
| 6.3 Versioned export format from the first release (the open-data promise) | Decide now | adopt / later |
| 6.3 Instance and owner in every local key in the apps | Decide now | adopt (cheap) / later |

## Part C: review findings not yet applied

**Settled by the second answers:** C2 and C3 (Gutenberg importer done carefully; other sources within their terms), C8 (move my progress back), C33 (hide unreached titles), C35 (no remote worker in R1, default B2-1), C37 (in-order page turns), C39, C40 and C41 (defaults B2-1, B2-2), C42 (**not** applied: model-extracted who-knows-what stays), C43 and C44 (deterministic gate, handcrafted cases). C36 is sequenced (B2-8). The rest below are still open.

Findings the review marked "should fix" or "minor" that today's answers did not settle. Most are mechanical: the recommendation is to apply the review's proposed wording ([proposed-edits.md](proposed-edits.md)). Say "apply all mechanical" to accept the ones marked **M**.

| Id | Finding | Options | Recommendation |
|---|---|---|---|
| C1 (A8) | Licence plan: CI licence gate omits `views/` and `apple/`, lacks common permissive licences (0BSD, Unlicense, Zlib, BlueOak, CC-BY-4.0 data), checks metadata only, and nothing stops MPL code importing AGPL code | apply / defer | **M** Apply QA-42 edit: full scope, wider allowlist, manual review list for bundled binaries and models, MPL-imports-AGPL lint, blocking from the first milestone with a server |
| C2 (A8) | Standard Ebooks feeds and bulk downloads are restricted to patrons and approved projects | (a) drop the adapter; (b) keep it for patrons with their own credentials | (a) for Release 1 (also part of B2) |
| C3 (A8) | Project Gutenberg importer etiquette | apply / defer | **M** Use the offline catalogue and an official mirror; exclude works distributed by permission; identify the client per the source's robot policy |
| C4 (A10) | `searchText` interface row says "plus a count beyond the boundary"; BND-17 forbids the count | | **M** Fix the row to "text hits within the boundary" |
| C5 (A11) | Future-term screening of explorer view strings is a SHOULD (EXP-14) but tested as a MUST | | **M** Make EXP-14 a MUST |
| C6 (A12) | Admin entity and classification screens show a whole book's people and policy roles to admins who are also readers | (a) spoiler warning and click-to-reveal per book; (b) no change | **M** (a). Data model §5 now says roles are admin-readable through the admin module; the warning is not yet in SRV-44 and WEB-48 |
| C7 (A13) | Outside-knowledge notes (science, history, true crime) can reveal what a progressive book reveals later | (a) not generated or served under `progressive`; (b) served with a warning | (a) |
| C8 (A16) | No way to pull the frontier back (fell asleep with audio, a child paged ahead); only a full reset | (a) "I have only read up to here", the one case the frontier decreases; (b) reset only | (a). Same as idea 16; pairs with reading passes (B4) |
| C9 (A17) | The verbatim-quote check needs a whole-text search that reader-facing code may not do | | **M** Add `screenQuote(boundary, text)` to the boundary module returning `in-bounds`, `beyond` or `not-found`, no location |
| C10 (A18) | "Later matches are hidden" only when they exist tells you a name recurs | | **M** Show the line on every bounded search |
| C11 (A19) | After R1, timing-track speaker ids and multi-voice casts can reveal a disguised speaker | | **M** Speaker ids are knowledge, served through the bounded layer; unrevealed speakers voiced as narrator. Only matters with generated narration (D18) |
| C12 (A20) | Future-term hits logged with the term text | | **M** Log a term hash |
| C13 (A21) | `structured` bound to the `extract` role but called under `chat` | | **M** `structured` is an adapter capability usable under any role |
| C14 (A22) | Device sign-in contract differs between server and app specs; `redirect` has no allowlist | | **M** One contract; fixed allowlist of app schemes |
| C15 (A23) | Admins can download unencrypted backup archives with every user's data | (a) archives written to the backup location only, not downloadable; (b) downloadable but encrypted | **M** (a), with the setup guide saying file access reads them |
| C16 (A24) | Model catalogue is both instance config and admin-editable | | **M** Stored in the database, edited in admin pages, seeded from config |
| C17 (A25) | Two spellings of the same error codes and two withhold messages | | **M** One message (BND-27); `selection-outside-boundary`, `boundary-unavailable` |
| C18 (A26) | Traces "readable by admins" versus "metadata only" | | **M** Admins see metadata only; content to the turn's owner |
| C19 (A27) | `speak` and `align` signatures differ between audio and providers | | **M** Use the provider spec's; matters only with generated narration |
| C20 (A28) | "Who is this?" in the Apple apps in R1, but explorer views after R1 | (a) open the web card in a sheet; (b) move it after R1 | (a) |
| C21 (A29) | Crisis-language screen has no mechanism, so S4 is untestable | (a) deterministic phrase list per language, before any model call, with tests in `evals/safety/`; (b) classifier; (c) model call | (a) |
| C22 (A30) | "Launched with a Stoic collection" is undefined when the project ships no content | | **M** A setup-guide recipe: import a named list of public-domain works and make a `list` collection |
| C23 (A31) | How a worker's models and prices reach the server | (a) specify now; (b) defer with the worker | (b) if the remote worker is cut (B2) |
| C24 (A32) | Book packages carry source files and knowledge between instances | (a) move after R1; when specified, non-public-domain packages carry knowledge only, applied to a book the receiver holds | (a) |
| C25 (A35) | C5 bans copyrighted titles; C2 names the one allowed example | | **M** Add "the single exception is the example named in C2" to C5 |
| C26 (3.3) | "R1" means both the first release and invariant R1 | (a) rename the release "Release 1"; (b) rename invariant R1 to RL1 | (b): one id change instead of hundreds of text changes |
| C27 (3.3) | Two idempotency mechanisms for sending a turn (SRV-62 header and CONV-11 client turn id) | | **M** The client turn id only |
| C28 (3.3) | Instance key location still listed open in `ai-providers.md` §8 though settled in `architecture.md` §3 | | **M** Remove it from the open list (also D-AI-3 below) |
| C29 (3.3) | Three versions of the public route list | | **M** `architecture.md` §8 is the list; others refer to it |
| C30 (3.3) | ViewData's boundary descriptor cannot express per-unit or whole | | **M** Carry policy, mode, point or reached units, and whole |
| C31 (3.3) | People index says "present"; bounded layer admits entities at `firstSeen` | | **M** "Entities whose `firstSeen` is within the boundary" |
| C32 (3.3) | Sentence timings cannot span blocks, but speech units can | (a) allow spanning; (b) forbid units spanning blocks | (b), simpler; read-aloud (AUD-41) uses the same units |
| C33 (3.3, idea 15) | Chapter titles are public and can spoil | (a) a "hide chapter titles I have not reached" preference, default on for progressive books; (b) no change | (a) |
| C34 (3.4) | Judged invariants (G1, G5, S1 to S5) read as rules that always hold; some acceptance criteria are vague (provider "conservative", rate limits without numbers, "mid-range phone") | | **M** Mark judged invariants as judged with suites and thresholds; put numbers in the vague criteria at their milestone |

**Over-specification (review 3.6).** Each is a simplification for Release 1; the full design stays as "later". Several overlap with B2.

| Id | Simplify | Recommendation |
|---|---|---|
| C35 | Ingestion: leases, fencing and a worker protocol in the slice → a job table with resume, jobs in the server process one at a time | Simplify |
| C36 | Budgets: reserve-and-settle, three periods, two units, fallbacks, a 20-field catalogue → one instance budget a month, one binding per role, hard stop | Simplify |
| C37 | Dwell rule (SYNC-23) → "a page turn forward from a view at or before the frontier advances it; jumps prompt". Keep dwell as a refinement if page-flipping inflates the frontier | Simplify. Today's reader-point fix works with either |
| C38 | Sync conflicts: client merge in two languages with an alternates UI → last writer wins per field, losing text kept in history | Simplify (reverses ND3 and SD2, SD5 for R1) |
| C39 | Multi-account, multi-instance Apple apps → one active account; keep instance and owner in every local key | Simplify |
| C40 | Explorer view framework with semver and a third-party API → two cards built directly | Simplify |
| C41 | Ensembles, variants and stream resumption in the R1 conversation spec → move to an "after R1" appendix | Simplify |
| C42 | Character horizon from extracted `knownBy` with five modes (FIC-4) → presence in the scene plus `common` facts for R1 | Simplify (the horizon hook now supports either) |
| C43 | Strict cassette keys as a blocking gate from the first AI milestone → deterministic suites and context snapshots block until hardening; replayed judged suites block from then | Simplify |
| C44 | Gold set of 100 items with two labellers → about 30 items, one labeller, grow per genre | Simplify (changes QO6) |
| C45 | Spike citation and quotation markup (CONV-D2) on a small local model in the slice; fall back to post-hoc citation matching if it fails | Adopt |

---

## Part D: the pack's open decisions

**Settled by the second answers:** LO1 (upload open to all users), LIB-O5 (instance-independent ids with standard identifiers), QO6 (your handcrafted cases), SH-O3 (real authors may coach, D22), TC-O2 ("then and now" dropped), CONV-O3 (contributors carry `realPerson`; D22 applies), D-AI-6 in direction (low-cost Google and open-weight models; the named configuration is still to verify at M10). ING-O4 and FIC-D6 relate to reading passes, now designed in. The rest are open.

Grouped by the spec that raised them. "Rec." is the spec's recommendation unless a note says otherwise.

### D.1 AI providers (`areas/ai-providers.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| D-AI-1 | Bundled embedding model | bge-small-en-v1.5; gte-small; all-MiniLM-L6-v2 | bge-small-en-v1.5 if its licence verifies and it wins a small retrieval eval on fixtures | Early | English-only either way (D07) |
| D-AI-2 | Budget currency | one instance currency; per-provider currencies with conversion | One instance currency, no conversion | Early | D21's target is in US dollars; the instance currency can differ |
| D-AI-3 | Encryption key location | config file; environment variable or key file outside `/data` | Environment variable or key file | Early | Already settled in `architecture.md` §3 (C28) |
| D-AI-4 | Default instance budget | off; on with a default | On, with a small default confirmed at setup | Early | |
| D-AI-5 | Tokenizer sources | provider endpoints; bundled tokenizers; heuristic | Bundled permissive tokenizers, runtime endpoints for local servers, calibrated heuristic otherwise | Early | |
| D-AI-6 | Default model configuration | (a) low-cost hosted models (for example from Google); (b) open-weight models hosted; (c) local open-weight | Name one verified low-cost configuration per role that meets D21 | Early | New from D21; replaces the example table's unnamed shapes |

### D.2 Annotations and notebook (`areas/annotations-and-notebook.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| ND5 | When to build the generated-items store | now; with its first writer | Specify the contract now, build with its first writer after R1 | R1 | Review agrees (cut from R1) |
| ND8 | Does a reader keep notes on a book they lose access to? | keep; remove | Keep their own quotes and notes (P2 confirmed) | Early | With shelves (D20), losing a shelf membership is the common case |
| ND9 | Web Annotation range selector | Lore selector plus `TextQuoteSelector`; quote only | Both | R1 | |

### D.3 Apple apps (`areas/apple-apps.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| APP-D3 | Plain HTTP | allowed; HTTPS only in release builds | HTTPS only in release; HTTP in debug | R1 | |
| APP-D4 | Local store | GRDB over SQLite; SwiftData; Core Data | GRDB (MIT, verify) | R1 | |
| APP-D5 | Minimum OS versions | current; current minus one | Current major minus one, fixed at the first app milestone | R1 | Review listed it as Early; with web first (D17) it moves to the first app milestone |
| APP-D6 | App Review | review instance with public-domain books; bundled demo book; both | Run a review instance; optionally bundle one public-domain book readable without a server | R1 | Review idea 14 recommends the bundled book |
| APP-D8 | Order of platforms | iPhone then iPad then Mac; all at once | iPhone first, iPad in the same milestone, Mac before R1 | R1 | Mac-specific UI is in the B2 "defer" column |

### D.4 Audio (`areas/audio.md` §8)

All of these apply to generated narration, which D18 moves later. Recommend: leave open until that milestone.

| Id | Question | Options | Rec. | When |
|---|---|---|---|---|
| AUD-OD1 | Codec and container | Opus in MP4 or CAF; AAC in M4A; MP3 | Spike; Opus if it plays and seeks on Apple and target browsers, else AAC | Later |
| AUD-OD2 | Aligner and speech runtime | in-process ONNX; local sidecar | In-process, subject to D18's licence rule (no GPL phonemiser in-process) | Later |
| AUD-OD4 | Audio in backups | include by default; exclude | Include, content-addressed, with an exclude setting | Later |
| AUD-OD5 | Read-aloud in the background on Apple devices | verify whether system speech keeps running locked | Spike at the first app milestone | R1 (new, AUD-45) |

### D.5 Boundary and context (`areas/boundary-and-context.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| BND-OD2 | Mode granularity in collections | one mode per conversation; per member | One per conversation | R1 | |
| BND-OD3 | Pre-assembled context or retrieval tools | pre-assembled; tools | Pre-assembled for R1 | Early | |
| BND-OD4 | Question-kind classifier | embedding nearest-centroid; cheap model call; heuristics | Embedding centroid with a safe default | Early | |
| BND-OD5 | Does front-matter introduction text count as knowledge? | ignored; maps to point 0 | Ignored for terms (BND-26); the foundation should say the same for knowledge | Early | Review lists it as Early. Data model §2 already says apparatus is not a knowledge source unless a facet opts in; agreeing closes it |

### D.6 Conversation (`areas/conversation.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| CONV-O1 | Reader types a future name | exempt it; still screen | Still screen in R1; revisit with eval data | Early | |
| CONV-O2 | Offline transcripts in the Apple apps | app applies the collapse locally; hide voice text offline | Collapse locally from cached state; fail closed | R1 | |
| CONV-O3 | Author classification for real-person rules | contributors get `realPerson`; separate field | Contributors carry it, default `living-public` | Early | Data model §3 already has it; agreeing closes it. Related to B7 |
| CONV-O4 | Runtime judge for S3 and S5 | on; off | Off in R1; enable per stance if suites regress | R1 | Cost (D21 is extraction only; see E5 for turns) |

### D.7 Explorer views (`areas/explorer-views.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| EXP-OD1 | Where shared renderers live | in `engine/`; sibling `views/` package (MPL); web-only; native everywhere | `views/` package | R1 | Review suggests two cards built directly (C40) |
| EXP-OD2 | Views offline in the apps | online only; cache last view | Online only in R1 | R1 | |
| EXP-OD3 | Map tiles | default tile source; none, self-hosted file | No default; self-hosted tiles documented | Genre | |
| EXP-OD4 | Third-party renderers | allow; not in R1 | Not in R1 | Later | |
| EXP-OD5 | Tokens for external tools | now; after R1 | After R1, read-only | Later | Review idea 23 |
| EXP-OD6 | Library choices per view type | | Short spike per view type | Genre | |

### D.8 Ingestion (`areas/ingestion.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| ING-O2 | Which facts get support verification | all; only facet-marked types | Facets mark every type voices quote or rely on; use a cheap model; measure | Early | Review lists it as Early. Check against D21: verification adds a call per fact |
| ING-O3 | Optional NLP plug-ins | none in core; optional | None in core | Later | |
| ING-O4 | Hindsight passes | now; after R1 | After R1 | Later | The pass kind is now defined (genres README) |

### D.9 Library and import (`areas/library-and-import.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| LO1 | Who may add library books | admins only; members by default with a switch | Members by default, instance switch to restrict | Early | Supervised users never add to shared shelves (D20) |
| LO2 | Model call in profile detection | on; off | On when `extract` is bound, admin switch | Early | |
| LO3 | In-process MOBI and DOCX | now; evaluate later | Evaluate after R1 | Later | |
| LO4 | Low-quality PDFs | warn above a score, refuse below; always import | Warn and refuse by score | R1 | Text PDF may be cut (B2) |
| LIB-O5 | Section and block ids independent of the instance | (a) keep LD1 (hash includes the book id); (b) derive from the source file hash and source reference | (b), so two instances importing one file share ids (review idea 6) | Early | Expensive to change later; part of B4/B5 |

### D.10 Quality and evals (`areas/quality-and-evals.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| QO1 | Test runner | Vitest; Node test runner | Vitest; Playwright for web end-to-end | Early | Review: Early |
| QO2 | Scenario file format | YAML with JSON Schema; JSON | YAML, JSON accepted | Early | Review: Early |
| QO3 | Starting thresholds | as listed in the spec | Deterministic 100%; zero policy violations; zero hard boundary fails on the synthetic story; at most 2% on adversarial probes on famous fixtures; grounding and faithfulness at least 90%; judge gating at 85% agreement | R1 | D19 relies on the 2% residual figure; confirm it |
| QO4 | Where the live eval job runs | manual CI job with a low-quota key; locally | Both | R1 | |
| QO5 | Apple UI automation | simulator tests plus manual checklist; device farm | Simulator tests and checklist | R1 | |
| QO6 | Gold-set labelling | two labellers; one | Two where possible | R1 | Review: start at 30 items, one labeller (C44) |

### D.11 Reading engine (`areas/reading-engine.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| D13 | Engine base | Readium ts-toolkit with readium-css; foliate-js | Readium, behind the Engine API; decided by a spike | Early | Review: highest technical risk in the reader; spike early. With web first, the WKWebView part of the spike can follow later |

### D.12 Server and admin (`areas/server-and-admin.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| SRV-O1 | Data files in backups | copy everything; database snapshot plus content-addressed files; database only | Snapshot plus content-addressed files | Early | Backups are needed from the first migration (review) |
| SRV-O2 | Instance key in backups | exclude; include; include encrypted | Exclude in R1 | Early | |
| SRV-O3 | Password hash | Argon2id via a native binding; scrypt from Node | Argon2id if the binding passes licence and build checks, else scrypt | Early | Review: Early |
| SRV-O4 | Config file format | TOML; YAML | TOML | Early | |

### D.13 Sync and offline (`areas/sync-and-offline.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| SO1 | Tombstone retention | days | 365 days, configurable | R1 | |
| SO2 | Frontier tolerance and mark-as-read threshold | values | About one screen, and one section; tuned on devices | Early | The reader point now uses the tolerance (BND-2) |
| SO3 | Reached units for per-unit books | `reachedUnits`; position only | `reachedUnits` | Early | Already used by BND-3; agreeing closes it |
| SO4 | Sign-out | keep local data; wipe | Keep, with a "remove this account's data" action | R1 | |
| SO5 | Change hints | SSE stream; push notifications | SSE for web and foreground apps; no push | Early | |
| SO6 | KOSync-compatible endpoint | position only; position and frontier | Position only, after R1 | Later | |

### D.14 Web app (`areas/web-app.md` §8)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| WEB-O1 | Framework | SvelteKit; React Router framework mode; SolidStart | SvelteKit mounted in the server, confirmed by a one-day spike | Early | Review: decide before the first milestone that serves a page |
| WEB-O2 | Component primitives | headless accessible library; design kit; none | Headless library, own styling | Early | |
| WEB-O3 | Server rendering of book text | chrome only; text too | Chrome and contents only | Early | |

### D.15 Fiction (`genres/fiction.md` §10), Release 1

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| FIC-D1 | Late identity | one entity with a late alias; two entities and a reveal; both by presentation | Both, chosen by how the text presents it; bounded data never merges | Early | Review: Early. Each late identity is also a reveal pair (BND-29a) |
| FIC-D2 | Mention-only characters as voices | on; off | Off in R1 | R1 | |
| FIC-D3 | Entity references in payload text | yes; no | Yes | Early | |
| FIC-D4 | Separate character state or the dossier | separate; dossier only | Separate, both in one call per section | Early | Review: Early. Check cost against D21; C42 would drop character state from R1 |
| FIC-D5 | Snapshot granularity | section ends; plus checkpoints | Section ends plus about every 5,000 words | Early | Review: Early. Cost against D21 |
| FIC-D6 | Second reading as a new mode | new mode; `whole` plus hindsight data | `whole` plus hindsight | Later | Reading passes (B4) are related |
| FIC-D8 | Recaps without `narrative` | keep `narrative.recap`; generic | Keep; nonfiction uses its own snapshot | R1 | |

### D.16 Philosophy and essays (`genres/philosophy-and-essays.md` §10), Release 1

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| PO-1 | Exercising author-works collections with launch content | split Long's Epictetus into two books; several Jowett dialogues | Split Epictetus | Early | Review: Early (fixtures) |
| PO-3 | Restatement authorship | reader first with a draft button; automatic draft | Reader first (ND2) | R1 | |
| PO-4 | Implicit-premise cap | 1; 2; none | 2, tuned on the gold set | R1 | |

### D.17 Biography and memoir (`genres/biography-and-memoir.md` §10)

| Id | Question | Options | Rec. | When |
|---|---|---|---|---|
| BIO-D2 | How `realPerson` is set | text and date rules with admin confirmation; model suggestion alone | Rules plus admin confirmation; model suggestions shown to admins only | Genre |
| BIO-D3 | A living memoirist | `living-public`; `living-private` | `living-public`, voice off by default, "as portrayed" if an admin enables it | Genre |
| BIO-D4 | Voices for other people in a life | follow S2 with a portrayal threshold; subject only | Follow S2, threshold about 10 cited facts; add `perpetrator` role | Genre |
| BIO-D5 | Default horizon for the subject | "then" at the reader's story time; none | "Then", with "looking back" one switch away | Genre |

BIO-D1 is decided in the profile; BIO-D6 is settled in the data model today.

### D.18 Drama (`genres/drama.md` §10)

| Id | Question | Options | Rec. | When |
|---|---|---|---|---|
| DRA-OD1 | Cast-list names and future terms | printed names known; names future until they appear | Printed names known; aliases and descriptions bounded | Genre |
| DRA-OD2 | Presence horizon by default | on; off | On, unioned with `knownBy`, falling back to aside-only when presence is uncertain | Genre |
| DRA-OD3 | Where rehearsal audio is made | server jobs; on device | Server jobs at first | Genre (depends on generated narration, D18) |
| DRA-OD4 | Speech input | on-device recognition; a provider role | On device only; a new role needs a decision record | Genre |
| DRA-OD5 | Compare productions | outside-knowledge layer | Reuse the `enrichment` labelled-layer pattern when it ships | Genre |

### D.19 History (`genres/history.md` §10)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| HIS-OD1 | How enrichment reaches sources | offline datasets; live lookups; both | Offline datasets first; a decision record amending P6 before live lookups | Genre | |
| HIS-OD2 | Default policy when unclear | progressive; open | Progressive | Genre | |
| HIS-OD3 | Fixture | Book 1 plus synthetic probe; add Book 2 | Book 1 plus synthetic; Book 2 optional | Genre | |
| HIS-OD4 | `perpetrator` role | add; not | Add, proposed at extraction, confirmed by an admin | Genre | Already in the data model's role list; agreeing closes it |
| HIS-OD5 | Witness threshold | number of in-bounds setting facts | At least eight, tuned on the fixture | Genre | |
| HIS-OD6 | Anachronism check (HIS-5) calls a judge on every answer | (a) accept with a decision record and a cost per turn; (b) pattern check escalating to a judge; (c) drop to a SHOULD | (b), to fit the output-check rule | Genre | New from today's output-check rule |

### D.20 Poetry (`genres/poetry.md` §10)

| Id | Question | Options | Rec. | When |
|---|---|---|---|---|
| POE-D1 | Computed values as facts or a separate table | facts; table | Facts | Genre |
| POE-D2 | `scan` and `sound` automatic or approved | automatic; approved run | Automatic (no AI cost) | Genre |
| POE-D4 | Policy per book or per section | per book; per section | Per book | Genre |
| POE-D5 | Grapheme-to-phoneme fallback | in-process permissive; external espeak-ng; model call | In-process permissive; espeak-ng only external; never a model | Genre |
| POE-D6 | Runtime check of meter claims | output check; none | An output check comparing claims with computed values; measure false positives first | Genre |
| POE-D7 | Other languages | English scansion only | English only (D07) | Genre |

POE-D3 is resolved in BND-3 and SYNC-28.

### D.21 Science and nature (`genres/science-and-nature.md` §10)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| SCI-D1 | Harm floor | all opt-in; harmful notes marked by default; always shown | Marked by default, reader can turn off | Genre | |
| SCI-D2 | Science types | extend `ideas`; new facet | Extend `ideas` | Genre | |
| SCI-D3 | Generation timing | batch; on demand | Batch for selected targets; on-demand cached | Genre | Cost against D21 |
| SCI-D4 | Darwin edition | 1859; later | 1859 | Genre | |
| SCI-Q1 | Reader level preference | per book with a user default; user-wide | Per book with a user default | Genre | |
| SCI-Q2 | Where `safety` notes live | `current-knowledge`; science extension | `current-knowledge` | Genre | C7 (outside knowledge under progressive) applies |
| SCI-Q3 | Stronger model for `assess` | role binding; per-pass model setting | Needs an ai-providers decision | Genre | |

SCI-Q4 is resolved.

### D.22 Self-help (`genres/self-help.md` §10)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| SH-D1 | Reminder delivery | server push; on-device notifications and in-app digest; email | On device and in app now | Genre | |
| SH-D3 | Where check-ins live | notebook cards; new records | New records | Genre | |
| SH-D4 | Evidence taxonomy | four kinds plus `vagueAppeal`; graded strength | Four kinds plus `vagueAppeal` | Genre | |
| SH-D5 | Ship default crisis numbers | ship a list; ship none and warn | Ship none; generic text and an admin warning. **Owner to confirm** | Genre | Ties to C21 (crisis screen) and supervised readers |
| SH-D6 | Practices with no linked claim | keep; reject | Reject from extraction; readers may make unlinked cards | Genre | |
| SH-O1 | Memoir with lessons under a progressive boundary | | Build when `lives` ships; check B11 | Genre | |
| SH-O2 | "What do others say?" | | Depends on `current-knowledge` | Genre | |
| SH-O3 | Author as `coach` for a real author | | See B7 | Genre | |

SH-D2 (forgiving score, no streaks) is decided in the profile.

### D.23 True crime (`genres/true-crime.md` §10)

| Id | Question | Options | Rec. | When | Notes |
|---|---|---|---|---|---|
| TC-D1 | Status values | five; add `ended-without-verdict` | Add it, with a reason | Genre | |
| TC-D2 | Person interviews and leaks by availability | gate on roles in bounds; gate on most restrictive role; no person voices | No person voices by default; if enabled, most restrictive role | Genre | Off for supervised readers (D20) |
| TC-D3 | Compilations | progressive; per-unit | Progressive by default | Genre | |
| TC-O1 | Bundle both fixtures | both; one | Both, if the compilation clears C2 | Genre | |
| TC-O2 | "Then and now" notes | | See B8 | Genre | |

---

## Part E: new questions raised by today's changes

| Id | Question | Options | Rec. | When |
|---|---|---|---|---|
| E1 | What may a guardian see of a supervised reader's activity? | (a) nothing beyond shelves and settings; (b) reading progress only; (c) progress and conversations | (a) or (b); conversations stay private by default, as P1 and SRV-39 say | Supervised milestone |
| E2 | Age and consent for supervised readers | (a) a guardian confirms at account creation; (b) per-provider age gates only | (a), plus the provider restriction (AI-37) | Supervised milestone |
| E3 | Which features a supervised reader gets by default | (a) everything except real-person voices and true crime; (b) a guardian-chosen allowlist | (a) with guardian overrides | Supervised milestone |
| E4 | When shared shelves appear in the UI | (a) first release; (b) with supervised accounts | (b); the data exists from the start | R1 |
| E5 | A per-turn cost target, alongside D21's per-novel target | (a) state one (for example under one US cent a turn on the default chat model); (b) none | (a); the review recommends restoring the old per-session target | Early |
| E6 | Default for the `wellKnown` flag | (a) on for public-domain importer books, off for uploads, admin-editable; (b) always admin-set; (c) a list | (a) (as written in FIC-9) | R1 |
| E7 | When generated narration comes back | (a) after Release 1; (b) once the Apple apps run; (c) when a permissive local voice and aligner are verified | (c), whichever stage that falls in | Later |
| E8 | Whether "R1" stays the name of the first release | Settled: Release 1 is the end of the Apple stage (M36); the alpha (M19) and household beta (M29) are stages | | |
| E9 | Activity log retention and visibility | (a) 365 days, admins only, users told; (b) shorter; (c) users can opt out individually | (a), with the instance switch (SRV-39a) | M08 |
| E10 | Which free ebook sources after Gutenberg | (a) none until asked; (b) Standard Ebooks with a patron's credentials; (c) other sources with open bulk access (verify) | (a), add per request after checking terms | M20 or later |
| E11 | "Explain this": dictionary first or gloss first | (a) system dictionary first, gloss on tap; (b) gloss only | (a) (WEB-59) | M19 |

# Proposed edits

Companion to [fable-review.md](fable-review.md). Nothing here has been applied. Edits are grouped by file; each names the section or requirement, the review item it comes from, and suggested wording. Where I quote the current text I quote only enough to locate it.

Wording is a suggestion. Requirement ids stay as they are; new requirements are marked "new" for the owner to number.

## foundation/product.md

**What makes Lore distinct, item 1** (A4). Replace the absolute claim with:

> **Lore never gives the AI what you have not read.** Everything Lore supplies to a model (passages, facts, summaries, earlier conversation) stops at your boundary. This is enforced in the server's data layer and tested, not requested in a prompt. A model may still remember a well-known book from its training. Lore instructs against this, screens answers for it, and measures it, but cannot guarantee it; for well-known books Lore says so.

**First user** (4.1). Add one paragraph:

> The earlier Lore aimed first at students with assigned reading. The rebuild's first user is a household that runs its own instance. Schools and supervised readers remain a later direction; the data model keeps them cheap to add (shelves, the `supervised` role).

**R1 scope** (4.3). Replace the R1 list with the "Keep" column of the table in review section 4.3, and move the "Defer" and "Cut" columns under "After R1".

**How we will know it works** (3.4). Replace the item that measures voice use per sitting with a measure that needs no telemetry (the owner's own instance, or the beta household's stated use), and add:

> A typical novel can be prepared for less than a stated cost on a named budget model, and a typical conversation turn costs less than a stated amount. The figures are published with each release.

**Later** (5.3). Add explicitly: translation and modernised text; book discovery beyond your own library; a business model (undecided).

## foundation/glossary.md

**Position** (A2). Replace with:

> **Position.** Where the reader is in a book on a device: the visible range, from the first to the last character on screen. Its start is the resume point.

**Reader point** (new entry, A2):

> **Reader point.** The point up to which the reader is taken to have read, under the `follow` mode. If the visible range starts at or before the frontier (within the tolerance), it is the end of the visible range. Otherwise it is the frontier or the start of the visible range, whichever is earlier.

**R1** (3.3). Rename the release to "Release 1" throughout, or rename invariant R1 to RL1, so one label has one meaning.

## foundation/invariants.md

**B1, B2** (A2). Replace "min(position, frontier)" wording with the reader point as defined above, and delete the clause that a dwell on the visible page counts it as read. State instead:

> A reader who is reading at their frontier is bounded at the end of what is on screen. A reader who has jumped ahead of their frontier is bounded at the frontier. A reader who has gone back is bounded at the end of what is on screen.

**B11** (A4). Retitle "Output screening for future terms and known reveals" and add:

> B11 covers terms that first appear after the boundary and reveal pairs recorded by a facet. It does not claim to detect every paraphrased reveal; that residual risk is measured under the quality suite and disclosed to readers.

**C5** (A35). Add: "The single exception is the example named in C2."

**G1, G5, S1 to S5** (3.4). Add a note under the section heading: "These are judged invariants. Each has a suite and a threshold in `areas/quality-and-evals.md`; they are not deterministic."

## foundation/data-model.md

**§2 Coordinates** (A5, 3.5). Add:

> Stamps on knowledge (`learnedAt`, `asOf`, `firstSeen`, citations) and on turns (`boundaryAt`) are stored as locators (`blockId`, `offset`). The point `(seq, offset)` is derived per content version. A stamp whose block does not exist in a content version is unresolved, and the item is not served.

> The content version records the version of the normalisation rules. A change to the rules is a new content version.

**§2 Block ids** (3.3). Add a note: "Inserting an identical earlier block in the same section shifts the occurrence index of later identical blocks. Their anchors recover through the quote selector."

**§3 Book** (ideas 6, 7, 8). Add fields:

> `workId` (optional): links editions and translations of one work.
> `access`: `library`, `private`, or a set of shelf ids. A user reads a book only if they own it, it is `library`, or they have one of its shelves.

Section and block ids: derive from the source file hash and the source reference, not from the instance's book id, so two instances that import the same file produce the same ids and content version.

**§5 Knowledge** (A9). Settle:

> **Entity** gains `payload` (a facet-declared, schema-validated object).
> **`knownBy`** is a list of `{entityId, learnedAt, mode?, since?, citation?}` plus a `common` flag on the fact. `learnedAt` is a reading locator; `since` is a story time. A facet declares which it uses.
> **`storyTime`** is a record `{edtf, reckoning?, precision?}`; the EDTF string is the required part.
> **Unit kinds, identity kinds and horizon kinds** are open sets declared by facets; the lists here are the R1 members.
> **Policy roles** are readable by admins through the admin module and never sent to reader clients.

**§6 Reading state** (ideas 2, 3; A16). Add:

> `passId`: a reader may have more than one pass through a book. Exactly one is current. Starting again creates a new pass; earlier passes, and the conversations stamped with them, are kept.
> **ReadingSession** (new, append-only, synced): `{user, book, passId, device, startedAt, endedAt, from, to, medium}`.
> The frontier may be moved back to a chosen point by the reader ("I have only read up to here"). It is the one case in which a frontier decreases.

**§7 Annotation** (idea 9). Add `audience`, with `private` the only value in Release 1.

**§10 User** (A7). Add `username`: unique, case-insensitive, the sign-in identifier. State whether `email` is unique; if it is used to match OIDC accounts it must be, and only a verified email claim may match.

## foundation/architecture.md

**§7 Audio defaults** (A8). Replace the named local speech runtimes with:

> The default read-aloud path is the device's system speech voices (no generation, no download). Generated narration is optional. Any bundled speech or alignment component must be permissively licensed in code, weights and transitive dependencies, including phonemisers; a GPL component may only run as a separate process the admin installs.

**§8 Public routes** (3.3). Make this the single list; have `server-and-admin.md` SRV-70 and `web-app.md` WEB-I6 refer to it.

## areas/boundary-and-context.md

**BND-1** (A2, A14). Replace "a client position hint MUST only ever lower a boundary" with:

> The server computes the reader point from the stored frontier and the visible range (or listening position) sent with the request. A client-sent range can raise the reader point no further than the stored frontier plus the tolerance, and never beyond it. A request cannot advance the frontier.

**BND-2** (A2). Define `follow` by the reader point in the glossary.

**§6 interface table, `searchText` row** (A10). Replace "text hits plus a count beyond the boundary" with "text hits within the boundary". BND-17 stands.

**BND-17** (A18). Add: "The line saying later matches are hidden is shown on every bounded search, whether or not later matches exist."

**BND-6 or BND-7** (collections). Add: "A collection boundary uses each member's current pass. Re-reading an earlier member does not narrow later members; a reader who wants that chooses `up-to-here`."

**§4.4 Output screening** (A4, A17). Add:

> **Reveal pairs (new).** A facet may record reveal pairs: two entity references, or an entity and a role, whose connection is established at a stamped point. When the boundary is before that point, an answer that asserts the connection is a B11 hit. Detection is a deterministic pattern check on entity mentions in the same sentence, escalating to one `judge` call when the pattern is ambiguous. Reveal pairs are stored and read only inside the boundary module.

> **Quotation check (new).** The boundary module exposes `screenQuote(boundary, text)` returning `in-bounds`, `beyond` or `not-found`. It is the only whole-text match available to reader-facing code and returns no location.

**New: reader-point resolution for more than one reader** (6.3):

> `resolve` accepts one or more users. With several, each policy and mode is resolved per user and the result is the intersection.

**New: horizon hook** (A9, review 3.6). Define the hook the fiction profile calls: input a boundary and an entity; output a narrower boundary plus a fact filter. For Release 1 the `narrative` facet implements it as "facts from scenes where the entity is present, plus facts marked `common`".

**§11 After Release 1.** Move reveal-pair screening out of this list. Leave general semantic screening here.

**BND-27** (A25). One withhold message, defined here; `conversation.md` §6.4 refers to it. One spelling of each error: `selection-outside-boundary`, `boundary-unavailable`.

**BND-44** (A26). "Admins see trace metadata only. Trace content is visible to the turn's owner." Amend CONV-28 to match.

**B11 hit logging** (A20). "A hit is logged with a term hash, not the term."

## areas/library-and-import.md

**LIB-45, LIB-I5** (A1). Replace with:

> Remapping a reader point (position, frontier) MUST round down. Remapping a knowledge stamp (`learnedAt`, `asOf`, `firstSeen`) or a turn's `boundaryAt` MUST round up to the next point that exists in the new content version, or the item MUST be marked unresolved and not served. No remap may make knowledge available earlier, or a turn visible earlier, than before.

**§6.4** (A5). Replace the sentence saying ingestion applies remap results to fact citations and `learnedAt` with:

> Knowledge whose cited blocks all exist unchanged in the new content version is carried forward, because its stamps are locators. Knowledge citing a changed or removed block is dropped and its section is queued for re-extraction. Progressive snapshots are re-run from the first changed section onward.

**LIB-41, LD3** (A5). Add: "A change to section roles or unit boundaries alone, with all block text unchanged, is a structural revision. Knowledge is carried forward; only the unit and apparatus assignments are recomputed."

**LIB-57** (A8). Remove the Standard Ebooks adapter from Release 1. For Project Gutenberg: use the offline catalogue and an official mirror; exclude works marked as copyrighted and distributed by permission; identify the client per the source's robot policy.

**LIB-58 book packages** (A32). Move to after Release 1. When specified: "A package of a book that is not marked public domain carries knowledge only and is applied to a book the receiving instance already holds, matched by content version."

**Text PDF import.** Move to after Release 1.

**§3 story 3 and the Stoic collection** (A30). State what it is:

> Lore ships no books. The setup guide offers a recipe: import a named list of public-domain works from the enabled source and create a `list` collection from them.

## areas/ingestion.md

**ING-25 Terms, ING-34 hindsight lint** (A3). Replace the exemption for terms "in the step's input" with:

> Payload text is checked against terms whose first occurrence is after the item's own `learnedAt` (for a snapshot, its `asOf`). A term's presence elsewhere in the step's input is not an exemption.

**Support verification.** Add:

> The verifier is given the cited ranges and the text before them, not the rest of the section, and rejects a payload that states anything they do not support.

**ING-44, ING-O1** (A5). Align with the library edit above: carry forward by locator; re-extract changed sections; no knowledge is served whose stamp is unresolved.

**ING-8 worker** (A31, 3.6). Move the remote worker, leases and fencing to after Release 1. Release 1: jobs run in the server process, one at a time, resumable from the last completed step.

**ING-24** (A6). State that ingestion reads canonical text through the unbounded module, by design, and writes knowledge only with stamps; it does not depend on the bounded data layer.

## areas/conversation.md

**§7 boundary stamps on re-import** (A1). "Rounding up", per LIB-45.

**§6.4** (A17, A25). Use `screenQuote`; use the one withhold message.

**CONV-11, SRV-62** (3.3). One idempotency mechanism for sending a turn: the client turn id.

**CONV-26 step 3** (A29). Specify:

> The crisis screen is a deterministic check against a maintained phrase list per language, run on the reader's message before any model call. A match adds the support message and switches the turn to the safe response path. The list and its tests live in `evals/safety/`.

**CONV-25** (A21). Structured calls from conversation use the `chat` role's model; see `ai-providers.md`.

**Ensembles, variants, stream resumption** (3.6). Move to an "After Release 1" appendix so a building session does not implement them.

**CONV-D2 inline markup** (4.5). Add to the slice milestone: "Spike the citation and quotation markup on one small local model. If it fails, fall back to post-hoc citation matching."

## areas/sync-and-offline.md

**SYNC-23** (A2, 3.6). Replace the dwell rule for Release 1 with:

> A page turn forward from a view that started at or before the frontier advances the frontier to the end of the view left. A jump ahead of the frontier does not advance it; the reader is offered "Mark as read up to here".

Keep the dwell rule as a later refinement if testing shows page-flipping inflates the frontier.

**SYNC-25** (A16, idea 2). Replace "reset progress" with "start again" (a new pass) and "I have only read up to here" (move the frontier back).

**SYNC-27** (A15). "Listening advances the frontier by the block being spoken. Where a timing track exists it advances within the block; where none exists, or the section is stale, it advances at the end of each block."

**Conflict handling** (3.6). For Release 1: last writer wins per field for annotations, with the losing text kept in the record's history; no alternates UI.

**SYNC-34** (3.6). One active account per device in Release 1. Keep instance and owner in every local key.

## areas/audio.md

**AUD-39** (A14). Pause-and-ask sends the listening position; the server treats it as the visible range under BND-1.

**AUD-13** (A27). Use the `speak` and `align` signatures in `ai-providers.md` §6, and add the track hash to `audioPosition`.

**Sentence timings** (3.3). Allow a sentence timing to span blocks, or forbid speech units from spanning blocks; one or the other.

**Speaker attribution in timing tracks** (A19). "Segment speaker ids are knowledge. They are served through the bounded data layer, and a segment whose speaker identity is established later is voiced as the narrator."

**Release 1 scope** (idea 1). System read-aloud with word highlighting from the platform's speech callbacks. Generated narration and forced alignment after Release 1.

## areas/explorer-views.md

**EXP-14** (A11). SHOULD becomes MUST: "Every model-written string in a view MUST pass future-term screening against the view's boundary before display."

**ViewData boundary descriptor** (3.3). Carry the full boundary description: policy, mode, point or reached units, and whether it is whole.

**People index** (3.3). "Lists entities whose `firstSeen` is within the boundary."

**Framework** (3.6). For Release 1, two cards built directly. Versioned registry and third-party read API after Release 1.

## areas/ai-providers.md

**§6** (A21). "`structured` is a capability of an adapter, callable under any role whose bound model supports it."

**AI-13** (A24). "The model catalogue is stored in the database and edited in the admin pages; instance config may seed it."

**AI-3** (A6). State the Release 1 adapters to match the roadmap.

**§8** (3.3). Remove the instance key location from open decisions; it is settled in `architecture.md` §3.

**New** (6.3). "A user may be restricted to a subset of providers. A `supervised` user is restricted by default to providers the admin has marked as permitted for minors."

**Budgets** (3.6). Release 1: one instance budget per month and one binding per role, with a hard stop.

## areas/server-and-admin.md

**§6.1 device sign-in** (A22). One contract shared with `apple-apps.md` §6.2. The `redirect` value must match a fixed allowlist of app schemes.

**SRV-52** (A23). "Backup archives are written to the configured backup location. They are not downloadable through the web. An admin with file access to the server can read them; the setup guide says so."

**SRV-44, WEB-48** (A12). "Screens that list a book's entities or classifications show a spoiler warning and require a click to reveal, per book."

**Password sign-in** (A7). By `username`.

**OIDC.** After Release 1. When specified: match by verified email only.

**Admin password reset.** Audit the event and notify the user at next sign-in.

**Backups** (A6). "A backup is taken before every migration and before every bulk delete or re-import" is a first-milestone requirement.

## areas/web-app.md

**WEB-21** (3.3). Add a reading preference "hide chapter titles I have not reached", default off for `open` books and on for `progressive` books.

**Framework choice WEB-O1** (A6). Decide before the first milestone that serves a page.

## areas/apple-apps.md

**APP-25 and §11** (A28). Either "who is this?" opens the web card in a sheet in Release 1, or it moves to after Release 1. State which.

**APP-3, APP-19** (3.6). One account per device in Release 1.

**APP-D6** (4.6). Add the demo instance for App Review to the roadmap as owned, recurring work; consider a bundled demo book that works with no server.

## areas/quality-and-evals.md

**QA-10** (A6). One canonical fixture list, here; the roadmap, `fiction.md` §8 and `reading-engine.md` §10 refer to it.

**QA decision 2, cassettes** (3.6). "Replayed judged suites are a blocking gate from the hardening milestone. Before it, the blocking gates are the deterministic suites and context snapshots."

**QA-42 licence gate** (A8). Scope: every package directory including `views/` and `apple/`. Allowlist adds 0BSD, Unlicense, Zlib, BlueOak-1.0.0, and CC-BY-4.0 for data-only packages. Add: a manual review list for packages that bundle binaries or models; a lint that forbids MPL-licensed directories importing from AGPL-licensed ones. "Blocking from day one" applies from the first milestone that has a server.

**Gold set** (4.5). Start at about 30 items, one labeller; grow with each genre.

**New.** A reveal-pair suite on the flagship fixture, and an intra-section hindsight suite on the synthetic book (a sentinel introduced late in a section must not appear in any fact stamped earlier in it).

## areas/reading-engine.md

**§6.3** (A2). The engine reports `visibleRange` with every position report and with every request that needs a boundary. `locator` remains the start of the visible range.

**ENG-38** (A18). Per BND-17 above.

## genres/README.md

**Contract status** (4.4). Add at the top:

> The contract is provisional until three facets are built. `fiction.md` and `philosophy-and-essays.md` are normative for Release 1. The other profiles are design sketches, revised at their milestone.

**Output checks** (A9). "An output check is deterministic, or deterministic with escalation to one `judge` call. A check that calls a model on every answer needs a decision record."

**Pass kinds** (A9). Either define `hindsight` or remove its use from the three profiles.

**Reader corrections** (A9). "A reader's correction to book knowledge is user data, owned by the reader and layered over book data for that reader only."

Remove the statement that no area spec needs editing for a new genre.

## genres/fiction.md

**FIC-4** (3.6). Release 1 horizon: presence in scene plus `common`. Extracted `knownBy` with modes after Release 1.

**FIC-6, FIC-D7** (A4). Refer to reveal-pair screening in `boundary-and-context.md` §4.4.

**FIC-9** (A4). SHOULD becomes MUST: "For a book the admin or the importer marks as well known, the reader is told once that the model may remember the book."

**§7 needs** (A9). Delete items now defined in the boundary spec and data model.

## genres/science-and-nature.md, history.md, true-crime.md

**Outside knowledge** (A13). "Under a `progressive` policy, outside-knowledge notes are not generated and not served."

**True crime "then and now"** (A34). Remove, or restrict to admin-entered, sourced notes.

## genres/self-help.md, poetry.md, science-and-nature.md

**Real-person stances** (A33). Either restrict real authors to the stances D04 allows, or amend D04 to list the added stances and their labelling.

## decisions/

**D05** (A8, 4.6). Replace the CLA with a DCO; record that a licence-grant CLA to a named entity may be introduced later for new contributions. Record the phonemiser and alignment-weights constraints.

**D08.** Defer OIDC; add `username`.

**D10.** One importer or none in Release 1.

**New decision record: "Recommendations adopted before M00"** (review 6.2 item 10). One line per open decision in the area specs and R1 genre profiles that is adopted as recommended, and a short list of those left open with the milestone that must settle each.

## roadmap.md

A re-plan, not a wording change (A6). Proposed shape:

| Step | Milestones (one session each) |
|---|---|
| Foundations | Repository, CI and licence gate · server skeleton with setup, username sign-in and backup-before-migrate · web shell (framework chosen) |
| Thin slice | EPUB import to canonical text · reading-engine spike and web reader · position, frontier and reader point · one provider adapter with a simple budget · embeddings and bounded retrieval · eval harness and synthetic book · book voice over retrieval (first bounded answer) |
| **Public web alpha** | Narrative extraction, local passes · progressive snapshots · character voice with presence horizon · output screening with reveal pairs · annotations and export · "who is this?" and recap cards · hardening for alpha |
| Apple beta | App shell and sign-in · engine in the web view · sync engine · offline packages · chat in the apps · system read-aloud |
| Release 1 | Ideas extraction · author voice and stances · collections and scoped voices · notebook · upgrade, restore and security passes · App Store submission |

Rules for the re-plan:

- Each milestone names the requirement ids it delivers, and each spec marks requirements that are after Release 1.
- Each milestone lists its dependencies; none depends on a later one.
- Cross-cutting work has an owner milestone: image publishing, the demo instance, documentation, fixtures, gold sets, performance budgets.
- The first bounded answer is reached in about ten sessions.

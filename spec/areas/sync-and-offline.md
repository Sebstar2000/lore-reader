# Sync and offline

Area spec. It owns the sync protocol (one generic engine for every user-owned record type), the frontier computation, and offline use in the Apple apps: downloads, owner-keyed local stores, queueing and replay. Requirement prefix: `SYNC-`.

## 1. Purpose and scope

Readers move between a phone, a tablet, a laptop and the web, often without a connection. This area makes their data follow them without losing anything, and without letting a stale device, another account or a clock overrule the reader.

In scope:

- One sync engine for every record type that carries the [sync envelope](../foundation/data-model.md#11-sync-envelope): a per-user change feed with a cursor, push with client-generated ids, server revisions with compare-and-swap (CAS), tombstones, bounded retries and single-flight runs.
- Per-type conflict policies, declared by each type's registration.
- The frontier: computed by the server from reported reading movement (B6, D03).
- Offline in the Apple apps: book and audio downloads, local stores keyed by owner (P7), account switching, queueing and replay, lifecycle pulls.
- The web app's use of the same protocol, online only (D16).
- Test strategy: fault injection, multi-device races, real devices.

Not in scope: anchor remapping ([library-and-import](library-and-import.md)), boundary computation ([boundary-and-context](boundary-and-context.md)), the fields and UI of each synced type (their owning areas), creating conversation turns ([conversation](conversation.md)).

## 2. Dependencies

Foundation: [data model](../foundation/data-model.md) §1, §6, §8, §9, §11; invariants B1, B2, B5, B6, B12, P1, P2, P3, P7, RL1, RL5; decisions D03, D09, D16.

**Provides**

| Contract | Consumers |
|---|---|
| **Sync protocol**: `pull`, `push`, record-type registration, error semantics | [web-app](web-app.md), [apple-apps](apple-apps.md), every area that owns a synced type |
| **Reading progress**: `reportReading`, `markReadUpTo`, `resetProgress`; the stored frontier | clients; [boundary-and-context](boundary-and-context.md) reads position and frontier |
| **Offline package**: manifest and files for one content version | apple-apps |
| **Client sync conformance suite**: scenarios every client engine must pass | apple-apps, web-app |

**Uses**

| Contract | Owner | For |
|---|---|---|
| Canonical text API (`getManifest`, `getBundle`, locator to point) | [library-and-import](library-and-import.md) | package contents; apparatus rounding (B6) |
| Anchor remap contract (`remap`, `remapPoint`) | library-and-import | reading state, reports and anchors pushed against older content versions |
| Library API and events (`book.contentVersionChanged`, `book.deleted`, visibility) | library-and-import | staleness, access loss, purge |
| Audio API: tracks and timing tracks with size and hash; audio time to locator | [audio](audio.md) | audio downloads; listening counts as reading |
| Engine events: position changes with movement kind | [reading-engine](reading-engine.md) | reading reports |
| Sessions, user id, device name | [server-and-admin](server-and-admin.md) | P1, owner check, "moved on your tablet" |
| Synced record types | [annotations-and-notebook](annotations-and-notebook.md), audio, conversation, reading-engine (preferences), library-and-import (collections) | registrations |

## 3. User stories

1. I read on my phone on a train with no signal; at home my tablet opens at the same place and shows my new highlights.
2. I edit the same note on two devices while one is offline. Neither edit is lost; Lore shows both and lets me choose.
3. I peek at the last chapter of a mystery. My conversations do not suddenly know the ending (D03).
4. I jump ahead to a chapter I read in print. Lore asks "Mark as read up to here?" and I say yes.
5. I download a book and its narration before a flight, see the audio size first, and listen offline. If the book is re-imported, my copy keeps working until the new one has arrived.
6. My partner signs in on my tablet. They see their own books and notes, never mine, and our shared library books are not downloaded twice.
7. My session expires on a long trip. I can still read and annotate; everything syncs when I sign in again.

## 4. Requirements

### 4.1 Protocol

- **SYNC-1** MUST: every record type in data-model §11 syncs through one engine. A type joins by a registration (section 7.1), not by new endpoints or client code paths.
- **SYNC-2** MUST: the server gives every write a per-user, strictly increasing change number. `pull` returns the latest state of each record changed after the cursor, tombstones included, in change order, paginated.
- **SYNC-3** MUST: clients generate ids for records they create. A create whose id exists for the same owner returns the existing record. A create whose id exists for another owner is rejected without revealing anything about that record.
- **SYNC-4** MUST: every update and delete carries `baseRevision`. The server applies it only if it equals the current revision, then issues a new revision. Otherwise it returns `conflict` with the authoritative record (HTTP 409 for single-record writes). There is no write path without `baseRevision` (RL5).
- **SYNC-5** MUST: every mutation carries a client mutation id. The server stores the id of the mutation that produced the current revision; replaying it returns `applied`, not `conflict`, so a lost response is harmless.
- **SYNC-6** MUST: absent is not erase. A patch changes only the fields it names. Clearing a field needs an explicit `clear` entry; a null value is invalid unless the field declares null as meaningful.
- **SYNC-7** MUST: a delete is a tombstone: revision bumped, `deleted` set, body removed except the envelope. Tombstones appear in the feed.
- **SYNC-8** MUST: server-owned fields (`ownerId`, `revision`, `updatedAt`, `frontier`, anchor status, and any field a registration marks server-owned) are ignored in pushed bodies. The owner comes from the session (P1).
- **SYNC-9** MUST: every sync request names the owner the client expects. If it differs from the session's user, the server applies nothing and answers `owner-mismatch`. The value is a guard, never an identity.
- **SYNC-10** MUST: conversation turns are never accepted through `push`. They are created by the conversation API and only flow out through the feed (B5).
- **SYNC-11** SHOULD: `pull` accepts filters by type and by book, so opening a book can fetch its reading state and annotations cheaply. A filtered pull does not replace the client's main cursor.
- **SYNC-12** MUST: batches, bodies and text fields have size limits; violations are permanent rejections with a reason.

### 4.2 Client engine

- **SYNC-13** MUST: local writes go to the local store first, as a working copy beside the last server copy (the base), marked dirty, with a queued mutation in an owner-keyed outbox.
- **SYNC-14** MUST: a pull never overwrites a dirty local record. It refreshes the base; the next push merges against it.
- **SYNC-15** MUST: single-flight per owner: at most one pull and one push run at a time. A trigger during a run sets a rerun flag; a change made mid-flight is sent in the rerun.
- **SYNC-16** MUST: retries are bounded. Network and server errors back off exponentially with jitter up to a cap. A mutation rebased after `conflict` three times is parked and shown. Permanent rejections are shown and never retried.
- **SYNC-17** MUST: a flush binds to the owner captured at its start. If the signed-in owner changes during it, the flush stops and writes no response into any store.
- **SYNC-18** MUST: lifecycle pulls run on launch, on foreground, on network reconnect, after a successful push, when a book is opened (that book's records), and periodically while in the foreground.
- **SYNC-19** SHOULD: position writes are throttled while reading and flushed on pause, close and background.
- **SYNC-20** MUST: sync status is visible and honest: all saved, changes waiting, or needs attention (with the parked items and a way to retry or discard each).

### 4.3 Reading state and the frontier

- **SYNC-21** MUST: clients report reading movement, not only position. A report is either a **reading span** (contiguous movement in reading order through a range, on one content version) or a **jump** (contents, search, link, bookmark, scrubber). Reports carry ids and are idempotent.
- **SYNC-22** MUST: opening a book, restoring a position, re-rendering, resizing, changing typography and footnote popovers produce no report and no position write (B6).
- **SYNC-23** MUST (owner decision 2026-12-13): an in-order page turn forward (a reading span) that starts at or before the frontier plus a small tolerance advances the frontier: frontier = max(frontier, span end). There is no dwell rule in Release 1; if testing shows page-flipping inflates the frontier, a dwell rule (`dwellMs` against expected time at the reader's pace, ENG §6.3) MAY be added later. The page the reader is looking at is inside the boundary through the reader point (BND-2), not through the frontier: the frontier records what has been read, and the visible page joins it only when the reader moves past it. Jumps never move it. Points in apparatus round down (B6).
- **SYNC-24** MUST: "Mark as read up to here" is an explicit operation: frontier = max(frontier, point). Jumps ask first: the client offers it whenever a jump lands past the frontier by more than the tolerance, and again after sustained reading past the frontier. Without the reader's yes, the frontier does not move.
- **SYNC-25** MUST: the frontier moves backward only by the reader's explicit choice, in one of two ways, each confirmed:
  - **"Move my progress back to here"**: frontier = the chosen point (for example after falling asleep with read-aloud on, or after someone else paged ahead). Reached units after the point are removed. Turns stamped past the new frontier collapse as for going back (B5). This is the one case in which a frontier decreases within a pass.
  - **"Start again"**: begins a new **reading pass** (SYNC-25a); the old pass's frontier and conversations are kept, not destroyed. This replaces "reset reading progress".
- **SYNC-25a** MUST: reading state belongs to a **reading pass** (data model §6, `passId`). A book has exactly one current pass per reader. Position, frontier and reached units are per pass. Turns, saved cards and boundary stamps record their pass; conversations from an earlier pass stay readable and attached to that pass, and enter context only in it. The first release designs this in (schema, stamps, "Start again"); showing earlier passes in the UI may come later.
  - **Basis** ([D26](../decisions/D26-review-fixes-and-sequencing.md)): the reading state carries a `generation`, bumped by "Move my progress back to here"; a new pass starts at 0. Reports, positions and "Mark as read" carry the **basis** they were captured under (pass id and generation). One captured under another pass or generation applies nothing: no span, session, reached unit or position (`stale-basis`; the current state is returned). A device that never saw the book read sends a null pass, which joins only the book's first pass at generation 0, so two first reads converge. Concurrent reading within one pass and generation still merges as before.
- **SYNC-25b** MUST: the server records **reading sessions** (data model §6, ReadingSession: user, book, pass, device, start, end, range read, medium) from reading reports, append-only. They feed the admin activity log (SRV-39a) and, later, reading statistics.
- **SYNC-26** MUST: reports and positions on an older content version are remapped with `remapPoint` before use. If remapping fails, the frontier does not move, the position is kept as last known, and the failure is logged (B12).
- **SYNC-27** MUST: listening counts as reading, for device read-aloud (AUD-44) and generated narration. Continuous playback is reported as reading spans: within a block from word timings or word callbacks where they exist; otherwise, and for stale sections, at the end of each block spoken. Scrubbing and chapter skips are jumps.
- **SYNC-28** SHOULD: for books with units, reading state records **reached units**: a unit is reached by a reading span inside it or by mark-as-read (input for the per-unit policy; see SO3).
- **SYNC-29** MUST: on a position conflict, the active device wins: a client rebases and retries only while that book is open on it and has moved since the base. A queued position from a book no longer open is dropped in favour of the server's, and the client offers "Go to where you were on this device" next time the book opens.

### 4.4 Offline in the Apple apps

- **SYNC-30** MUST: downloading a book fetches the offline package for one content version: the canonical text bundle, assets, contents and the metadata the engine needs. Audio is a separate, opt-in download per narration, with its size shown first.
- **SYNC-31** MUST: each download attempt is staged in its own location, verified file by file against manifest hashes, resumable after interruption, and promoted atomically (one directory swap and one local transaction). A copy is complete only after promotion.
- **SYNC-32** MUST: updating a downloaded book or narration never destroys the old copy first; it stays readable until the new one is promoted. Clients report which content versions they hold, so the server keeps them readable (LIB-46).
- **SYNC-33** MUST: staleness compares the held content version with the current one from the library API or its events. Unknown is never shown as stale. No per-book probes on library screens.
- **SYNC-34** MUST: local records, outboxes, cursors and listening state are keyed by owner. Downloaded library books may be stored once for several accounts on a device only while every account using them can access the book; private books are stored per owner (P7).
- **SYNC-35** MUST: what works offline: the library of downloaded books, reading, search in book, highlights, notes, bookmarks, the notebook, preferences, downloaded audio with read-along, and cached conversation transcripts (read-only). What needs the server: new conversation turns, voices, recaps, "who is this?" cards, explorer views, semantic search, import and new downloads. These show "needs a connection" and keep drafts.
- **SYNC-36** MUST: an expired session never locks the reader out of downloaded books or that owner's local data. Signing in again as the same owner resumes sync; as a different owner it is an account switch.
- **SYNC-37** MUST: downloads live in app storage the OS does not purge. A missing or corrupt file found on open marks the copy incomplete and offers a re-download. Storage-full gets its own message.
- **SYNC-38** SHOULD: downloads use the OS's background transfer service, so they continue while the app is suspended.
- **SYNC-39** MUST: removing a download never removes user data. Removing an account's data from a device warns when changes are unsynced.
- **SYNC-40** MUST: when an account loses access to a book (made private, deleted, account removed), its local package is purged at the next sync; the user's own records stay (P3).

### 4.5 Web app and book knowledge

- **SYNC-41** MUST: the web app uses the same `pull` and `push` with CAS and client ids, and keeps no persistent offline store (D16). During short outages it holds pending writes in memory with a visible "not saved" state and warns before closing.
- **SYNC-42** SHOULD: the server offers a light "changes available" hint stream (SSE) carrying only the latest change number, so open tabs and foreground apps pull promptly.
- **SYNC-43** MUST: in R1 no book knowledge (entities, facts, snapshots, passages, embeddings) is downloaded and no AI runs on the device. The offline package is canonical text and assets only.
- **SYNC-44** MAY (after R1): cache bounded "who is this?" cards and recaps for downloaded books, exactly as the boundary layer served them, each tagged with the boundary it was made for and never shown when the current boundary is lower. Nothing past the frontier is ever cached.

## 5. Invariants

This area enforces **B6** (main test owner), **RL5** (main test owner) and **P7** (main test owner), and also P1, P3, B1 (the frontier is server-computed; clients cannot write it), B5, B12 and R1.

| Id | Invariant |
|---|---|
| SYNC-I1 | Ownership is in the key of every local and server record, from day one; a stamp is not a key. |
| SYNC-I2 | Writes are ordered by server revisions and CAS only. No code compares client or server clocks to order writes. |
| SYNC-I3 | Absent is not erase. Only an explicit clear, delete or reset removes data. |
| SYNC-I4 | Creates and replays are idempotent per owner, id and mutation id. |
| SYNC-I5 | Tombstones persist locally until the server confirms them; a pull never overwrites a dirty record. |
| SYNC-I6 | The frontier is monotonic and moves only through reading spans, mark-as-read or a confirmed reset. |
| SYNC-I7 | No conflict silently loses reader-written text (section 7.2). |
| SYNC-I8 | A download is complete only after atomic promotion, and the old copy is never destroyed first. |
| SYNC-I9 | Unknown staleness is never reported as stale. |
| SYNC-I10 | Retries are bounded and sync is single-flight per owner. |

## 6. Interfaces and contracts

Payload sketches; field names are indicative.

```
Envelope  { type, id, ownerId, revision, deleted, updatedAt, changedByDevice?, body? }

pull      { expectedOwner, cursor?, types?, bookId?, limit? }
       →  { changes: Envelope[], nextCursor, hasMore }

push      { expectedOwner, mutations: Mutation[] }
Mutation  { mutationId, type, id, op: create | update | delete,
            baseRevision?, set?: { field: value }, clear?: [field] }
       →  { results: [{ mutationId, status: applied | conflict | rejected,
                        record?, reason?, permanent? }] }

reportReading { expectedOwner, reports: [{ reportId, bookId, contentVersion,
                kind: span | jump, from: Locator, to: Locator, via: reading | listening }] }
markReadUpTo  { expectedOwner, bookId, contentVersion, locator }
resetProgress { expectedOwner, bookId, confirmed: true }
       →  ReadingState

getPackageManifest { bookId, contentVersion? }
       →  { bookId, contentVersion, files: [{ path, kind, size, hash }], totalSize }
getPackageFile     { bookId, contentVersion, path, byteRange? } → bytes
```

Semantics:

- Results in a batch are independent; mutations to one record in one batch apply in order.
- The cursor is opaque. Change numbers may skip (records the user can no longer see are not listed).
- Package files are immutable per content version, so they are cacheable and resumable by byte range. The package reuses the library's canonical text bundle; audio files come from the Audio API with their sizes and hashes.

| Error | Meaning | Client action |
|---|---|---|
| `unauthorized` | session missing or expired | keep outbox; sign in again |
| `owner-mismatch` | session user differs from `expectedOwner` | stop the flush; treat as account switch |
| `cursor-expired` | cursor older than tombstone retention | full resync, keeping dirty records |
| `conflict` | stale `baseRevision`; carries the authoritative record | merge per policy, retry (bounded) |
| `rejected` | validation, size, unknown type, no access to book | show; do not retry if permanent |
| `unknown-content-version` | package or report for a version the server no longer has | re-download current version; report dropped (B12) |

## 7. Data model sketch

### 7.1 Record-type registration

Each synced type is registered once by its owning area: type name, body schema, server-owned fields, per-field merge strategy, delete-versus-edit rule, size limits, and whether clients may create it. Merge strategies: `rebase` (the local change is reapplied on the server's record), `keep-both`, `set-merge` (adds and removes relative to the base), `server-only`. Merges are pure functions with shared test vectors in `api/`, so the Swift and web engines behave identically.

### 7.2 Conflict policies

| Type | Policy |
|---|---|
| ReadingState | `position`: active device wins (SYNC-29). `frontier`, `reachedUnits`: server-only. |
| ListeningState | as position: active device wins (fields owned by [audio](audio.md), AUD-29). |
| Annotation | colour, kind, range: `rebase`; tags: `set-merge`; note text: `keep-both`. Edit versus delete: an edit with note text resurrects as a new record marked "restored"; otherwise the delete wins. |
| NotebookCard | as annotation; every free-text field `keep-both`; anchors and book ids `set-merge`. |
| Generated | text immutable after create; label `rebase`; delete wins (G4 applies unchanged). |
| Preferences | one document per scope (user, and per book); per-key `rebase`; explicit reset per key. |
| Collection (user-owned) | title and order `rebase`; members `set-merge`. |
| Conversation | title, archived: `rebase`; delete wins and tombstones its turns. |
| Turn | append-only, server-created, read-only to clients. |

**Release 1 simplification** (review C38, owner decision 2026-12-13): free-text fields marked `keep-both` are resolved **last writer wins per field**: the later push's text is kept, and the losing text is stored in the record's `history` (field, text, device, revision), visible from the record as "earlier versions" and restorable. No alternates UI and no client-side merge of text. After Release 1, `keep-both` with an `alternates` list and a resolve UI MAY replace it if conflicts prove common. Text is still never lost (NOTE-I6).

### 7.3 Server

| Record | Fields |
|---|---|
| Sync metadata (on every synced row) | `changeNumber`, `lastMutationId`, `changedByDevice` (display only) |
| UserChangeCounter | user, last change number |
| ProcessedReport | user, report id (retained for a bounded window) |
| ReadingState (extends §6) | `reachedUnits` (unit ids); position and frontier remapped together with the content version |
| Annotation, NotebookCard (extend §6) | `alternates`, `restoredFrom` |
| HeldContentVersion | user, device session, book, content version (for LIB-46) |

### 7.4 Apple apps (local)

| Record | Key | Fields |
|---|---|---|
| LocalRecord | owner, type, id | base, working copy, revision, dirty, deleted |
| OutboxEntry | owner, mutation id | record ref, op, attempts, state (`queued`, `in-flight`, `parked`, `failed`), last error |
| PendingReport | owner, report id | report |
| SyncCursor | owner | cursor, last pull |
| Download | book, content version, storage scope (shared or owner) | state (`staging` with attempt id, `complete`, `incomplete`), size, file hashes |
| AudioDownload | narration, section | track and timing hashes, size, state |
| AccessCache | owner, book | accessible, as of last library sync |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

Made here:

- **SD1. One change number per user** as the feed cursor, rather than cursors per type. One pull is complete and cheap.
- **SD2. Strict CAS with client-side merge**, rather than server-side field merging. It follows RL5 and the confirmed design (D09); drift between clients is controlled by shared merge vectors. Trade-off: two merge implementations, kept small in Release 1 because text fields are last-writer-wins with history.
- **SD3. Active device wins for position**, because no clock can order two devices; the frontier, built from reports, protects real reading progress regardless.
- **SD4. The frontier is built from reading spans** on the server, not from client-written positions (B1, B6).
- **SD5. Text conflicts stay on one record**, rather than duplicate records, so anchors and links stay single. In Release 1 the later write wins per field and the losing text goes to the record's history (review C38); alternates with a resolve UI are later.
- **SD6. Cached transcripts are readable offline; new turns are not queued**, because a queued question would be answered under a boundary the reader did not see when asking.
- **SD7. No AI and no book knowledge offline in R1** (SYNC-43).

Open, with recommendations:

- **SO1. Tombstone retention.** Recommend 365 days by default (configurable), then purge; older cursors get `cursor-expired` and a full resync.
- **SO2. Frontier tolerance and the mark-as-read threshold.** Recommend tolerance of about one screen of text and a threshold of one section, as config values tuned on real devices.
- **SO3. Reached units for per-unit books.** A single frontier point fits anthologies read out of order poorly. Recommend `reachedUnits` (SYNC-28); [boundary-and-context](boundary-and-context.md) must confirm B2 uses it.
- **SO4. Sign-out.** Recommend keeping local data with a clear "Remove this account's data from this device" action, warning on unsynced changes.
- **SO5. Change hints in R1.** Recommend the SSE hint stream (SYNC-42) for the web app and foreground apps. Push notifications to Apple devices need per-instance Apple credentials; leave them out.
- **SO6. KOSync-compatible progress endpoint** (after R1). Recommend position only, never frontier, since that protocol cannot report movement.

## 9. Lessons from v1

- The same revision protocol was built three times (positions, annotations, preferences). Build one engine first.
- Timestamp last-write-wins failed: device and server clocks cannot order writes. Revisions plus CAS fixed it.
- Ownership stamped on a row whose key lacked the owner leaked one account's audio position to another. Put the owner in the key.
- Null read as "erase" let a stale device wipe data, and opening a book re-stamped an old position over a newer one.
- Two index spaces (section and chapter) silently broke resume; one locator system removes the class.
- Concurrent downloads could publish a mix of two editions, and a cached hash hid staleness. Stage per attempt, validate inside the promotion, and use first-class content hashes.
- Lifecycle pulls, cross-tab coordination and owner checks arrived months late, and nothing had a real-device pass. Fake storage and stubbed servers were not enough.

## 10. Acceptance criteria and evals

1. **Conformance suite**: shared scenario files in `api/` run against the server and against each client engine: idempotent create, replayed mutation, stale update, delete versus edit, partial patch, explicit clear, cursor expiry, owner mismatch.
2. **Fault injection**: a proxy that drops requests, drops responses after commit, duplicates, reorders, delays, returns 5xx and 409 storms, expires the session mid-flush and switches owner mid-flight. Zero lost or duplicated records, zero cross-owner writes, bounded attempts.
3. **Multi-device simulation**: property-based runs of three to five simulated clients with random edits, partitions and reconnects. All converge to the same state; no reader-written text is lost; frontiers never decrease.
4. **Frontier**: deterministic tests that opening, restoring, resizing, popovers, apparatus reading and far jumps never advance the frontier; continuous reading and listening do; mark-as-read and reset behave as specified; remap failure leaves it unchanged.
5. **Downloads**: kill the app at every step of download and promotion; the previous copy always opens and the new one is either complete or absent. Updates keep the old copy until promotion. Resume continues from verified files.
6. **Account switching**: two accounts on one device with shared and private books; neither sees nor pushes the other's records; shared books are stored once; a private book is never readable by the other account.
7. **Real devices** (iPhone, iPad, Mac): airplane-mode flaps, background and foreground, low storage, OS background transfer, two devices racing on one note and one position, expired session offline. Run before every release.
8. Sync and offline reading pass with no AI provider configured (RL1).

## 11. Out of scope or later

- Offline mode in the web app (after R1; no server change needed, D16).
- Cached bounded cards and recaps offline (after R1, SYNC-44); on-device AI (not planned).
- Push notifications, KOSync endpoint, OPDS sync (after R1).
- Android client (after R1, same protocol).
- Shared or collaborative annotations, reading-group sync (after R1).
- Character-level merging of note text (not planned; keep-both is the policy).

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Change feed** | The per-user list of synced records changed after a cursor, in change-number order. |
| **Mutation** | A queued client change (create, update, delete) with a mutation id and base revision. |
| **Outbox** | A client's owner-keyed queue of mutations and reading reports not yet confirmed. |
| **Tombstone** | A deleted record kept as its envelope with `deleted` set, so deletes sync. |
| **Reading span** | A reported, contiguous movement in reading order; the only reading movement that advances the frontier. |
| **Offline package** | The manifest and hashed files of one content version, downloaded for offline reading. |
| **Alternates** | Conflicting versions of reader-written text kept on a record until the reader resolves them. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M08 Sync protocol, reading state, passes and activity log | SYNC-1 to SYNC-12, SYNC-21 to SYNC-25, SYNC-25a, SYNC-25b, SYNC-26 to SYNC-29, SYNC-41 to SYNC-44 |
| M32 Client sync engine and offline | SYNC-13 to SYNC-20, SYNC-30 to SYNC-40 |

### Built at M08 (2026-12-13)

- **SYNC-1**: one table, `sync_records`, holds every synced type, keyed by owner, type and id (SYNC-I1); ids are also unique per type across owners so SYNC-3 can refuse another owner's id. A type joins with a registration in `server/src/sync/registry.ts` (fields, merge strategy per field, immutable and clearable fields, open fields for preferences, the book field, a scope, a body limit). `GET /api/v1/sync/types` lists them for clients. M08 registers `preferences` (one document per user, or per user and book), `readingState` and `readingPass`; the last two are server-only, so pushing them is refused (`server-only-type`), which is also how conversation turns will be refused (SYNC-10).
- **SYNC-2, SYNC-11**: `GET /api/v1/sync/changes` with `expectedOwner`, an opaque cursor, `types`, `bookId` and `limit` (at most 500). **SYNC-42**: `GET /api/v1/sync/hints` is an SSE stream of `changes` events carrying only the latest change number.
- **SYNC-3 to SYNC-9, SYNC-12**: `POST /api/v1/sync/push`. Ids and mutation ids are 8 to 64 letters, digits, `-` or `_`; at most 200 mutations per push; a create into a scope that already has a live record answers `conflict` with that record (`scope-exists`) so the client adopts it. Rejections carry a reason such as `unknown-field:<name>`, `null-not-allowed:<name>`, `too-long:<name>`, `immutable-field`, `no-access`, `id-taken`.
- **Release 1 keep-both** (§7.2): a rebased update names `rebasedFrom`, the revision the client first edited. When a `keep-both` field was changed on the server after that revision, the text it replaces goes to the record's `history` (field, text, revision, device, time; the newest 50). The shared merge function `rebase` and its vectors are in `api/src/sync.ts` and `api/sync/merge-vectors.json`; the conformance scenarios are `api/sync/conformance.json`.
- **SO1**: tombstones are purged after `sync.tombstoneRetentionDays` (default 365) by the hourly job; a cursor before the newest purged change gets `410 sync.cursor-expired`.
- **SYNC-21 to SYNC-29** use reading routes rather than push: `GET /api/v1/books/{bookId}/reading` (revision 0 means not started), `POST …/reading/reports` (reports plus an optional `position` with the revision the device last saw), `…/mark-read`, `…/move-back` (confirmed, on the current revision) and `…/start-again` (confirmed, on the current revision). The state still flows out through the feed. Spans need no base revision because the frontier is a maximum; the position does (SYNC-29: a stale device gets `position: "conflict"` and rebases only while the book is open and has moved). Every report batch and mark-read carries its `basis` (SYNC-25a); a stale one gets `position: "stale"` and reports rejected with `stale-basis`, or `reading.stale-basis` for mark-read. The web client keeps each queued report with the basis it was captured under, sends one basis per batch, and after the reader closes the book never rebases or retries its position.
- **SO2**: the tolerance is `sync.frontierToleranceChars` (default 1500 counting characters). The web reader asks "Mark as read up to here?" on a jump the engine marks past the frontier, and again once per section while reading past it (the "one section" threshold).
  - Changed after the 2026-12-18 checkpoint, which found asking on every jump too eager (a fast scroll in scroll mode is a jump). The offer is no longer a modal and no longer comes on the jump itself. It comes once the reader keeps reading past the frontier: after a jump into a later section than the frontier's, or after spans that did not advance it, the reader moves three screens forward there or stays 45 seconds, and is still ahead. A screen counts once the page on screen starts at or after the end of the last counted one: a page turn in paged mode, a whole viewport of scrolling in scroll mode (short scrolls add up). Another jump starts the count and the wait again, and going back behind the frontier cancels them; it comes at most once per section. It is a panel above the footer with "Mark as read", "Not now" and "Don't ask again". "Don't ask again" clears the synced host preference `offerMarkRead`, which the Text and display panel turns back on. Whenever the page on screen is past the frontier, the footer shows "Mark as read up to here", so the explicit operation (SYNC-24) never depends on being asked. Nothing moves locally until the server answers: the reader says the progress now reaches the page only when the mark was accepted, says so when it was refused as stale (and shows the current state), and says so when it could not be saved.
- **SYNC-25**: "Move my progress back to here" sets the frontier and the position to the point and drops reached units that start after it. Turns are collapsed by the boundary computation (B5), so nothing is rewritten. "Start again" ends the pass record with its frontier, position and content version, and starts a new pass with no frontier.
- **SYNC-25b**: a reading session grows while the same sign-in session keeps reporting spans on one book, pass and medium, and closes after 30 minutes without one. Sessions hold points and percentages, never text.
- **SYNC-26**: a stored state on an older content version is carried down (`remapPoint` / `remapLocator`, direction `down`) when it is next read or written. Reports on an older version are carried down before use; if that fails nothing moves and the failure is logged (`reading.remap-failed`).
- **SYNC-28**: a span reaches every unit it overlaps; mark-as-read reaches every unit that starts at or before the point.
- **SYNC-41**: the web app keeps unsent reports and preference changes in memory, shows "Saving…" or "Not saved" in the reader, warns before closing while anything is waiting, retries network and server errors three times with jittered backoff, and flushes reading reports three seconds after the first one not yet sent (since M26; before, after the last movement, which steady listening never let happen) and when the page is hidden. Engine movements `open`, `restore` and `reflow` send nothing; `assistive` movements count as jumps until screen-reader reading can be told apart from navigation.
- **SYNC-43**: nothing to build: the server sends no book knowledge through sync. **SYNC-44** stays after Release 1.
- Processed report ids are kept 7 days; a report resent later is applied again, which can only repeat a maximum.
- **M26** adds `listeningState` (audio AUD-29): one per user and book, written by the listening device, every field `rebase` so the device that listened last wins (§7.2); `narrationId` and `ms` stay null for device read-aloud, and the locator is checked in `prepare`.
- **M09** adds `annotation` and `tag` (annotations-and-notebook "Built at M09") and two registry features: a `prepare` hook that checks a body against server data and fills server-only fields inside the push, and scopes that follow an update (a renamed tag must not take a live name: `scope-taken`).

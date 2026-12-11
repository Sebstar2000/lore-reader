# Audit 08: Offline reading and sync

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
Lore has one reader component fed by a source seam (BookSource, plus AudioSource). A network source reads from the API. An offline source reads a downloaded copy in IndexedDB (database v7). A fallback factory prefers the network and drops to a complete local copy when the device is offline, the request fails or the session expired, and it tells the user it did so.

Offline pieces:
- **PWA shell.** A manually registered service worker precaches a narrow, deterministic shell. It never touches `/api/`. A failed navigation is redirected to a public, client-only `/offline` route, with the book id in the hash for reader URLs.
- **Download.** The server builds an offline package (table of contents, sections, assets, content hash) and serves it in bounded slices behind a cheap manifest probe. Audio is a separate, opt-in download keyed by (narration variant, chapter), with a fingerprint over audio and timing hashes.
- **Storage layout.** The stores are book meta, sections, assets, resumable download tickets, audio variants, and owner-keyed outboxes for reading position, listening position and annotations.
- **Sync.** `startProgressSync()` drains the three outboxes on boot and on the `online` event. Reading and listening positions use server revisions with compare-and-swap: a push carries `baseRevision`, a stale one gets 409 with the authoritative row, and the client retries at most three times. Annotations add a client-generated id for idempotent creates, per-row revisions and tombstones. A shared mapping module converts between section index and the spoiler-scoping story-chapter index.
- **Ownership.** The current owner is remembered in localStorage. Outbox rows carry the owner in the key. Requests send an owner header that the annotation routes check, answering 409 if the account changed mid-flight.
- **Reader prefs.** Preferences are one document with a revision, mirrored to localStorage and pushed by a debounced, single-flight PUT with backoff.

## What worked well
- **One reader over a source seam.** The earlier duplicate offline reader was deleted and features are gated on capabilities. Online and offline behaviour cannot drift, and the offline bundle stays free of chat, audio and admin code.
- **Staged, atomic downloads.** Each attempt writes into its own staging namespace, then one transaction validates the attempt token, hash, version and exact section set and swaps it in. A good copy survives any interruption, and cancel and resume have clear semantics.
- **Server-issued revisions instead of clocks.** ADR-046 replaced ADR-036's timestamp last-write-wins after review showed client millisecond clocks and server second-resolution clocks cannot order writes. The fix generalised cleanly to audio positions, annotations and prefs.
- **Compare-and-set writeback.** A page turned during a push round trip is never clobbered by the response.
- **Idempotent creates and tombstones.** A stable client id with server uniqueness per user, book and client id makes lost responses and two-tab replay safe. Tombstones survive until the delete is confirmed.
- **Owner-keyed outboxes.** They separate two accounts on one device without wiping books. Downloaded books are not owner-scoped because the bytes are identical for everyone.
- **Staleness is cheap and honest.** A content hash is probed only for downloaded books, and a failed probe means "unknown", never "stale".
- **Test coverage.** There are about 12 offline test scripts: migration chain, ownership, launch routing, sync lifecycle, download, audio fingerprint. A built-bundle scan enforces the narrow offline closure.
- **An independent adversarial review** found real blockers before merge. The review log is a valuable record.

## What was painful or fragile
- **Identity leaked into a shared cache.** The service worker cached the framework's route-data response for `/offline`, which contained the signed-in user. After a sign-out or account switch, a stale identity could become the active owner. The fix was a synthetic, session-free payload, never storing live data.
- **Owner stamp is not owner key.** The first ownership design stamped an owner field on rows whose primary keys were just (book) or (book, variant). Accounts collided, one account's audio checkpoint leaked to another and dirty reading progress was lost. A later migration re-keyed by owner. The lesson: ownership must be in the key from day one.
- **Stale package hash.** The server cached its parse by manifest size and mtime, so a live re-ingest did not change the advertised hash. Staleness stayed invisible until the cache was invalidated on ingest success.
- **Concurrent downloads could publish a mixture of two editions.** The count-complete check was insufficient, which led to per-attempt staging and re-validation inside the promote transaction. The orphaned-staging case during a DB upgrade remains.
- **Audio fingerprint by size only.** Equal-size re-recordings were undetected until content hashes were used.
- **Null versus absent versus erase.** A local null meant "no opinion" but the endpoint read it as "erase". Opening a book re-stamped a resumed position and let a stale device beat a newer one from another device.
- **Index-space mismatch.** Section index and story-chapter index differ whenever a book has front matter. This silently broke resume until a shared mapping module and extra columns were added.
- **Navigation edge cases.** Client-side navigations never reach the worker, so route loaders needed a browser-only degrade path. Every failed navigation redirects and loses its target except for reader routes.
- **Platform quirks.** Home Screen and Safari have separate storage containers. A broad precache list failed Safari's `addAll` because of stray resource-fork files. `navigator.onLine` is unreliable. localStorage can throw.
- **Hover transforms trap fixed-position popovers.** Popovers had to be reparented to the body.
- **Gaps that closed late (WI-083).** Cross-tab locks, lifecycle pulls on foreground, and owner-header enforcement on progress routes were open for months. Nothing has had a real-device pass since the rebuild. All evidence is from fake IndexedDB, stubbed servers and bundle analysis.
- **Unthrottled per-book probes** fire on every library card mount.

## Invariants that must hold
1. The offline worker never caches or handles authenticated API traffic, and nothing session-derived goes into cache storage.
2. The offline library is reachable with no session, so an expired login never locks users out of downloaded books.
3. Every local write is keyed by owner. Every server write binds to the authenticated identity, never to a client-supplied one. A flush binds to the owner captured at its start.
4. Concurrency is ordered by server revisions plus local compare-and-set, never by comparing clocks. Conflicts return the authoritative row. Retries are bounded.
5. A stored copy is complete only when its meta record exists. Promotion is atomic and validated against edition hash and the exact expected set. Updates never destroy the old copy first.
6. Opening is not reading: a write must reflect user movement.
7. Absent is not erase. Clearing needs an explicit signal. Partial patches preserve other fields.
8. Creates are idempotent via a client id. Tombstones persist until confirmed. A pull never overwrites a dirty local row.
9. One definition maps reading locators to spoiler scope, shared by client and server. A non-story section maps only to the last story chapter at or before it.
10. Staleness unknown is never reported as stale. A storage-full error gets its own message.
11. Sync is single-flight per scope with a rerun request, and idempotent across tabs.

## Keep
- The source seam and capability gating, and the principle of one reader.
- Staged download, promote-in-one-transaction, content-hash resume.
- Server revisions with CAS and 409 carrying the authoritative row, applied uniformly to positions, annotations and prefs.
- Client ids for creates, and tombstones.
- Owner in the key, books shared across owners.
- The shared locator mapping, and the null versus absent semantics.
- Separate opt-in audio download with size shown first, and a content-based variant fingerprint.
- The review-log practice and the invariants list as a test checklist.

## Drop
- Timestamp last-write-wins (ADR-036) and the legacy unconditional write path when `baseRevision` is omitted.
- The legacy unowned namespace fallback and the owner remembered in localStorage.
- Service-worker route-data hacks (synthetic `__data.json`, redirect-to-shell routing) and the Safari precache workarounds. These are web-only.
- The Web Locks cross-tab layer, popover reparenting and the blob-URL lifecycle management.
- Per-card manifest probes on mount.

## Rethink
- **Native persistence.** Use a local store with owner-scoped tables and a real sync table, with files for audio on disk. This removes the browser's eviction risk, quota negotiation and the Safari versus Home Screen split, and makes background download native. Keep staging, but as a directory swap.
- **Identity.** Put the account in the Keychain, and put the owner and token in every request. Define an explicit account-switch policy: keep books, partition outboxes, and refuse a flush that spans an owner change.
- **Sync as a generic engine.** Adopt a single record model (key, owner, revision, dirty, tombstone, clientId) and one outbox driver for position, audio, annotations and prefs. This replaces four bespoke implementations. Consider pull-by-changed-since with a server cursor so lifecycle pulls (foreground, reconnect, push) are cheap and complete.
- **Conflicts.** Position conflicts need a policy beyond CAS retry: furthest-read versus last-moved, and whether jumping backward is intentional. Annotation notes need loss-averse handling (keep both) rather than silent overwrite.
- **Content versioning.** Make the content hash a first-class server-side field bumped by ingest, not derived from a cache. Package slices can become a plain manifest of files with hashes.
- **Spoiler scope.** The story-chapter index gates spoilers, so progress must be monotonic and server-validated. Decide whether that is separate from the resume position.
- **Real-device testing.** Plan for it from the start: eviction under pressure, background and foreground transitions, network flap, multi-device races. Treat fake-backend tests as insufficient.
- **Prefs.** Keep the document-plus-revision model, but fold it into the generic engine.

## Key sources consulted (file paths only)
- /home/user/lore/docs/architecture/offline-reader.md
- /home/user/lore/docs/log/2026-07-27-offline-overhaul-codex-review.md
- /home/user/lore/docs/log/2026-05-13-offline-pwa-prod-dogfood.md
- /home/user/lore/docs/decisions/ADR-031-offline-storage-split-stores.md
- /home/user/lore/docs/decisions/ADR-035-staged-atomic-offline-downloads.md
- /home/user/lore/docs/decisions/ADR-036-progress-sync-last-write-wins.md
- /home/user/lore/docs/decisions/ADR-038-offline-audiobooks.md
- /home/user/lore/docs/decisions/ADR-039-offline-ownership-and-write-provenance.md
- /home/user/lore/docs/decisions/ADR-046-progress-sync-revisions-cas.md
- /home/user/lore/docs/work/WI-083.md
- /home/user/lore/src/lib/stores/prefs.svelte.ts
- /home/user/lore/scripts/test-offline-*.ts (names only)

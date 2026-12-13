# Apple apps

Area spec. Native SwiftUI apps for iPhone, iPad and Mac, licensed MPL-2.0 (decision [D05](../decisions/D05-licence.md)). They are the main client: the place where Lore is read offline, listened to and annotated away from a desk. Requirement prefix: `APP-`.

## 1. Purpose and scope

The Apple apps are a native shell around the shared reading engine ([reading-engine](reading-engine.md)). SwiftUI owns everything except the rendered text: connecting to an instance, sign-in, the library, downloads, conversations, the notebook, audio, settings and accessibility. The engine runs in a WKWebView from local files and talks to the shell through a message bridge.

In scope: connecting to self-hosted instances and holding several accounts; sign-in ([D08](../decisions/D08-sign-in.md)); the library and storage management; the reader host and native chrome on each device class; conversations, notebook and audio UI; offline use through [sync-and-offline](sync-and-offline.md); settings; accessibility; localisation readiness ([D07](../decisions/D07-language-scope.md)); build, test and release. It also says what must stay portable for a later Android shell.

Not in scope: the engine's rendering and API ([reading-engine](reading-engine.md)), the sync protocol and local store schema ([sync-and-offline](sync-and-offline.md)), boundary computation ([boundary-and-context](boundary-and-context.md)), and audio generation ([audio](audio.md)).

## 2. Dependencies

**Foundation:** [product](../foundation/product.md), [architecture](../foundation/architecture.md) sections 6 and 8, [data model](../foundation/data-model.md) sections 2, 6, 8, 9 and 11, [invariants](../foundation/invariants.md).

**Contracts this area provides**

- **Reader host contract**: how a native shell loads the engine bundle, serves it book content from local files, and carries the bridge. Android reuses it later.
- **Native sign-in client**: the client half of the browser-based sign-in exchange in section 6.2.

**Contracts this area uses**

| Contract | Owner | Used for |
|---|---|---|
| Engine API and bridge messages | [reading-engine](reading-engine.md) | open, navigate, locate, decorate, preferences, read-along, events |
| Sync protocol and local store rules | [sync-and-offline](sync-and-offline.md) | change feed, push, outbox, downloads, owner keying |
| Canonical text API and import API | [library-and-import](library-and-import.md) | text packages, assets, content versions, upload and preflight |
| Conversation API | [conversation](conversation.md) | voice listing, turns over SSE, transcripts, export |
| Notebook and annotation API | [annotations-and-notebook](annotations-and-notebook.md) | cards, annotations, save to notebook, export |
| Audio API | [audio](audio.md) | narrations, audio tracks, timing tracks, listening state |
| Auth, users and admin API | [server-and-admin](server-and-admin.md) | instance info, sign-in, sessions, account deletion, export |

## 3. User stories

1. As a reader, I type my household's instance address, sign in with a passkey, and see the shared library.
2. As a reader with accounts on two instances (home and a book club), I switch between them. Neither sees the other's notes.
3. On a plane, I open a downloaded book, read, highlight, take notes and listen. Everything syncs when I land.
4. On my iPhone, the bars hide while I read. A tap on the right edge turns the page and a tap in the middle brings the bars back.
5. On my iPad, the conversation sits beside the book. A citation chip jumps the text to the cited passage and highlights it briefly.
6. On my Mac, I open two books in two windows and use the keyboard to page, search and change text size.
7. I listen with the phone locked, change speed from the lock screen, send audio to a speaker with AirPlay, and set a sleep timer for the end of the chapter. When I open the book, the current word is highlighted.
8. I see which books use how much space, and I remove the audio but keep the text.
9. As a VoiceOver user, I can reach every control, read the text and turn pages.

## 4. Requirements

### 4.1 Instances, accounts and connection

- **APP-1** MUST connect to an instance from a URL the reader enters. Before sign-in it MUST probe the instance-info endpoint (`GET /api/v1/meta`, SRV-58), confirm that the server is Lore, show the instance name, and check that the server's API version is in the app's supported range. If the versions do not match, it MUST say whether the app or the server needs updating.
- **APP-2** SHOULD accept a QR code shown by the web app ("Connect a device"). The code holds only the instance URL, never a credential.
- **APP-3** MUST hold several device accounts, on one instance or on several, with exactly one active at a time. Switching is two taps from the library.
- **APP-4** MUST require HTTPS with a certificate the device trusts in release builds (open decision APP-D3). TLS errors MUST be explained in plain language, with a link to the self-hosting guide. Certificate checks MUST NOT be bypassed in app code.
- **APP-5** MAY discover instances on the local network after R1.

### 4.2 Sign-in and credentials

- **APP-6** MUST support every sign-in method the instance enables (passkey, password, OIDC; D08) through the browser-based flow in section 6.2. Accepting an invite MUST work through the same flow.
- **APP-7** MUST store session tokens only in the Keychain, with this-device-only accessibility available after first unlock. Tokens MUST NOT be written to preferences, logs, crash reports or backups (P5).
- **APP-8** MUST send a device name with each new session so that the server's session list can show it. Signing out MUST revoke the session on the server when the server is reachable, and MUST delete the token locally in all cases.
- **APP-9** MUST offer account deletion and data export inside the app, using the server-and-admin API (P4). App Store rules require in-app deletion.

### 4.3 Library, collections and import

- **APP-10** MUST show the library (shared and private books, P2) with covers, title, contributors, profile, capability tier, reading progress and download state. It MUST support search, sort and filters, and work offline from the local store.
- **APP-11** MUST show collections (series in reading order, author works, lists) and open a collection-scoped conversation from them.
- **APP-12** SHOULD let a reader import a file from the Files picker, or by drag and drop on Mac and iPad, through the import API, including the preflight report and confirmation. A share extension is after R1.
- **APP-13** MUST show capability honestly. When a feature needs a tier the book lacks, or the instance has no AI provider configured, its entry point is disabled with a reason, never hidden without explanation (RL1).

### 4.4 Downloads and storage

- **APP-14** MUST download a book's text package (canonical text and assets for one content version) and, separately and opt-in, one narration's audio and timing tracks. The download size MUST be shown before an audio download starts.
- **APP-15** MUST use a background URLSession for downloads, so that they continue and resume after suspension, relaunch and network loss.
- **APP-16** MUST write each download into a staging directory, validate it against the expected content version and file hashes, and swap it in atomically. The old copy stays until the new one is complete (APP-I6).
- **APP-17** MUST provide storage management: per-book text and audio sizes, total use, remove text, remove audio, and remove all for an account. There MUST be a setting for downloads on cellular data. A storage-full error MUST get its own message.
- **APP-18** MUST show "update available" when the server has a newer content version for a downloaded book. It updates in the background or on request; anchors are remapped by the server (P3). An unknown version state is never reported as stale.
- **APP-19** MUST key every local store record, file path and cache entry by instance id and owner user id (D25, even with one account per device in Release 1), and downloaded book content by instance, book and content version. It MAY share the bytes between accounts on the same instance only when each account can access the book (P7).

### 4.5 Reader host and chrome

- **APP-20** MUST render every book through the engine in a WKWebView, from local files only, served by a custom URL scheme handler. Opening a book that is not downloaded first fetches its text package into an evictable cache, with progress shown, so there is one reading path (APP-D7).
- **APP-21** MUST block all network access from the web view (APP-I1).
- **APP-22** MUST pass the book's language and text direction, the reader's preferences, the decorations (annotations, the boundary marker, the read-along word) and the start locator to the engine, and act on its events (position, selection, taps, links, footnotes) as the engine API defines them.
- **APP-23** MUST provide chrome that hides automatically: a top bar (back, title, table of contents, search, conversation, notebook, settings) and a bottom bar (progress scrubber, location, time left in the chapter, and the player when audio is active). Chrome MUST respect safe areas.
- **APP-24** MUST support tap zones (previous, toggle chrome, next; mirrored for right-to-left books), swipe page turns in paged mode, and a "left-handed" option that makes both side zones turn forward. Taps on links, footnote references and selections take priority over tap zones.
- **APP-25** MUST offer these selection actions: highlight (with colour), note, ask about this passage, save to notebook, copy, "Explain this", and any reader tools declared by the book's facets (for example "who is this?", which in Release 1 opens the web card in a sheet; native explorer views are after Release 1). The tools come from server data (view types whose `surfaces` include `selection`, from the [explorer views](explorer-views.md) API), never from genre branches in the app. Whether the actions appear in the system edit menu or a custom bar is decided on devices.
- **APP-26** MUST ask "Mark as read up to here?" when a navigation jumps past the frontier by more than the threshold set in [sync-and-offline](sync-and-offline.md) (D03). Opening, restoring a window and moving because of a citation jump MUST NOT advance the frontier (B6).
- **APP-27** iPad: MUST support a side-by-side conversation or notebook pane beside the reader, Split View and Stage Manager resizing without losing the reading position, a two-page spread in wide landscape when the engine offers one, hardware keyboard shortcuts and pointer hover.
- **APP-28** Mac: MUST support a window per book plus a library window, a menu bar with the commands below, a Settings window, toolbar customisation, and window restoration. Two windows on the same book each keep their own view; the last one moved sets the reading position.
- **APP-29** MUST provide these keyboard shortcuts on iPad and Mac, listed in the system shortcut overlay: arrow keys and space (page), Shift-Space (back), Command-F (search in book), Command-plus and Command-minus (text size), Command-T (table of contents), Command-J (conversation), Command-B (bookmark), Command-L (library). A shortcut MUST NOT act while focus is in a text field.

### 4.6 Conversations

- **APP-30** MUST list the voices the server returns for the scope and boundary (B9), grouped by identity, with each voice's stances. The app never filters or adds voices itself.
- **APP-31** MUST stream turns over SSE, render text as it arrives, and support cancel. If the stream breaks, it MUST recover the stored turn from the server rather than keep a partial client copy.
- **APP-32** MUST show a persistent conversation header with the voice, a simulation label (S1), and the active boundary in the server's wording ("Grounded to chapter 7"). It MUST also show a boundary mode menu (`follow`, `furthest`, `whole`, `up-to-here`), with each override visibly marked (B8).
- **APP-33** MUST render citations as chips that open the cited range in the reader and flash it. A citation in another book of the scope opens that book. Outside knowledge MUST be visibly labelled (G3), and turns the server marks as collapsed MUST stay collapsed ("from later in the book", B5).
- **APP-34** MUST support compare answers: two columns on iPad and Mac, stacked on iPhone.
- **APP-35** MUST show past transcripts offline, read-only. Sending needs a connection: the app MUST NOT queue turns for later, because the boundary is computed at send time.
- **APP-36** MUST show a one-time notice before the first conversation on each instance: text from the reader's books and questions is sent to the AI providers the instance's admin configured.

### 4.7 Notebook

- **APP-37** MUST list, create, edit and delete notebook cards and annotations per book and across books, offline, with client ids. It MUST save answers and passages to the notebook, show the anchor status of each item (including orphaned, P3), and export through the share sheet in the formats [annotations-and-notebook](annotations-and-notebook.md) defines.

### 4.8 Audio

- **APP-38a** MUST offer device read-aloud through the system speech synthesiser with word highlighting (audio AUD-40 to AUD-45); this is the first audio feature in the apps (D18).
- **APP-38** (with generated narration, later) MUST play narrations with AVFoundation in a playback audio session for spoken audio. Background audio MUST keep playing after the reader closes, with a mini player in the library.
- **APP-39** MUST publish Now Playing information and handle remote commands (play, pause, skip back and forward by a configurable interval, previous and next chapter, rate) on the lock screen, in Control Center and on the Mac.
- **APP-40** MUST support AirPlay route selection, speeds from 0.5x to 3x with pitch preserved, and a sleep timer (a duration, or the end of the chapter).
- **APP-41** MUST handle interruptions and route changes: pause when headphones disconnect, and resume after an interruption only when the system says it should.
- **APP-42** MUST drive read-along. The native player owns the audio clock and maps time to block and word through the timing track. The engine paints the word and follows the text. When the reader scrolls away, following pauses and a "back to audio" control appears. Playback without timings MUST still play, seek and resume by time.
- **APP-43** MUST sync listening state and convert between audio position and locator only as the [audio](audio.md) spec defines.

### 4.9 Offline and sync

- **APP-44** MUST implement the client side of the sync protocol as [sync-and-offline](sync-and-offline.md) specifies: an owner-keyed local SQLite store, a single outbox driver for every synced record type, revisions with compare-and-swap (RL5), tombstones, and a pull on launch, on foreground, on reconnect and after a push.
- **APP-45** MUST let the reader read, annotate and listen to downloaded books with no network and with an expired session (APP-I5). Re-sign-in is prompted without blocking.
- **APP-46** SHOULD use background app refresh to pull changes and finish pushes. It MUST NOT depend on it.

### 4.10 Settings

- **APP-47** MUST provide settings for accounts and instances, reading preferences (synced per the data model), appearance (follow the system light or dark mode, or a fixed theme), audio (default speed, skip interval), downloads (cellular, storage), privacy (a statement that the app collects nothing) and About (version, engine version, server version, licences).

### 4.11 Accessibility

- **APP-48** MUST give every native control a VoiceOver label, trait and order. Focus MUST return to the trigger when a panel closes, and chapter changes MUST be announced.
- **APP-49** MUST keep the web view's content reachable by VoiceOver: no overlay may hide it, and VoiceOver's scroll gesture turns pages in paged mode. Text semantics are the engine's responsibility.
- **APP-50** MUST support Dynamic Type up to the largest accessibility sizes in native UI without clipping. Reading text size is a separate preference, with an option to follow Dynamic Type.
- **APP-51** MUST honour Reduce Motion (no animated page curls or slides), Reduce Transparency, Increase Contrast and Bold Text, and keep hit targets at least 44 points.
- **APP-52** MUST pass a VoiceOver and Voice Control pass on device before each release.

### 4.12 Notifications and localisation

- **APP-53** MUST NOT request notification permission in R1. When self-help check-ins arrive after R1, they MUST be local notifications scheduled on the device from synced check-in data. Self-hosted instances cannot send Apple push notifications without credentials that the project holds.
- **APP-54** MUST externalise all UI strings in string catalogs, with plural rules. Dates, numbers and durations MUST use system formatters, and layout MUST use leading and trailing edges. A pseudo-localisation build MUST run in CI. The UI is English only in R1 (D07).

### 4.13 Build and release

- **APP-55** MUST live in `apple/` as one Xcode project with one multiplatform app target (iOS, iPadOS, macOS) and local Swift packages: API client, local store and sync, reader host, audio, and UI features.
- **APP-56** MUST bundle a pinned engine build copied from `engine/` at build time, stamped with its version. The app MUST refuse to open the reader if the bridge handshake reports an engine API version it does not support.
- **APP-57** MUST generate or check its API client against the OpenAPI description in `api/`. A mismatch fails CI.
- **APP-58** CI on macOS runners MUST build for all platforms and run unit tests and UI tests. The UI tests run against a real Lore server started from a fixture data directory with public-domain books, with AI providers in replay mode. CI MUST also run a dependency licence check (D05).
- **APP-59** MUST ship through TestFlight to the App Store for iOS, iPadOS and macOS. Signing material lives in the CI secret store, never in the repository. Bundle id and team MUST be overridable in a local, uncommitted config file so that self-hosters can build their own copy.
- **APP-60** MUST include a privacy manifest declaring the required-reason APIs it uses, the "no data collected" privacy label, and an export compliance declaration that only standard encryption is used.
- **APP-61** MUST show MPL-2.0 notices with a link to the source, and the third-party notices (engine dependencies, OFL font licences) in About.

## 5. Invariants

**Foundation invariants this area enforces on the client:** B1 (the app sends a position, never a boundary), B5 and B8 (renders collapsed turns and the override header), B6 (opening is not reading), B9 (shows only server-listed voices), G3 and S1 (labels), P1 and P7 (owner binding and keying), P4, P5 (Keychain), P6 (no telemetry), RL1 (reading needs no AI), RL5 (revision-ordered sync).

**Area invariants**

| Id | Invariant |
|---|---|
| APP-I1 | The engine web view loads only local files from the app bundle and the local store. Any network request from it is blocked, and a test proves this. |
| APP-I2 | The app never computes, widens or caches a boundary for reuse. Boundary text, voice lists and turn collapse come from the server on each request. |
| APP-I3 | Every request, sync flush and local write is bound to the device account that was active when it started. Switching accounts cancels or finishes in-flight work for the old account. Nothing is pushed under another owner. |
| APP-I4 | No session-derived data is placed in any store shared between accounts. |
| APP-I5 | An expired or revoked session never locks a reader out of downloaded content. Local changes wait in the outbox for that owner. |
| APP-I6 | A downloaded copy is replaced only by a complete, validated copy. Interruption leaves the old copy usable. |
| APP-I7 | No third-party analytics, crash or advertising SDKs are included. |

## 6. Interfaces and contracts

### 6.1 Instance info (needed from server-and-admin)

An unauthenticated `GET instance info` returns: instance id, display name, server version, supported API version range, enabled sign-in methods, whether AI conversation is configured, and the URL of the web sign-in page. The app stores the instance id, so a changed URL for the same instance is recognised as the same instance.

### 6.2 Native sign-in (needed from server-and-admin)

The contract is defined once in [server-and-admin](server-and-admin.md) section 6 ("Device sign-in"); this section describes the app's side. The `redirect` value must be on the server's allowlist of app schemes, and the device name is sent at the code exchange.

Native passkey APIs bind to domains listed in the app's entitlements when the app is built. A self-hosted instance's domain is not known then. So the app signs in through the instance's own web sign-in page in a system web authentication session, where passkeys, passwords and OIDC all work for the instance's domain (APP-D2).

1. The app creates a PKCE verifier and challenge and opens `<instance>/sign-in?client=native&challenge=…&redirect=<app scheme>`.
2. After sign-in, the server redirects to the app's callback with a one-time code (single use, expires in 60 seconds or less).
3. The app exchanges the code and verifier, plus a device name, for a session token. The token is a bearer token, stored hashed on the server, listed and revocable like any session. Bearer requests are not subject to cookie CSRF checks.

Errors: method disabled, invite expired, code reused or expired, version mismatch.

### 6.3 Reader host bridge

The operations and payloads belong to [reading-engine](reading-engine.md). This area requires the following of the transport.

- **Envelope**: `{ v, id, kind: command | reply | event, type, payload }`, as JSON, through a script message handler with reply (engine to native) and an async JavaScript call (native to engine).
- **Handshake** on load: the engine reports its version and API version, and the host replies with the platform and capabilities.
- **Ordering**: commands are applied in order. Every command gets a reply or an error `{ code, message }`. Position events are coalesced, and at most about four are sent per second.
- **Content**: a custom scheme such as `lore-book://<instance>/<book>/<contentVersion>/…` serves section files and assets from the local store, and `lore-engine://` serves the engine bundle. An unknown path returns 404, never a network fallback.
- **Portability**: nothing WebKit-specific in the envelope, so an Android WebView host can carry it unchanged.

### 6.4 Internal app services (sketch; names are illustrative)

| Service | Operations |
|---|---|
| Accounts | add(url), signIn, switch(accountId), signOut, remove |
| Downloads | download(book, kind), pause, resume, cancel, remove, status stream |
| Player | load(narration, at locator or time), play, pause, seek, setRate, sleepTimer, currentLocator |
| Reader host | open(book, at), apply(preferences), decorate, readAlong(word), events stream |

## 7. Data model sketch

These are device-local records, kept apart from the synced records that [sync-and-offline](sync-and-offline.md) defines. They extend the foundation without changing it.

| Record | Fields |
|---|---|
| DeviceAccount | local id, instance id, base URL, instance name, server and API versions, user id, display name, Keychain reference, sync cursor, status (`active`, `signed-out`, `expired`) |
| DownloadRecord | instance id, book id, content version, kind (`text` or `audio` with narration id), state (`queued`, `downloading`, `staged`, `complete`, `failed`), bytes, `pinned` (kept) or `cache` (evictable), last opened |
| DeviceSettings | cellular downloads, skip interval, sleep timer default, follow text, left-handed taps, Mac window state. Not synced. |

Synced reading preferences remain the foundation's Preferences record.

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made in this spec**

- **APP-D1 Mac app: native SwiftUI, not Mac Catalyst.** Catalyst gives a Mac build of the iPad app almost for free, but it produces iPad-like menus, windows and keyboard handling, and it would be a second UI paradigm to maintain later. A multiplatform SwiftUI target shares nearly all code, and WKWebView, AVFoundation and the Keychain work the same on both. It gives proper menus, windows, Settings and keyboard handling, with platform-specific views only for chrome. Recommendation: native SwiftUI for the Mac in R1, and turn off "iPad app on Mac" availability.
- **APP-D2 Sign-in through the instance's web page with a code exchange** (section 6.2). Alternatives were native passkey APIs, which need domains known at build time and so do not fit self-hosting, and a native password form only, which leaves out passkeys and OIDC. Verify by a spike that passkeys work in the system web authentication session on all three platforms.
- **APP-D7 One reading path from local files.** Even online, a book's text package is fetched to the local store before the engine opens it. Text packages are small, and this removes the online and offline drift seen in v1.

**Open, with recommendations**

- **APP-D3 Plain HTTP.** Recommend HTTPS-only in release builds, with a self-hosting guide for a reverse proxy with automatic certificates or a private certificate authority installed on the device. HTTP stays allowed in debug builds only. Passkeys do not work without HTTPS anyway.
- **APP-D4 Local store library.** Recommend GRDB (MIT, verify) over SQLite rather than SwiftData or Core Data. The schema is defined by [sync-and-offline](sync-and-offline.md) and must be reproducible on Android, and a plain SQLite schema keeps that true.
- **APP-D5 Minimum OS versions.** Recommend the current major versions of iOS, iPadOS and macOS minus one at bootstrap. Fix the versions in the first app milestone.
- **APP-D6 App review.** App Review needs a working sign-in. Recommend that the project runs a review instance holding only worldwide public-domain books (C1, C2), with a reviewer account and review notes that explain self-hosting. Optionally, the app could bundle one public-domain sample book readable without a server. The age rating must account for AI-generated text (verify the current questionnaire). The review notes should explain that the app has no user-to-user sharing, so user-generated content moderation rules do not apply.
- **APP-D8 Order of platforms.** Recommend iPhone first, iPad in the same milestone, and Mac before R1. All three ship in R1 per the product definition.

## 9. Lessons from v1

- Put ownership in the storage key from the first schema. An owner field stamped on shared-keyed rows leaked data between accounts.
- Never put session-derived data in a shared cache. A cached identity survived sign-out.
- Use one reader over one content source. Duplicate online and offline readers drifted apart.
- Stage downloads and swap them atomically. Count-based completeness checks mixed two editions.
- Treat absent and erase differently. A null read as "erase" let opening a book overwrite newer positions.
- Code-split, lazily loaded reader parts broke offline. Ship the whole engine inside the app.
- Highlight painting differed on iOS WebKit. Test decorations on devices, not only on desktop.
- Every layout-changing setting must re-paginate and restore the reading anchor. Text input must never turn pages.
- Real-device testing came last and found late bugs. Plan it from the first milestone.
- Per-item staleness probes on every card render were costly. Batch them.
- The design started on the desktop and was never revisited. Design for the phone first, and treat iPad and Mac as native enhancements.

## 10. Acceptance criteria and eval expectations

1. A new device connects to an instance by URL or QR code and signs in with each enabled method (passkey, password, OIDC) on iPhone, iPad and Mac.
2. Two accounts on two instances: annotations made offline in each sync only to their own owner, including when the account is switched during a push (APP-I3, P7).
3. In airplane mode with an expired session, a downloaded book opens, accepts highlights and notes, and plays downloaded audio. Changes sync after sign-in.
4. A download killed mid-transfer, or interrupted by a forced quit, resumes. A failed update leaves the old copy readable.
5. A UI test shows the engine web view making zero network requests (APP-I1).
6. Opening a book and restoring a window never changes the stored position or frontier. A jump past the threshold prompts "Mark as read up to here?".
7. Conversation UI tests against replay cassettes cover: the simulation label is always visible; the boundary header matches the server's value after each override; collapsed turns stay collapsed; a citation chip opens and flashes the range, including in another book of a collection.
8. Audio keeps playing locked and in the background for 30 minutes. Lock-screen controls, AirPlay, rate and the sleep timer work. At 1x and 2x on the oldest supported device, the read-along highlight stays within one word of the audio.
9. A VoiceOver-only user can open a book, turn pages, make a highlight and send a question. Native UI at the largest Dynamic Type size has no clipped text.
10. The pseudo-localisation build shows no hard-coded strings.
11. CI is green on all platforms, and the licence check passes. TestFlight builds install on the real-device matrix (small iPhone, large iPhone, iPad with keyboard, Apple silicon Mac).

The app has no AI evals of its own. Boundary and grounding quality are tested by [quality-and-evals](quality-and-evals.md). This area tests that the UI shows faithfully what the server returns.

## 11. Out of scope, or later

- **After R1**: notifications for self-help check-ins (local only); explorer views in the apps (they follow [explorer-views](explorer-views.md)); "pause and ask" from the player; local network discovery; a share extension for import; widgets; Shortcuts and App Intents; Spotlight indexing; Handoff; CarPlay (needs an Apple entitlement); Apple Pencil annotations; watchOS and visionOS.
- **Android** (after R1), as a thin shell. To keep it cheap: the engine bundle and bridge envelope stay platform-neutral; the API client is generated from `api/`; the local store schema and sync rules live in [sync-and-offline](sync-and-offline.md), not in Swift; audio formats are playable on both platforms; and no product logic (boundary, voice availability, remapping) is written in the Apple shell.

## New terms for the glossary

- **Instance**: one running Lore server with its own users, library and data directory.
- **Device account**: a signed-in user on one instance, held on one device. A device can hold several.
- **Reader host**: the native component that embeds the engine, serves it local content and carries the bridge.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M30 Device sign-in and the Apple app shell | APP-1, APP-2, APP-4, APP-6 to APP-9, APP-47, APP-53 to APP-58 |
| M31 Apple reader | APP-10 to APP-13, APP-20 to APP-26, APP-29, APP-48 to APP-51 |
| M32 Client sync engine and offline | APP-14 to APP-19, APP-44 to APP-46 |
| M33 Apple conversations | APP-30 to APP-33, APP-35, APP-36 |
| M34 Apple notebook and read-aloud | APP-37, APP-38a, APP-39, APP-41 |
| M35 iPad and Mac | APP-27, APP-28 |
| M36 Release 1 hardening and App Store | APP-52, APP-59 to APP-61 |
| After Release 1 | APP-3, APP-5, APP-34, APP-38, APP-40, APP-42, APP-43 |

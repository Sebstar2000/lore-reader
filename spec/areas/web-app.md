# Web app

Area spec. Licence of the code it describes: AGPL-3.0 (`web/`, decision [D05](../decisions/D05-licence.md)).

## 1. Purpose and scope

The web app is the browser client for a Lore instance. A reader uses it to sign in, browse and import books, read, talk with voices, keep a notebook and listen. An admin uses it to set up and run the instance. It is online-only in R1 ([D16](../decisions/D16-web-online-only.md)) and uses only the public, OpenAPI-described API. It never reads the database or calls server internals.

In scope: first-run setup, sign-in and invite acceptance; library and import; the reader page that hosts the shared engine; conversation UI; notebook; the explorer host (in R1, "who is this?" cards and recaps); audio player with read-along; account settings; admin UI; responsive layouts; accessibility; performance; i18n readiness; framework criteria; testing.

Not in scope: rendering book text (the [engine](reading-engine.md) does that), boundary computation (the server does, B1), offline storage (Apple apps, [sync-and-offline](sync-and-offline.md)).

## 2. Dependencies

**Foundation:** [product](../foundation/product.md), [architecture](../foundation/architecture.md) (sections 6 to 8), [glossary](../foundation/glossary.md), [data model](../foundation/data-model.md), [invariants](../foundation/invariants.md).

**Contracts provided**

| Contract | Consumers |
|---|---|
| **Web route map and deep links**: stable URLs for a book at a locator, a conversation, a notebook card, an invite, first-run setup (section 6.1) | [server-and-admin](server-and-admin.md) (invite and setup links), [explorer-views](explorer-views.md) (links back into text), [conversation](conversation.md) (citation links in exports) |
| **Engine host (web)**: the browser implementation of the host side of the engine API: supplies canonical text and assets, preferences and decorations; receives events | [reading-engine](reading-engine.md) |
| **Explorer view host**: a panel and a full-page slot that render view types from the explorer views API | [explorer-views](explorer-views.md) |

**Contracts used**

| Contract | Owner | Used for |
|---|---|---|
| Auth, users and admin API; config; backups | [server-and-admin](server-and-admin.md) | setup, sign-in, sessions, invites, users, policies, backups, health |
| Canonical text API | [library-and-import](library-and-import.md) | sections, blocks, assets, TOC, in-book search, locator display |
| Import API | library-and-import | upload, preflight report, profile confirmation, importers |
| Job and lease protocol (status, cost estimates) | [ingestion](ingestion.md) | job lists, estimates, cancel |
| Engine API | [reading-engine](reading-engine.md) | rendering, navigation, decorations, read-along |
| Sync protocol | [sync-and-offline](sync-and-offline.md) | reading state, annotations, cards, preferences |
| Conversation API | [conversation](conversation.md) | voice listing, turns (SSE), transcripts, export |
| Notebook and annotation API | [annotations-and-notebook](annotations-and-notebook.md) | notebook views, export |
| Explorer views API | [explorer-views](explorer-views.md) | "who is this?", recaps, later views |
| Audio API | [audio](audio.md) | narrations, tracks, timings, generation |
| Provider configuration, budgets, spend | [ai-providers](ai-providers.md) | bindings, test buttons, budgets |

## 3. User stories

1. As a new admin, I run the container, open the printed URL, create my account and read a sample book within ten minutes, with or without AI configured.
2. As an invited member, I open an invite link, register a passkey and land in the shared library.
3. As a reader on a phone, I read in paged mode with auto-hiding chrome, select a sentence and ask the book about it without losing my place.
4. As a fiction reader, I talk with a character who has appeared, see "Grounded to chapter 7" in the header, and tap a citation to see the passage.
5. As a reader who went back to reread, I see turns from later in the book collapsed, not quoted back to me.
6. As a philosophy reader, I ask the author across a Stoic collection, compare two books on one question, and save the answer to my notebook.
7. As a reader, I export my notebook as Markdown, review my signed-in devices and revoke one.
8. As an admin, I bind the chat role to a local model, press "Test", set a monthly budget and see a cost estimate before extraction runs.
9. As an admin, I disable a voice for one book and turn off "as portrayed" interviews library-wide.
10. As a screen-reader or keyboard-only user, I can do every one of the above.

## 4. Requirements

### 4.1 General

- **WEB-1** MUST use only the public API. Any data the app needs that the API lacks is added to the owning area's contract, not fetched another way.
- **WEB-2** MUST be online-only in R1: no service worker, no offline cache of books or user data (D16).
- **WEB-3** MUST create and change user-owned records (reading state, annotations, notebook cards, preferences, user collections) through the sync protocol with client-generated ids, holding unsent changes in memory only. A web offline mode can then be added later without server changes.
- **WEB-4** MUST show, on every page, a "Source code" link to the exact running version (AGPL-3.0 section 13).
- **WEB-5** MUST make no request to any origin other than the instance (no CDNs, web fonts, analytics or error reporters) (P6).
- **WEB-6** MUST render model output and user text as a sanitised Markdown subset (paragraphs, emphasis, lists, quotations, citation markers). Raw HTML from any source is never inserted. Built at M03 without citation markers: citations arrive as structured stream events (CONV section 6.3), and the conversation dock renders them with the turn at M14.
- **WEB-7** MUST work with no AI provider configured (RL1). AI entry points are hidden or disabled with a one-line reason ("AI isn't set up on this instance", "This book isn't processed for this yet").
- **WEB-8** MUST show each refusal the server returns (budget RL3, boundary fail-closed B12, voice unavailable B9, safety) as a visible, plain message, never as an empty reply or a spinner.

### 4.2 First-run setup, sign-in and invites

- **WEB-9** When the server reports that no admin exists, MUST offer only the setup flow, opened with the one-time setup token from the server's logs (SRV-15, SRV-D4): confirm the instance URL (with the server's check that origin, cookie flags and OIDC redirect agree), create the first admin with a passkey or password, optionally bind providers per role with a "Test" button or skip ("Reading works without AI"), optionally enable public-domain importers, optionally import a bundled sample book. It ends in the library. The optional steps and passkeys join with the milestones that build what they configure (sample book M05, provider bindings M10, importers M20, passkeys M28); until then setup creates the admin with a password (SRV-16).
- **WEB-10** Sign-in MUST offer passkeys (with browser autofill where supported), password, and OIDC when configured (D08). Messages MUST NOT reveal whether an account exists. Password sign-in is built at M03, passkeys at M28 and OIDC after Release 1.
- **WEB-11** Invite acceptance MUST show the instance name and the role granted, let the invitee choose a sign-in method and display name, and handle expired or used invites with a clear message.

### 4.3 Library and import

- **WEB-12** MUST show the library as a grid or a list (remembered per user), with sort, filters (collection, profile, reading status, capability tier, private or shared) and search over titles, contributors and collections.
- **WEB-13** Book cards MUST show cover, title, contributors, progress, a private marker and, for public-domain books, the rights label (C3). A book page adds profile, boundary policy, per-facet capability status, narration status, conversations and notebook.
- **WEB-14** MUST show collections (series in reading order, author works, reading lists) and a "continue reading" row.
- **WEB-15** Import MUST support multiple files, show upload progress, then present the preflight report: detected format and structure with confidence and warnings, proposed profile and facets, boundary policy, rights label and visibility. The reader confirms or edits the profile before the book becomes readable.
- **WEB-16** Any AI processing offered after import (embedding, extraction, narration) MUST show its cost estimate and budget impact before it can be started (RL3).
- **WEB-17** When an admin has enabled importers, MUST offer catalogue browsing and search per source, show each book's rights label and source, and import with the same preflight review.

### 4.4 Reader page

- **WEB-18** MUST host the engine through the engine API only, in one reader component used by every route that shows book text.
- **WEB-19** Reader chrome MUST include: back to library, book and section title, a progress scrubber with derived location (section, percentage, time left), and buttons for table of contents, search, settings, notebook, conversation and audio. On phones the chrome auto-hides and respects safe areas.
- **WEB-20** The settings panel MUST offer named steps rather than free sliders: text size, font (including Atkinson Hyperlegible, Lexend and OpenDyslexic, each named in its own face, all self-hosted under OFL), weight, line, paragraph and letter spacing, alignment, width, paged or scroll mode, themes (light, dark, sepia, high contrast, true black, plus "follow system"), presets, and reset, with a live preview of the current book's text. Changing a setting keeps the reading position.
- **WEB-21** The table of contents MUST mark apparatus sections and units, show the current section, and never show headings beyond what the book's structure makes public (titles are public; nothing extracted). A reading preference **"hide chapter titles I have not reached"** (Release 1, owner decision 2026-12-13) MUST show unreached sections by number only, in the table of contents, the running header, search results and section announcements; it defaults on for `progressive` books and off for `open` books. The Apple apps honour the same synced preference. This is the one rule for unit titles too (an essay, a letter): like a table of contents, a unit's title is public everywhere, including on a question asked about a unit the reader has not reached, unless this preference hides it; then the unit is shown by kind and label. Other documents point here.
- **WEB-22** Search in book MUST list results with context. Under a progressive or per-unit policy, hits past the boundary are hidden by default behind one line, "Matches later in the book are hidden", with no count and no snippet; the reader may reveal them by an explicit choice ("Show matches later in the book"), which is a reading action and changes nothing else (BND-17, ENG-38).
- **WEB-23** Selection MUST offer: highlight (several colours), note, bookmark, copy, save to notebook, and "Ask about this passage" when AI is available. Footnote references open popovers.
- **WEB-24** When the engine reports a jump far past the frontier, MUST ask "Mark as read up to here?" and send the answer as the sync protocol defines; otherwise the frontier does not move (D03, B6).
- **WEB-25** Keyboard shortcuts (page turn, size, TOC, search, dock) MUST never fire while focus is in an input or editable field, and MUST NOT override browser zoom.

### 4.5 Conversation UI

- **WEB-26** The conversation dock MUST open beside the text on desktop, as a resizable panel (with a non-drag alternative), and as a full-height sheet over the text on phones, with the reading position kept underneath.
- **WEB-27** The voice picker MUST list only the voices the conversation API returns for the current scope and boundary, grouped by identity, with the stances valid for each. It MUST NOT show counts, placeholders or greyed entries for voices not yet available.
- **WEB-28** Turns MUST stream as they arrive, with stop and retry. Screen readers get one announcement when a turn completes, not one per token.
- **WEB-29** Citations MUST render as markers. Activating one opens a citation peek showing the cited text, with "Go to passage". Going there highlights the range briefly and offers "Back to where I was".
- **WEB-30** The conversation header MUST show the persistent simulation label (S1), the active boundary in reader terms ("Grounded to chapter 7", "Whole book") and the boundary mode with its overrides (follow, use my furthest point, whole book, only up to here, as the book's policy allows) (B8). Choosing "whole book" asks for confirmation.
- **WEB-31** Turns the server marks as beyond the current boundary MUST be collapsed into one row ("From later in the book"), expandable only after a warning (B5).
- **WEB-32** MUST visibly label outside knowledge (G3), paraphrase relabelled by the quote check (G2), signposted forward references in open books, and safety replies with the instance's configured resources (S4).
- **WEB-33** Any assistant turn MUST be savable to the notebook as an `answer` card with its citations.
- **WEB-34** The compare view MUST show one question answered for two books side by side (stacked with tabs on phones), each column with its own boundary header and citations.
- **WEB-35** MUST list conversations per book and per collection, with resume, rename, delete and export.

### 4.6 Notebook, explorer and audio

- **WEB-36** Notebook views MUST exist per book and across books, filterable by card kind, tag and book, with editing of idea and practice cards, and orphaned or moved anchors shown with their status (P3). Export offers the formats the notebook API provides (at least Markdown and JSON).
- **WEB-37** In R1 the explorer host MUST show "who is this?" cards (from a name selection or a "people so far" list) and a recap ("Previously in this book") offered on resume. Both are refetched whenever the boundary changes. After R1 the host renders full explorer views from view definitions.
- **WEB-38** The audio player MUST offer play and pause, skip back and forward by sentence or paragraph, speed, section navigation, a sleep timer, word-level read-along through the engine, a "follow along" toggle, and lock-screen controls through the browser media session. Listening state syncs.
- **WEB-39** The player MUST offer device read-aloud (audio AUD-40 to AUD-45) for every book in a language the browser has a voice for. Once generated narration exists (later, D18): where no narration exists, the player MUST say so and, if the reader may start one, show the cost estimate first.

### 4.7 Account settings

- **WEB-40** MUST let a user manage display name and sign-in methods (add or remove passkeys, change password, link OIDC), list sessions with device name and last seen, revoke one, and revoke all others.
- **WEB-41** MUST offer data export (request, progress, download) and account deletion with re-authentication and a typed confirmation (P4).
- **WEB-42** MUST show the user's own AI spend against their budget.

### 4.8 Admin UI

Visible only to admins; the server enforces every check, and the UI hides admin entry points from members.

- **WEB-43 Users and invites**: create invite links with role and expiry, copy and revoke them, list users, change role, disable, reset sign-in methods.
- **WEB-44 Library**: list all books with owner, visibility, profile, capability tiers and storage use; edit profile, facets and default boundary policy; re-import; delete. Private books show only size and owner (LIB-36, SRV-40), never metadata, content or user data (P2).
- **WEB-45 Providers**: a binding per AI role with provider, model and settings; secret fields are write-only (never displayed after save, P5); a "Test" button per role that reports success, latency and model, or the error.
- **WEB-46 Budgets and spend**: instance and per-user budgets by period, current spend, recent refusals, spend by role.
- **WEB-47 Jobs**: queue and history with progress, cost estimate and actual cost, cancel and retry; connected workers.
- **WEB-48 Content and voice policy** (D04, D22, S6): disable voices, stances or profiles per book or library-wide; switch off first-person voices for living authors and living public figures; enable voices for accused or convicted people per book; edit an entity's real-person classification; set crisis resources. Any screen that lists a book's entities, classifications or policy roles MUST show a spoiler warning and require a click to reveal, per book (review A12), because admins are usually readers too.
- **WEB-49 Backups**: schedule and retention, list, run now, and restore instructions (no download; SRV-52). Destructive actions show the backup they will take first (RL6).
- **WEB-50 Health**: version, schema status, data directory writability, configuration checks, provider reachability, disk use, worker status.

### 4.9 Responsive layout, accessibility, performance and i18n

- **WEB-51** Layouts MUST be built mobile-first for three window classes: compact (phones), medium (tablets, small windows), expanded (desktop). Panels are bottom sheets on compact, overlays or side panels on medium, docked beside the text on expanded.
- **WEB-52** MUST meet WCAG 2.2 level AA on every page, including: landmarks and a skip link; full keyboard operation with visible focus not obscured by sticky chrome; focus moved into and returned from every panel, sheet and dialog; live regions for section changes and completed turns; target sizes of at least 24 by 24 CSS pixels; non-drag alternatives for the scrubber and dock resize; text scaling to 200 percent and reflow at 320 CSS pixels without loss; contrast checked for every theme; reduced motion honoured; accessible authentication (paste allowed, passkeys, no cognitive tests).
- **WEB-53** MUST meet these budgets, measured against a local instance with a mid-range phone profile and simulated 4G: Largest Contentful Paint at most 2.5 s for library and reader chrome; Interaction to Next Paint at most 200 ms; Cumulative Layout Shift at most 0.1; initial JavaScript for the library at most 150 KB compressed. The engine, conversation dock, audio player, explorer host, admin UI and accessibility fonts load on demand.
- **WEB-54** MUST externalise every UI string with plural and number rules from the start (D07), use locale-aware dates and numbers, use logical CSS properties so right-to-left layouts are possible, set `lang` and direction from the book's language for book content, and pass a pseudo-locale test. R1 ships English only.
- **WEB-55** SHOULD provide a web app manifest so phones can add the app to the home screen, without offline behaviour.

### 4.10 Framework and testing

- **WEB-56** The framework MUST meet the criteria in section 8 (WEB-O1).
- **WEB-58** MUST (Release 1) offer **"Where was I?"**: when a reader opens a book they have not opened for some days (default 3, a preference), offer a short bounded recap of the story or argument so far, built from the latest in-bounds recap or argument-state snapshot and the reader's own recent highlights, ending at the reader point. Dismissable; never shown automatically again for that opening. Uses no model call when a snapshot exists.
- **WEB-59** MUST (Release 1) offer **"Explain this"** on a selected word or short phrase: first the browser's or platform's dictionary lookup where available, then a one-tap, book-aware gloss of the word or reference (an allusion, an archaic term, a historical name) from the book voice in a tutor stance, bounded like any conversation (CONV-47).
- **WEB-57** MUST have component tests for every interactive component, end-to-end tests with Playwright against a seeded test server, and automated accessibility checks (section 10).

## 5. Invariants

**Foundation invariants this area enforces or must not break:** B1 (sends position only, never a boundary), B5 (never sends history; shows collapse), B6 (opening or peeking is not reading; WEB-24, WEB-29), B8 and S1 (WEB-30), B9 (WEB-27), G2 and G3 (WEB-32), P1 (never sends owner ids), P2 (WEB-44), P4 (WEB-41), P5 (WEB-45), P6 (WEB-5), P7 (WEB-I4), RL1 (WEB-7), RL3 (WEB-8, WEB-16), RL6 (WEB-49), C3 (WEB-13), S6 (WEB-48).

**Area invariants**

| Id | Invariant |
|---|---|
| WEB-I1 | One reader component hosts the engine for every route that shows book text. |
| WEB-I2 | Bounded data (voices, cards, recaps, search beyond the boundary, conversation turns) is never reused after the boundary changes; it is refetched. |
| WEB-I3 | Nothing the UI shows reveals the existence, count or name of anything beyond the boundary, unless the reader has expanded it explicitly. |
| WEB-I4 | No user data is kept in durable browser storage. The only allowed items are a device id and per-device UI settings, keyed by user id and cleared at sign-out. |
| WEB-I5 | No raw HTML from books, users or models is inserted into the page. |
| WEB-I6 | No page outside the public list in [architecture](../foundation/architecture.md) section 8 renders without a session. |
| WEB-I7 | Typing in an input never triggers a reader shortcut. |

## 6. Interfaces and contracts

### 6.1 Route map and deep links (provided)

Paths are illustrative; the building session fixes them once and keeps them stable.

| Route | Purpose | Public |
|---|---|---|
| `/setup` | first-run setup (only while no admin exists) | yes |
| `/sign-in`, `/invite?token={token}`, `/reset?token={token}` | sign-in, invite acceptance, reset link (fixed at M03; the server issues these links) | yes |
| `/` , `/collections/{id}`, `/books/{id}` | library, collection, book page | |
| `/read/{bookId}?at={blockId}.{offset}` | reader at a locator | |
| `/read/{bookId}?range={start}..{end}` | reader with a range highlighted (citations) | |
| `/conversations/{id}`, `/compare/{id}` | conversation, compare view | |
| `/notebook`, `/notebook/{bookId}`, `/notebook/cards/{id}` | notebook | |
| `/explore/{bookId}/{viewType}` | explorer view (after R1) | |
| `/account/...`, `/admin/...` | settings, admin | |

Links use book ids, never slugs, so renames do not break them; the slug may appear for readability and is ignored on resolution. A locator that no longer resolves after re-import is remapped through the canonical text API, or the reader opens at the nearest point with a notice.

### 6.2 Engine host (provided to the engine)

The web app implements the host side of the engine API owned by [reading-engine](reading-engine.md): it fetches sections and assets and passes them in (the engine has no network access), supplies preferences and decorations (highlights, read-along, boundary marker, temporary citation highlight), and handles the engine's events (position, selection, taps, footnotes, large jumps). Position events are forwarded to the sync protocol only when they represent reader movement as defined by [sync-and-offline](sync-and-offline.md).

### 6.3 Conversation stream handling (used)

The web app handles every event type the conversation API defines for a turn stream (boundary, voice, text, citation, label, reset, safety, error, done; CONV §6.3) and fails visibly on an unknown type. A dropped stream shows "Connection lost" with retry; it never shows a partial answer as complete.

### 6.4 Error mapping

| Server response | UI behaviour |
|---|---|
| no session | go to sign-in, return afterwards |
| forbidden (role) | "You don't have access"; admin entry points hidden |
| voice unavailable (B9) | refresh the voice picker; explain the voice is not available at this point |
| boundary not computable (B12) | "Can't work out what you've read yet" with a retry; no answer shown |
| budget or cap (RL3) | name the budget hit and who can raise it |
| capability missing | name the missing tier and, for permitted users, the action and its estimate |
| sync conflict (RL5) | apply the returned record; for notes, show both versions as the sync spec defines |

## 7. Data model sketch

The web app owns almost no data. Refinements:

| Record | Field | Meaning |
|---|---|---|
| Preferences (user level) | `libraryView` | `grid` or `list` |
| Preferences (user level) | `dockSide`, `dockWidthStep` | dock placement on expanded layouts |
| Session | `deviceName` | derived from the browser and platform at sign-in, editable |
| Browser storage (per device, keyed by user id) | `deviceId`, `imagesShown` per book, last library filters | not synced; cleared at sign-out (WEB-I4) |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made**

- **WEB-D1 Writes through the sync protocol** (WEB-3). Options: plain REST writes, or sync push with client ids. Sync push costs a little more now but gives one conflict path with the Apple apps and makes a later offline mode additive. Chosen.
- **WEB-D2 Mobile-first chrome** (WEB-51). The old app was desktop-first and bolted on phones; the target readers are on phones and tablets.
- **WEB-D3 Sanitised Markdown subset for rendered text** (WEB-6). Closes model-output injection without losing lists and emphasis.
- **WEB-D4 Citation peek before navigation** (WEB-29). Jumping to an earlier citation would move the position and, under progressive policy, lower the boundary and collapse turns mid-conversation. A peek shows the text first and makes the jump a deliberate choice.

- **WEB-O1 Framework: SvelteKit** (made at M03 after the spike, 2026-12-13). SvelteKit 3 with Svelte 5 (MIT), built with its Node adapter for the build output only: the Lore server loads the built app and mounts it as the handler for every path outside `/api/` and `/healthz`, in the same process (`server/src/web/mount.ts`). The spike confirmed: server rendering with per-request state (`locals`, no module-level stores); forms that work with scripts off (SvelteKit form actions with progressive enhancement); a custom element hosted cleanly; an SSE stream consumed with `EventSource`; code split per route (about 50 KB of compressed JavaScript for every M03 route together). Page code reaches data only through the public API (WEB-1): the server hands each page request a caller that reaches its own API on loopback with the browser's cookie, origin and address. Findings that changed other specs: SvelteKit's bootstrap is one inline script, allowed by a per-response nonce, and its route announcer has one inline style attribute, allowed by its hash (SRV-73); the referrer policy is `same-origin` rather than `no-referrer`, because browsers send `Origin: null` on form posts under `no-referrer`, which the CSRF rule (SRV-27) must refuse.
- **WEB-O2 Component primitives** (M03). The M03 pages need only fields, buttons and alerts, which are Lore's own small components (`web/src/lib/components/`). The headless primitives library for dialogs, menus, sheets and popovers is added with the first of those (M05 or M07): Bits UI (MIT) is the first candidate, checked then against the Content Security Policy (no inline style elements) and the accessibility gate.

**Open**

- **WEB-O1 Framework** (made above; kept for the record). Criteria: TypeScript throughout; server rendering with streaming and hydration that never shares per-request state; runs as a request handler inside the Lore Node server process (one container, one process; no edge runtime or second server); SSE consumption; forms that work before scripts load (sign-in, setup); hosts a web component (the engine) cleanly; code splitting per route and per panel; permissive licence (D05); active maintenance; small runtime. Candidates: SvelteKit with its Node adapter (MIT, verify), React Router framework mode (MIT, verify), SolidStart (MIT, verify). **Recommendation:** SvelteKit, mounted as a handler in the server, for its small bundles and the team's experience; confirm with a one-day spike that mounts it in the server, hosts the engine and streams a turn.
- **WEB-O2 Component primitives.** Recommendation: a headless, accessible primitives library for dialogs, menus, sheets and popovers (licence permissive, verify), with Lore's own styling; no heavy design kit.
- **WEB-O3 Server rendering of book text.** Recommendation: server-render the reader chrome and table of contents only; the engine renders text on the client. Revisit if the engine supports server output and LCP misses its budget.

## 9. Lessons from v1

- A single reader component with a source seam and a static test stopped drift; a 1,800-line monolith mixing paging, selection, dock and audio did not scale. Keep one host component, decomposed into shell, panels, dock and engine host, each tested.
- Preferences held in a shared module-level store broke server rendering and leaked across requests; per-request state is a framework criterion.
- Desktop-first layouts with hand-tuned viewport arithmetic made phones an afterthought; a blurred sticky header trapped fixed-position panels.
- Accessibility was asserted, not tested: dismiss layers ignored keys and no screen-reader pass was done. Make it a gate.
- Named-step settings, a live preview with real text, presets and own-face font names worked well; a long tail of saturated palettes did not.
- Chat was reachable only from a toolbar button, with no boundary indicator in the dock. Make the dock persistent and show the boundary.
- The client sent conversation history and the server trusted it, so turns from a later point could return after going back.
- Provider blocks and quota errors surfaced as messages, not empty replies; keep that.
- Admin access by per-handler convention and personal emails in committed config caused risk and redeploys; first-run setup, invites and a router-level guard replace them.
- Mismatched origin, redirect URI and cookie flags were the commonest post-deploy failure; setup and health now check them.
- An explorer of unprioritised lenses with emoji icons added surface without value; R1 ships two bounded cards.

## 10. Acceptance criteria and eval expectations

Acceptance criteria that use words rather than numbers here (for example "conservative", "a multiple of its estimate", rate limits, "mid-range phone", "clear message") MUST be given numbers by the milestone that builds them, recorded in this section in the same change (review 3.4).

1. From `docker run` on a fresh data directory, a tester completes setup and opens the bundled sample book in under ten minutes, with providers skipped.
2. With no provider configured, every reading, annotation, notebook and audio-playback flow passes; every AI entry point shows its reason (RL1).
3. End-to-end tests with Playwright run in Chromium, WebKit and Firefox, at phone, tablet and desktop sizes, against a test server seeded from `fixtures/` with provider record and replay, and cover: setup, invite, passkey (virtual authenticator) and password sign-in, import with preflight, reading in both modes, annotations, search, conversation with citations, compare, notebook export, audio read-along, account export and deletion, and each admin section.
4. Boundary tests on the *Strange Case of Dr Jekyll and Mr Hyde* fixture: after going back, later turns are collapsed and absent from the next request's context (checked through the server's context trace); the voice picker and "who is this?" cards never name an entity first present beyond the boundary; search beyond the boundary shows no snippet until expanded.
5. Open-policy tests on the Stoic collection fixture: forward references are labelled; compare shows two boundary headers.
6. Automated accessibility checks (axe-core, MPL-2.0, test-only) report no serious or critical violations on every route and on open panels, dock, dialogs and each theme. Keyboard-only scripts complete the core flows. A manual screen-reader pass (VoiceOver with Safari, NVDA with Firefox) is done before R1.
7. Performance budgets (WEB-53) are checked in CI on library, reader and conversation routes; a regression fails the build. Numbers (M25): the mid-range phone profile is Chromium with the CPU slowed four times; simulated 4G is 150 ms round trips, 1.6 Mbit/s down and 750 kbit/s up (Lighthouse's mobile profile); initial JavaScript is every script the page loads before it settles, gzip-compressed. The conversation dock opens inside the reader route, so the reader budgets cover it; a separate conversation budget is not set yet.
8. A network assertion in end-to-end tests fails on any request to a non-instance origin (P6).
9. Security tests: model output and book metadata containing script or HTML are rendered inert; a member never sees admin entry points and gets the server's refusal on direct admin URLs; secrets never appear in any API response or page.
10. A pseudo-locale build shows no unexternalised strings and no clipped layouts at 30 percent text expansion. Since M25: `pnpm --filter @lore/web build:pseudo` brackets, accents and lengthens every message by 30 percent; the check fails on visible text without brackets outside book content (which carries the book's `lang`) and names (marked `translate="no"`), on a page that scrolls sideways, and on a button, link, label, heading or cell whose text overflows its box.
11. A dependency licence check passes for `web/` (D05).

## 11. Out of scope, or later

- Offline web mode with a service worker (after R1; additive per WEB-D1).
- Full explorer views: timelines, relationship maps, argument maps, case boards (after R1, from [explorer-views](explorer-views.md)).
- Roundtables, debates, rehearsal and the second-reading mode (after R1).
- UI languages other than English (after R1; D07).
- Reading-group mode, supervised accounts, dictionary and translate lookups (later).
- Pause-and-ask while listening (after R1 unless the audio spec brings it into R1).

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Reader chrome** | The controls around the engine on the reader page: bars, scrubber and panel buttons. |
| **Conversation dock** | The panel or sheet that holds a conversation beside or over the text. |
| **Citation peek** | A popover that shows a cited passage without moving the reading position. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M03 Web shell (framework chosen) | WEB-1 to WEB-11, WEB-56, WEB-57 (WEB-9's optional steps and WEB-10's other sign-in methods join with what they configure, as SRV-16 says: sample book M05, provider bindings M10, importers M20, passkeys M28, OIDC after Release 1; until then setup, sign-in and invites use a password) |
| M05 Metadata, profile detection and the library | WEB-12, WEB-13, WEB-15 (WEB-14 finishes with M08 and M23, WEB-16 with M10, WEB-17 with M20), and the invite part of WEB-43: an "Invite a reader" page to create, copy and revoke invite links (owner decision 2026-12-13, brought forward from M28) |
| M07 Web reader | WEB-18 to WEB-25 |
| M14 Conversation and the book voice (first bounded answer) | WEB-26 to WEB-32, WEB-35 (WEB-33 moves to M24 with the generated store, CONV-42; WEB-34 moves after Release 1 with compare, CONV-20 to CONV-25) |
| M18 Character voices, "who is this?" and "Where was I?" | WEB-58 |
| M19 "Explain this", alpha hardening and household deployment | WEB-59 |
| M22 Author voice, stances and real-person policy | WEB-48 |
| M24 Notebook and idea cards | WEB-36 to WEB-38 |
| M25 Reader excellence on the web | WEB-51 to WEB-55 |
| M26 Device read-aloud on the web | WEB-39 |
| M28a AI admin pages (owner decision 2026-12-18, brought forward from M28) | WEB-45; WEB-46's instance budget, spend by role and recent refusals; WEB-47's queue, history, estimates, actual cost and cancel |
| M28 Admin completeness, passkeys and data rights | WEB-40 to WEB-44, WEB-46 and WEB-47 (the rest of WEB-43: list users, change role, disable, reset sign-in methods; WEB-46's per-user budgets; WEB-47's retry and connected workers), WEB-49, WEB-50 |

### Built at M05 (2026-12-13)

- **WEB-9**: setup offers the bundled sample book (a checkbox, on by default). It is added after the admin account exists; if adding it fails, setup still succeeds and the admin can add it from the library settings page.
- **WEB-12**: the grid or list choice is remembered per user in a cookie named with the user id, so two people on one browser keep their own choice; it does not follow the account to another browser. Filters built: shelf (library, private, shared), profile (or none), language, contributor, and search; sort by title, author, series or date added. The collection filter arrives with collections (M23); the reading status filter and sorting by last read arrived with reading state (M08). The capability filter (readable only, or searchable) was added at the integration check after M10 (2026-12-16); `full` joins with M15.
- **WEB-13**: book cards show cover, title, contributors, a private marker and the public-domain label with its source. Since the integration check after M08 (2026-12-16), cards show the reader's own progress in their current pass once their frontier has moved (the book's `progress` field). The book page shows profile, policy and capability (readable, or searchable once the book's passages are embedded, M10); narration and conversations join with their milestones.
- **WEB-14**: the "continue reading" row (books in progress, last read first, up to six) leads the unfiltered library since the integration check after M08 (2026-12-16). Collections arrive with M23.
- **WEB-15**: with scripts, each file uploads straight to the API with progress; without scripts, a form posts the file through the page, so it is held to the page request body limit (`server.maxBodyBytes`, 1 MiB by default) and the page says so. The preflight cover choice has no preview, because the unconfirmed cover is not served.
- **WEB-16**: since M10, embedding that costs money waits for an admin's approval with its estimate, through the admin API (`/api/v1/admin/ai/passages`); since M28a the page is `/admin/jobs`, which approves them one by one or all together. With the bundled model, embedding is free and starts by itself.
- **WEB-17**: arrives with the Project Gutenberg importer (M20); see "Built at M20".
- **WEB-43 (part)**: the "Invite a reader" page creates links for members or admins with 1 to 30 days' expiry, shows the link once with a Copy button, lists invites and revokes them. Supervised invites wait for supervised accounts (M27).

### Built at M07 (2026-12-13)

Code in `web/src/lib/reader/` (one reader component, `Reader.svelte`, with its panels) and `web/src/routes/read/[id]/`; browser tests in `web/e2e/reader.spec.ts`.

- **Route**: `/read/{bookId}?at={blockId}.{offset}` as §6.1. The address follows every settled position, so a reload or a shared link opens the same page; a locator that no longer resolves opens at the start with a notice (remapping through the canonical text API waits for re-import handling in the reader). Since M14 `?range={blockId}.{offset},{blockId}.{offset}` opens at a range and highlights it briefly, as a citation does. The reader page is full screen: the app header and footer give way to the reader's own chrome, which carries the source code link (WEB-4).
- **WEB-18, WEB-I1**: one component hosts the engine, loaded on demand (WEB-53). Sections arrive as data (the page's policy has no `blob:` connections), images as blob URLs, fonts as bytes from the app's own origin.
- **WEB-19 (part)**: back to the library, book and section title, a scrubber (a native range input, so keyboard operable without dragging) with section and location preview, percentage, location, source page and time left in the section and the book, previous and next buttons, and buttons for contents, search and settings. Since M09 a bookmark toggle and the notebook button (an icon on phones, with a badge for items to repair). Since M14 the Ask button opens the conversation dock. Not yet built: the audio button (M26). On compact windows the chrome floats over the text, shows at open (so the source code link is on screen, WEB-4), hides once the reader turns a page, returns with a tap in the middle of the page (or a focusable control at the top), is inert while hidden and respects safe areas.
- **WEB-20**: every ENG-25 preference as named steps, the fonts named in their own faces, presets (standard, comfortable, large print, dyslexia friendly, night) and reset; a preset applies from the defaults and keeps how the reader moves (mode, spread, images, footnotes, animation). The live preview is the book's own text behind the panel, which reflows as each setting changes and keeps the place. Since M08 they are the reader's `preferences` document, synced through the protocol (WEB-3); only the keys that differ from the defaults are stored, and a reset clears the key.
- **WEB-21**: the contents list every section with level indentation, apparatus tagged (front matter, back matter, notes, part), units under their section, and the current section marked. "Hide chapter titles I have not reached" applies to the contents, the running header, search results and section announcements; reached means at or before the section of the reader's point.
- **WEB-22**: as ENG-38; the search panel shows the boundary line and the reveal button on every bounded search. Choosing a result highlights the matches and jumps; "Back to where I was" walks the engine's jump stack.
- **WEB-23 (part)**: a selection offers Copy and, since M09, five named highlight colours and Note (bookmarks are on the toolbar). Since M14 "Ask about this passage" opens the dock with the selection attached. Not yet built: save to notebook (M24); footnote popovers are the engine's (ENG-11).
- **WEB-24**: a jump past the reader's point asks "Mark as read up to here?". Since M08 the server computes the frontier from the reader's reports (sync-and-offline "Built at M08"); the reader's local point only runs ahead by the same rule until the server answers. The reader reopens at the last position the server holds, the book page shows progress with "Continue reading" and "Start again", and the reader offers "Move my progress back to here" on a page behind the frontier.
- **Boundary marker and search bound**: search is bounded at the reader point (BND-2, D-ENG-5): the end of the page on screen when the page starts at or before the frontier (reading or re-reading), otherwise the frontier; under a per-unit policy, the end of the unit holding that point (B2). The marker shows only when the reader has jumped ahead, at the frontier; on pages being read or re-read it would only mark the page end. External links open in a new tab only for `http:` and `https:`.
- **WEB-25**: arrows and Page Up/Down turn pages, `c` opens the contents, `/` search, `s` settings, `+`/`=` and `-` change the text size; since M09 `n` opens the notebook and `b` sets or removes a bookmark on the page; since M25 `]` and `[` move to the next and previous annotation, and Home and End go to the start and end of the section. Never with Ctrl, Alt or Meta (browser zoom stays the browser's), never while focus is in a field, and never while a panel or question is open.

### Built at M26 (2026-12-16)

Code in `web/src/lib/reader/` (`readaloud.ts`, `listening.ts`, `Reader.svelte`); unit tests in `readaloud.test.ts`; browser tests in `web/e2e/readaloud.spec.ts` (every project with scripts).

- **WEB-39:** the reader's toolbar has a Listen button when the browser has at least one voice for the book's language (by primary language subtag; voices that arrive later through `voiceschanged` count). It opens a player bar above the scrubber: previous and next paragraph, previous and next sentence, play and pause, options and stop, a status line (paused, the sleep timer's minutes left, a note when the voice gives no word callbacks, a failure), and "Back to the voice" while following is paused. The options panel holds speed (0.5× to 3×), voice (the browser's default or any installed voice for the language), "Turn pages with the voice", the highlight cap (words and sentences, sentences only, nothing) and the sleep timer (15, 30, 45 or 60 minutes, or the end of the section). Speed, voice, follow and highlight are reader preferences, synced with the rest; the engine never sees them.
- Play starts at the current reading position, the start of the page on screen (AUD-31); with follow on, that position moves with the voice. Where listening stopped is still saved (AUD-29). While read-along is on, tapping a word plays from it (a jump, AUD-44); on phones the chrome stays shown while the player is open, since taps on text no longer toggle it.
- The browser tests replace the Web Speech API with a stand-in that speaks instantly and reports word boundaries (CI browsers have no voices); real voices are checked by hand. No Media Session controls yet (AUD-34 is after Release 1).

### Built at M25 (2026-12-16)

Code in `web/src/lib/reader/` (`Reader.svelte`, `Panel.svelte`), `web/src/lib/messages.ts` and `pseudo.ts`, `web/src/app.css` and `web/static/`; browser tests in `web/e2e/accessibility.spec.ts` (every project) and `web/e2e/*.quality.ts` (Chromium, `pnpm --filter @lore/web e2e:quality`, the `web-quality` CI job); static checks in `web/src/app.test.ts`.

- **WEB-51:** window classes are compact (below 48 rem), medium (48 to 75 rem) and expanded (75 rem and wider). Panels are modal bottom sheets on compact windows and modal side panels on medium ones; on expanded windows they open docked beside the text without a backdrop, the text area narrows and the engine reflows into it, keeping the place, and the text stays usable (taps and keys turn pages). A panel open while the window changes class reopens in the new form. The reader's top bar wraps, so its tools take a row of their own on the narrowest windows instead of running off screen.
- **WEB-52:** the reader page has a skip link to the book text, which is the page's `main` landmark named by the book's title; the reading tools are a named navigation landmark. Panels move focus in when they open, close on Escape (docked ones too) and return focus to the control that opened them. The reader's chrome and panels follow the reader's theme (light, sepia, dark, true black, both high-contrast themes; "follow system" keeps the app's own light and dark), and `app.test.ts` checks every palette: text, muted text, links and danger text at least 4.5:1 on surface and page, borders and focus rings at least 3:1. axe-core passes on the reader in every theme and with every panel open, on phone, tablet and desktop. At 320 pixels the library, book page, add page and reader (at text size 10) do not scroll sideways. Accessible authentication is unchanged (paste allowed, no cognitive tests); passkeys arrive at M28. Since M14 the conversation dock announces each finished answer once in a polite live region.
- **WEB-53:** the library loads about 59 KB of compressed JavaScript; the engine, its fonts and the panels load with the reader. Measured locally under the profile in §10 item 7: library LCP about 0.3 s, reader chrome LCP about 0.6 s, page-turn INP under 70 ms, no layout shift. The budget test fails above the WEB-53 numbers.
- **WEB-54:** every count goes through `Intl.PluralRules` and every number through `Intl.NumberFormat` for the UI locale (`plural` and `num` in the message table); dates use one date locale (British English for R1). Strings that were still in components (the activity notice, field errors, a few labels and glyphs) moved into the table; server notices of known kinds are shown from the table, others in the server's words. `app.test.ts` fails on literal text in templates and on physical CSS properties (margin, padding and border left or right, `left`, `right`, `text-align: left` or `right`, floats). Book titles, descriptions, section titles and search snippets carry the book's `lang` and `dir`; the engine does the same inside the text (ENG-39). Language codes show as language names.
- **WEB-55:** `/manifest.webmanifest` names the app, starts at `/`, displays standalone and lists an SVG icon, 192 and 512 pixel PNG icons and a maskable icon; no service worker (WEB-2).

### Built at M20 (2026-12-13)

- **WEB-9**: setup offers to turn on the Project Gutenberg importer (a checkbox, off by default, since importers are off until an admin enables them) and starts the catalogue download. If either fails, setup still succeeds.
- **WEB-17**: the add-books page links to each enabled source. A source's page searches its catalogue (words in title, authors and subjects, or a book number; an exact number comes first, then an exact title, then title order), shows each entry's number, language and rights label, and offers "Add to the library" and "Add privately", or a link when the book is already there. Adding starts a fetch job; its page refreshes itself (a meta refresh, so it works without scripts) and opens the same preflight review as an upload, or the book if it confirmed itself (LIB-26). The book page shows where an imported book came from and what was removed. Admins turn sources on, download catalogues and allow automatic confirmation on "Public-domain sources" in the admin area.

### Built at M28a (2026-12-18)

- **WEB-45**: `/admin/ai` lists providers with their address and whether a key is saved and when, never the key. A key is pasted into a password field that the page never fills in, sent once to the API, and left out of what a refused form sends back. Keys are added with the provider, replaced or removed; a provider can be turned off. Each role Release 1 can bind (conversations, preparing books, search by meaning, judging evals) has a provider and model choice from the catalogue with its prices, the fallbacks it keeps, a warning when the role cannot be called, a Test button (AI-28) and a way to stop using a model. Above the choice for preparing books, the page says what that model is sent: samples of every book anyone adds, private ones included, while the AI check at import is on (LIB-22), and the full text when a book is prepared; it says whether the check is on and links to the setting. A role with no model names the suggested one (D-AI-6) and, once an OpenRouter provider is set up, starts with both selected; nothing is bound until the admin saves. Binding a model whose data notes need acknowledgement (AI-36) shows the notes and a required checkbox; the acknowledgement counts only for the provider and model whose notes were shown, and says it covers the listed fallbacks. Changing the model keeps the binding's settings and fallbacks, which stay API-only until M28 with catalogue editing. Test failures are shown by error code in the app's own words. The API's warnings are shown as the server words them.
- **WEB-46 (part)**: `/admin/budget` shows this month's spending against the instance limit, money held for running calls and when the month resets; sets the limit, currency and the hard stop (a refused form keeps all three as sent); shows this month by role from the call records and the last calls refused for budget or cap (asked for by outcome); a failed query shows as unavailable, never as no activity. It says that Lore counts its own estimate, so the provider's bill can differ slightly (D27), and that changing the currency only relabels amounts.
- **WEB-47 (part)**: `/admin/jobs` lists runs waiting for approval with the estimated money, calls, tokens and duration ranges, unknown prices (and how to unblock them) and missing bindings. Each waiting run shows the server's approval preview: every model and provider its text may go to, fallbacks included, and whether each is on this machine; the page names the ones that are not, as D27 asks. Approval sends the preview's revision and an optional spending cap; a changed plan is refused (`ingestion.plan-changed`). Several waiting search runs can be approved at once: exactly the ones shown, each at its revision, with any skipped reported. Running and queued jobs show progress and can be cancelled; recent jobs show actual cost against the estimate and any error by code. A private book of another reader appears as "A private book" (P2). Form actions under `/admin` are refused for non-admins before they run, besides the API's own check.
- **WEB-47 (part, added during the wave 3 checkpoint)**: `/admin/knowledge` lists books (the first 200, by title) with their profile, tier and each knowledge facet the profile enables, with its state and reason (waiting for approval, no model for preparing books, out of date). A facet can be planned from there with `POST /api/v1/admin/books/{bookId}/ingestion/{facet}/plan`, never approved: the run then waits on `/admin/jobs` with its estimate and approval preview, so the full-text notice and spending cap stay on that page (ING-12, ING-14, D27). A book whose profile has no knowledge facet links to its page to choose one.

### Built at M18 (2026-12-24)

- **WEB-58**: `GET /api/v1/books/{bookId}/recap` returns the latest in-bounds recap (or argument state), up to three things the book has said since, and the reader's three latest highlights or notes. It is always resolved at the reader point, whatever the book's boundary mode, and calls no model. The reader offers it when the last visit was at least the chosen number of days ago (1, 3, 7, 14 or never; 3 by default), once per opening and only when there is something to say. "Where was I?" in the contents opens it at any time. It takes the page on screen (`range` with `version`), so a recap opened after turning back ends there, and refuses one it cannot place.
- **"Who is this?"** joins the selection actions when the selection is short enough to be a name; the card opens in the side panel.
- The conversation panel's voice picker lists the characters met so far. The picker, the open conversation and the list are refreshed at the page on screen each time the panel opens.
- **Turning back with a panel open** (B5, WEB-31): a card or recap goes at once and is asked for again at the earlier page, the conversation reloads with later turns folded, and an answer still on its way from the later place is dropped (one being written folds away until it ends). Consent to show later turns ends there. Going to a passage from a card or an answer is a look, not a turn back, until the reader reads on from it; asking anything from there still uses the page on screen.
- Asking about a selection now clears it in the engine too: choosing the same words again used to show no actions.

### Built at M22 (2026-12-24)

- **WEB-48**: `/admin/policy` sets the library's voices, ways of talking, living people's first person, outside material and crisis text, and links to each book. `/admin/policy/{bookId}` does the same for one book, marks what the library already switches off, and holds the per-book enables. The book's people are behind a warning and a button on every visit; nothing about them is in the page before that. Both pages work without scripts.
- **Conversation**: the voice picker names the author first. "Way of talking" sits above the message box and can change with each question; Steelman, Challenge, Socratic and Tutor answers carry the label, and so does the header. Selecting a passage offers "Strongest case" and "Challenge".
- **Contents**: a book with units lists them under their section, with "Ask about" on each. A question about a unit carries its title in the transcript by the WEB-21 rule: the server leaves out the title of an unreached unit when the reader hides them. Exports carry only the unit's id.
- **Outside material is said before sending**: when the chosen way of talking may bring in arguments from outside the book, the panel says so above the message box, with a "From the book only" choice beside it for the next questions.
- **A voice that has gone** is described neutrally ("can't speak here now"), with "Ask the book" beside it. The page never says why: the reason can be a classification, which can give away the plot or label a person.

### Built at M19: "Explain this" (2026-12-28)

- **WEB-59**: "Explain this" is in the selection toolbar for a selection of up to 300 characters inside one paragraph. One press opens the conversation panel and asks. Browsers give a page no way to open their dictionary, so "dictionary first" is the browser's own: its look-up stays where it is, in the menu or gesture for selected text, and Lore's toolbar does not replace it.
- Explanations stay apart from the reader's conversations. The panel shows them after a press or from the list ("Explanations"); opened any other way, or with a passage to ask about, it goes on with the latest conversation. Coming back from a cited passage returns to the explanation.
- An explanation asked for while another answer is being written waits for it, and the panel says so. One waits at a time: a later press takes its place, and closing the panel drops it, so opening the panel again never sends it.
- Stop works from the moment it is shown. Pressed before the server has named the reply, it is sent as soon as it has; the button says "Stopping…" until the answer has ended, and the panel says so if it could not be stopped.
- **WEB-52**: a panel opened from the selection's toolbar, which goes away as it is pressed, gives focus back to the book's text when it closes, by its button or Escape.
- `/admin/policy` has a switch for outside knowledge in explanations. The selection toolbar wraps on narrow windows, so every action stays within reach.

### Built at M19: account and users pages (2026-12-28)

- **WEB-40 (part)**: `/account`, opened from the name in the header, changes the password (other devices are signed out unless the reader ticks to keep them), lists where the account is signed in, and signs out one or all of the others. It works without scripts. Display name, passkeys and OIDC links stay with M28.
- **WEB-43 (part)**: `/admin/users` lists accounts, changes a role, disables and enables, and makes a password reset link that is shown once. An admin's own row has no controls, so nobody locks themselves out by a slip.

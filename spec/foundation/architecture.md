# Architecture overview

Foundation document. It fixes the shape of the system and the contracts between areas. It decides as little as possible beyond that: area specs say what each part must do, and building sessions choose how. Decision records are in [../decisions/](../decisions/).

## 1. System shape

```
                  ┌───────────────────────────── one container ─────────────────────────────┐
 Web browser ───▶ │  Lore server (TypeScript, Node LTS)                                      │
 (web app +       │   ├─ HTTP API (JSON, SSE streaming), OpenAPI-described                    │
  reading engine) │   ├─ Web app (served static/SSR)                                          │
                  │   ├─ Boundary layer + context assembly                                    │
 iOS / macOS ───▶ │   ├─ Conversation engine                                                  │
 (SwiftUI shell + │   ├─ Ingestion pipeline + job queue (in-process runner)                   │
  reading engine  │   ├─ Provider layer (chat, extract, embed, judge, tts, align)             │
  in WKWebView)   │   └─ Sync, auth, admin, backups                                           │
                  │  SQLite (WAL), vectors in-table /data (books, audio, backups, config)     │
                  └──────────────────────────────────────────────────────────────────────────┘
                                   ▲  lease jobs over HTTPS
                     Optional worker (same codebase, worker mode) on a stronger machine
                                   │
                  AI providers: hosted APIs (BYO keys) or local servers (OpenAI-compatible)
```

- **One server process in one container** serves the API, the web app and background jobs. It owns one SQLite database and one data directory. No other database, queue or service is required.
- **An optional worker** is the same codebase started in worker mode on another machine (for example a desktop with a GPU). It authenticates with a worker token, leases jobs over HTTPS, fetches the inputs it needs, runs them (extraction, embeddings, TTS, alignment) with its own provider bindings, and uploads results. The server stays the only writer.
- **Clients**: the web app and the Apple apps talk to the same documented API. The reading engine is one shared web component used by both.
- **Providers** are external: hosted APIs with the admin's keys, or local model servers (Ollama, llama.cpp, vLLM and similar) through an OpenAI-compatible adapter. A small embedding model can run in-process so search works without any external provider.

## 2. Repository layout and licences

One monorepo.

| Path | Contents | Licence |
|---|---|---|
| `server/` | server, jobs, worker mode | AGPL-3.0 |
| `web/` | web app | AGPL-3.0 |
| `engine/` | shared reading engine (web component, no server code) | MPL-2.0 |
| `views/` | shared explorer view renderers (network-free web components), recommended by [explorer-views](../areas/explorer-views.md) EXP-OD1 | MPL-2.0 |
| `apple/` | SwiftUI apps for iOS and macOS | MPL-2.0 |
| `api/` | OpenAPI description and shared types | MPL-2.0 |
| `fixtures/` | worldwide public-domain sample books, with provenance | public domain (text), CC0 (our markup) |
| `evals/` | eval scenarios and harness | AGPL-3.0 |
| `spec/` | this pack | CC BY 4.0 (confirmed by the owner at bootstrap, 2026-12-13) |

Contributions are under a lightweight contributor licence agreement (decision D05). Dependencies in `server/`, `web/` and `engine/` must be permissively licensed (MIT, BSD, Apache-2.0, MPL-2.0, ISC, OFL for fonts). GPL tools (Calibre, Pandoc, espeak-ng) may only be optional external programs that the admin installs.

## 3. Data layout

```
/data
  lore.db            SQLite: users, library, canonical text index, knowledge, user data, jobs, sync
  books/<bookId>/<contentVersion>/
      source.<ext>   the uploaded original (kept for re-import)
      text/          canonical text (sections and blocks), assets (images)
  audio/<narrationId>/  audio tracks and timing tracks
  backups/           scheduled consistent backups with retention
  config/            instance config file (non-secret) and the instance key file (owner-only, excluded
                     from backups by default); secrets are encrypted in the database with that key
```

Canonical text may live in the database or as files; either way it is addressed only through the library area's contract. The database, config and data files are backed up together (the instance key is kept separately by the admin) and restorable with one documented command ([server-and-admin](../areas/server-and-admin.md)).

## 4. Contracts between areas

Each contract has one owning area spec that defines it precisely. Consumers use it and do not reach around it.

| Contract | Owner | Main consumers |
|---|---|---|
| **Canonical text API**: read sections, blocks, units, assets by content version; resolve and compare locators; remap anchors between content versions | [library-and-import](../areas/library-and-import.md) | every area |
| **Import API**: upload, preflight report, profile detection, confirm, re-import | library-and-import | web app, Apple apps, admin |
| **Facet contract**: what a facet declares and implements | [genres/README](../genres/README.md) | ingestion, boundary, conversation, explorer, evals |
| **Job and lease protocol**: enqueue, lease, heartbeat, complete, fail, cancel; cost estimate | [ingestion](../areas/ingestion.md) | audio, worker, admin |
| **Extraction framework**: ordered passes, progressive snapshots, validation, materialisation | ingestion | facets |
| **Boundary service**: `resolve(user, scope, mode) → Boundary` | [boundary-and-context](../areas/boundary-and-context.md) | conversation, explorer, notebook, audio, API |
| **Bounded data layer**: entities, aliases, facts, snapshots, passages, text, voices and future terms, all filtered by a Boundary | boundary-and-context | conversation, explorer, notebook, audio |
| **Context assembly**: build a model context for a voice, stance, scope and question within a token budget | boundary-and-context | conversation |
| **Conversation API**: create conversation, send turn (SSE stream), list, export; voice listing | [conversation](../areas/conversation.md) | web app, Apple apps |
| **Provider layer**: role-bound `stream`, `structured`, `embed`, `judge`, `speak`, `align` calls with budgets, caps, logs and record/replay | [ai-providers](../areas/ai-providers.md) | ingestion, conversation, audio, evals |
| **Sync protocol**: change feed and push with revisions, client ids and tombstones | [sync-and-offline](../areas/sync-and-offline.md) | web app, Apple apps |
| **Engine API**: open, navigate, locate, decorate, preferences, read-along, events | [reading-engine](../areas/reading-engine.md) | web app, Apple apps |
| **Notebook and annotation API** | [annotations-and-notebook](../areas/annotations-and-notebook.md) | web app, Apple apps, conversation (save to notebook) |
| **Explorer views API**: view definitions and bounded view data | [explorer-views](../areas/explorer-views.md) | web app, Apple apps |
| **Audio API**: narrations, tracks, timings, generation jobs | [audio](../areas/audio.md) | web app, Apple apps |
| **Auth, users and admin API**; config; backups | [server-and-admin](../areas/server-and-admin.md) | everyone |
| **Eval harness**: scenario format, deterministic suites, judged suites, baselines | [quality-and-evals](../areas/quality-and-evals.md) | every area with AI behaviour |

## 5. Main flows

**Import to reading.** Upload or importer → stored source → conversion to canonical text → structure detection (verse, script, units) and profile detection → preflight report the reader or admin confirms → book is `readable`. Optional: passages embedded (`searchable`), then facet extraction (`full`), each as jobs with a cost estimate first.

**Ingestion.** Jobs per book and facet run in reading order. Chapter-local extraction passes may run in parallel; progressive passes (dossiers, recaps, argument state) run strictly in order because each step sees only earlier output. Results are validated (schema, citations, `learnedAt`), screened for hindsight, and materialised idempotently.

**A conversation turn.** Client sends the turn (conversation id, text, optional selected range) → server authenticates, loads reading state → boundary service resolves the boundary per book in scope → voice availability check → context assembly through the bounded data layer (identity, horizon, snapshots, retrieved passages, history filtered by B5) → provider stream → screened release (citations G1, verbatim and attributed quotes G2, future terms B11, outside-knowledge labels G3, facet output checks; S1 to S5 are applied through listing, persona instructions and input screening) → stream to client with citations → turn stored with `boundaryAt`.

**Reading and sync.** The engine reports position changes; the client updates local reading state and pushes it through the sync protocol; the server computes the frontier (B6). Annotations and notebook cards are created locally with client ids and synced.

**Narration.** A narration job converts blocks to speech units (respecting verse lines, speakers and stage directions), calls the `tts` role, gets word timings natively or through the `align` role, and publishes audio and timing tracks atomically.

## 6. Clients

- **Web app**: library, reader, conversations, notebook, explorer views, settings and admin. Online-only in the first release (no service worker offline mode). It uses only the public API.
- **Reading engine**: a self-contained bundle (no network access of its own) that receives canonical text and assets, renders paged and scroll modes, paints decorations (highlights, read-along, boundary marker) and emits events (position, selection, taps). It is Lore's own engine over its generated DOM, paginated with CSS multi-column and informed by Readium and foliate-js, chosen by the M06 spike (decision D13).
- **Apple apps**: SwiftUI for library, conversations, notebook, audio, downloads, settings and sign-in. The engine runs in a WKWebView from local files. Local persistence in SQLite, audio files on disk, credentials in the Keychain, playback through the system audio stack with lock-screen controls. Offline reading, annotations and listening work fully; conversations need the server.
- **Android** later, as a thin shell around the same engine.

## 7. Cross-cutting choices

| Topic | Choice | Status |
|---|---|---|
| Server language and runtime | TypeScript on Node LTS | decided (D09) |
| Database | SQLite in WAL mode, one file; vectors as float32 blobs searched in process by exact cosine (ING-40, changed at M10 from sqlite-vec) | decided (D09, M10) |
| API style | HTTP JSON, SSE for streaming, OpenAPI description in `api/` | decided |
| Web framework | SvelteKit, built ahead and mounted as a request handler in the server process | decided (M03, [web-app](../areas/web-app.md) WEB-O1) |
| Reading engine base | Own engine over generated DOM, CSS multi-column pagination (spike: Readium ts-toolkit, foliate-js, own) | confirmed (D13, M06 spike; WKWebView gate at M31) |
| Embedding model bundled | a small MIT- or Apache-licensed English model run in-process; model id recorded with every vector | decided in principle; model chosen at build after licence check |
| Read-aloud | device speech voices (browser speech synthesis; the Apple system synthesiser) with word highlighting from speech callbacks; no provider, no download | decided (D18) |
| Generated narration (later) | a `tts` provider; any bundled speech or alignment component must be permissively licensed in code, weights and transitive dependencies, phonemisers included; a GPL or non-commercial component runs only as a separate process the admin installs | later (D18; audio spec) |
| Configuration | one typed config file plus environment overrides; first-run setup in the web UI creates the first admin | decided |
| Auth | local accounts by invite, passkeys or passwords, optional OIDC | decided (D08) |
| Observability | structured logs, a health page for admins, per-call AI cost records; no external telemetry | decided |

## 8. Security model

- Deny by default: every API route and page requires a session except **the public list, defined here and only here**: health; meta; setup (only while no admin exists); sign-in; invite and reset acceptance, with the inspection of an invite or reset link that the acceptance pages show first (M03); the OIDC callback (when OIDC is enabled, after Release 1); the device sign-in exchange; static assets; and, only while its development flag is set and the SRV-28 conditions hold, the dev-agent sign-in. Other specs refer to this list.
- Role checks in one router-level guard; a test fails any admin route without it.
- Sessions are random tokens stored hashed, with expiry, listing and revocation; CSRF protection on cookie-authenticated requests.
- Uploaded files are untrusted: size limits, archive-bomb checks, sanitised HTML in canonical text (no scripts), converters run with timeouts in a subprocess.
- The engine renders only sanitised canonical text, never source HTML.
- Provider keys and other secrets are encrypted at rest with the instance key (a key file, never the config file), never returned by the API.

# Landscape 06: Self-hosted readers, library servers and read-along tools

Phase 2 landscape report (Sonnet subagent). Date: 2026-12-11.

## Summary and recommendations

Research caveat: GitHub API and most sites were blocked by the network proxy, so licences and stacks below come from prior knowledge and search snippets and are marked unverified until checked against each repository's LICENSE file.

1. Do not build on GPL-only code in the MPL-2.0 parts (native apps, reading engine, API spec). GPL-3.0 code may enter the AGPL server, but not the MPL parts. Prefer MIT/BSD/MPL dependencies: foliate-js (MIT), Readium toolkits (BSD-3-Clause), EPUB/SMIL and OPDS specs.
2. Reading engine: use foliate-js as the base (renders EPUB/MOBI/CBZ/PDF in a web view, MIT, proven in Readest) and add word-level highlighting on top. Readest shows the pattern (web engine inside native shells) works.
3. Read-along: store word timing as a Lore-native format (JSON word map per chapter), and import/export EPUB 3 Media Overlays (SMIL) for interop. Storyteller already produces overlays, so Lore can ingest its output instead of re-solving alignment.
4. Sync: offer a KOSync-compatible endpoint (simple, widely supported by KOReader and other clients) in addition to Lore's own richer sync protocol.
5. Catalogs: ship OPDS 1.2 (Atom) now, as every client supports it, and OPDS 2.0 (JSON) as the forward path. Serve per-user feeds with auth.
6. Public-domain import: use Standard Ebooks and Gutenberg only through polite, rate-limited, cached fetches, or better, through bulk files/catalog dumps and mirrors, never live crawling. Make sources opt-in per instance.
7. Self-hosting: copy Audiobookshelf and Immich: one container, one volume for config/data, first-run admin creation in the web UI, no env var required, built-in backup (zip of DB) and restore, documented reverse proxy snippets.

## Projects

Licences are from memory unless noted; verify before any code reuse.

| Project | Licence (unverified) | Stack | Strengths | Lore reuse / divergence |
|---|---|---|---|---|
| Calibre | GPL-3.0 | Python/C++ | Gold-standard metadata, format conversion, `metadata.opf` | Read Calibre library folder layout and OPF metadata as import format only; no code (GPL, MPL conflict). Lore has no desktop conversion suite. |
| calibre-web | GPL-3.0 | Python/Flask, uses Calibre `metadata.db` | Multi-user over an existing Calibre library, OPDS, Kobo sync, send-to-Kindle | Design lesson: import an existing library in place. Diverges: Lore owns its own SQLite. |
| Kavita | GPL-3.0 | .NET + Angular, SQLite | Fast setup, multi-user with age ratings, OPDS, progress, comics focus | Lesson: per-user restrictions and age ratings fit school/household use. |
| Komga | MIT | Kotlin/Spring, SQLite | Good OPDS, REST API, Kobo/KOSync support, clean multi-user | MIT: ideas and API shapes freely reusable. Lesson: documented REST API and KOSync endpoint. |
| Audiobookshelf | GPL-3.0 | Node.js, SQLite, Vue | Best-loved UX: single container, first-run root user, mobile apps with offline, progress sync, podcast support | Closest architectural analogue; copy deployment and sync lessons, not code. |
| Booklore | GPL-3.0 (verify; governance changed recently) | Java/Spring + Angular, MariaDB | Modern UI, multi-user, Kobo/KOReader sync, OPDS | Lesson: users want Kobo/KOSync compat. Needs external DB, which Lore avoids. Verify project status. |
| Readest | AGPL-3.0 | Next.js + Tauri, foliate-js | Cross-platform reader, TTS, annotations, own sync | AGPL fits the Lore server only; do not embed in MPL engine. Study how it wraps foliate-js. |
| foliate-js | MIT | Plain JS modules | Paginator, EPUB/CFI, media overlay parsing support, TTS hooks | Primary dependency candidate for the engine. |
| Foliate | GPL-3.0 | GJS/GTK | Polished reader UX | Design reference only. |
| KOReader + KOSync | AGPL-3.0 | Lua; sync server is small Lua/OpenResty | Reading progress by document hash; trivial HTTP API | Implement protocol (a protocol is not code). Note KOSync keys on file MD5, fragile across edits. |
| Thorium Reader | BSD-3-Clause | Electron/TypeScript, Readium | Accessibility, EPUB 3 Media Overlays, LCP | Reference implementation for SMIL playback and accessibility. |
| Readium toolkits (Swift, Kotlin, TS) | BSD-3-Clause | Native | Navigator, positions, OPDS parsers, media overlays (partial) | Compatible with MPL; but Lore intends one shared web engine, so use mainly OPDS/positions ideas and test fixtures. |
| Storyteller | MIT or AGPL (verify) | TypeScript/Node, Whisper, ffmpeg | Aligns audiobook to EPUB, emits EPUB 3 Media Overlays, own mobile apps | Key interop partner: import its overlay EPUBs. Diverges: Lore generates timing from its own jobs or accepts imports. |
| BookFusion | Proprietary SaaS (calibre plugin open) | Hosted | Polished multi-device sync, highlights export | Lesson only; not self-hosted. |
| Librum | GPL-3.0 | C++/Qt + ASP.NET backend | Cross-platform client with server sync, AI features | Lesson: sync plus AI in a reader is wanted; Qt stack not reusable. |

## Read-along and media overlays

- EPUB 3 Media Overlays: SMIL 3.0 files (`<par>` with `<text src="ch1.xhtml#id">` and `<audio src clipBegin clipEnd>`) referenced by the package document `media-overlay` attribute, plus `media:duration` and `-epub-media-overlay-active` CSS classes. Granularity is whatever elements carry IDs, so word-level needs each word wrapped in a span with an ID. Large files result (one `par` per word).
- Readium: Thorium plays overlays; the Readium toolkits have had partial or evolving media overlay support. The Readium Web Publication Manifest expresses the same idea as "guided navigation" and sync media via a JSON structure (`narration`). Verify current status per toolkit.
- Storyteller: transcribes audio with Whisper, aligns transcript to EPUB text (fuzzy matching of sentences), and writes overlays at sentence level, with word-level options in newer versions (unverified). Lesson: alignment is a slow batch job and quality needs a review path.
- W3C Synchronized Multimedia for Publications: a community group effort defining a JSON-based narration format for audiobooks/EPUB sync inside Readium manifests; a possible successor to SMIL. Status unverified; treat as watch item.
- Recommendation: internal word-timing JSON (word id, start, end, character offsets) compiled from Whisper or forced-alignment output; export to SMIL on request; import SMIL, and sentence-level overlays are upgraded by in-sentence alignment.

## OPDS and public-domain sources

- OPDS 1.2: Atom-based, universally supported (KOReader, Foliate, Thorium, most mobile apps). Includes search via OpenSearch, acquisition links, facets, pagination, and basic auth. OPDS 2.0: JSON, based on Readium Web Publication Manifest, easier to produce and parse; client support growing. Lore should serve both from one model.
- Calibre: `metadata.opf` (Dublin Core plus `calibre:` meta for series/index/rating) and `metadata.db` are the de facto metadata interchange. Parse OPF on import; write series and identifiers on export.
- Standard Ebooks: OPDS feeds exist at `/feeds/opds` (search snippet notes the feed asks for a login with a Patrons Circle email; the search showed no explicit licence text). Offers bulk download zips; the sensible route for automated ingest. Content is based on public domain texts with their own production; check their terms before redistributing.
- Project Gutenberg: its terms say the site is for human users and automated access can be blocked by IP; high-volume use is steered to catalog dumps, rsync mirrors, or a self-hosted feed. The official page points to an OPDS search feed, with a JSON OPDS 2 feed in testing and the XML feeds expected to be retired in 2027 (per snippet; verify). Lore: rate limit hard, cache, send an identifying User-Agent, prefer mirrors/dumps, and let admins disable the source.
- Legal: public domain status varies by country; show source and licence notice per imported book.

## Self-hosting lessons

- Audiobookshelf: single Docker image, volumes `/config` and `/metadata`, first load shows "create root user", no env needed; apps pair by server URL. Copy this exactly, and print the URL and setup step in container logs.
- Immich-style: compose file plus `.env` is accepted by users but multi-container complexity is the top complaint; Lore's single container with SQLite is a selling point. Provide an in-app server status/health page, version check, and a documented upgrade path.
- Backups: SQLite backup via the online backup API (not file copy while writing), nightly automatic zip with retention (Audiobookshelf does this), one-click restore, and a clear note on what lives in the data volume (media files vs database).
- Reverse proxy/TLS: document Caddy (shortest), nginx and Traefik snippets; need websocket/SSE pass-through, large upload limits, and `X-Forwarded-*` trust setting. Optionally a built-in Caddy/ACME mode is out of scope for v1.
- Multi-user: invite links, admin-managed accounts, child/student profiles with restrictions (Kavita), optional OIDC (Audiobookshelf has it, schools will ask for it).
- Offline and sync: Audiobookshelf's apps cache items and sync progress on reconnect; resolve conflicts by latest timestamp per item, with device name shown.

## Unverified items

- All licences above (especially Booklore, Storyteller, koreader-sync-server) and current project health.
- Exact word-level support in Storyteller and each Readium toolkit's current media overlay status.
- Status and content of the W3C Synchronized Multimedia for Publications work.
- Standard Ebooks feed access rules and licence for automated use; Gutenberg OPDS retirement date.
- Whisper licence (believed MIT) and model sizes.
- Stack details for Librum, Booklore, BookFusion.

## Sources (URLs)

- https://standardebooks.org/bulk-downloads
- https://standardebooks.org/feeds
- https://standardebooks.org/help/how-to-add-an-opds-feed-to-your-ereader
- https://gutenberg.org/policy/robot_access.html
- https://gutenberg.org/policy/terms_of_use
- https://www.gutenberg.org/ebooks/offline_catalogs
- https://specs.opds.io/opds-1.2
- https://wiki.mobileread.com/wiki/OPDS
- Project repositories (not fetched; blocked): github.com/advplyr/audiobookshelf, gotson/komga, Kareadita/Kavita, janeczku/calibre-web, readest/readest, johnfactotum/foliate-js, koreader/koreader, edrlab/thorium-reader, readium/swift-toolkit, smoores-dev/storyteller, Librum-Reader/Librum

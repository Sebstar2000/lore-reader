# Landscape 01: Anx Reader

Phase 2 landscape report (Sonnet subagent).
2026-12-11

## Summary
Anx Reader (github.com/Anxcye/anx-reader) is a Flutter e-book reader for iOS, macOS, Windows and Android, built mostly by one maintainer. It is the closest open-source competitor on "e-reader plus AI". Its AI is a general-purpose assistant with tool calling, per-chapter summaries, translation and a mind map. It is not a character, author or subject conversation system, and I found no position-bounded, spoiler-safe grounding. Sync is WebDAV, with no hosted web reader. Pubspec version at last read was 1.14.0. Community is sizeable (one third-party listing shows roughly 7.7k stars and 500 forks; unverified, undated). Lore's differentiators (spoiler-bounded persona chat, word-level audiobook read-along, native Apple apps plus a web reader, a self-hosted server) are not covered by Anx.

## Licence and reuse
- The repo's LICENSE file is MIT (Copyright 2025 Anxcye), and the README says the same.
- README history: MIT, then GPLv3 from v1.1.4, then back to MIT after v1.2.6 when the selection/highlight code was rewritten. It says all contributors agreed (issue #116).
- A web search summary and some mirrors/listings claimed GPL-3.0 or MIT inconsistently. I treated the LICENSE file at the default branch as authoritative, but versions older than 1.2.6 may carry GPLv3 code.
- Implications: MIT code can be copied into an AGPL or MPL project provided the MIT notice is preserved, and the combined work is then governed by AGPL/MPL. Do not copy from pre-1.2.6 history. Ideas, UX and schemas are not copyrightable in any case.
- Anx depends on foliate-js (MIT), the same reader engine Lore may use. Foliate (the GNOME app, GPL-3.0) inspired its selection code, but that code has been rewritten. Anx's pubspec also pins forks of several packages (inappwebview, webdav_client, flutter_tts), so reusing them means inheriting forks.
- Prompts and strings in source are the author's text under MIT; still, write Lore's own prompts.

## Architecture and cross-platform
- Flutter/Dart app. State via Riverpod, local storage via sqflite (with FFI on desktop), Freezed models, WebDAV via a forked webdav_client.
- Rendering: foliate-js runs inside a WebView (flutter_inappwebview, forked), and the README credits it as "the ebook renderer". Dart talks to JS through the webview bridge, and the app tracks CFI, percentage, chapter title and href as "current reading" state.
- Formats: EPUB, MOBI, AZW3, FB2, TXT, PDF (all via foliate-js paths per README; PDF handling details not verified). OPDS is marked in progress. No DRM handling observed.
- Platforms: iOS, macOS (App Store, GitHub), Windows (GitHub; code signing via SignPath), Android (GitHub, F-Droid). No web build and no server component. Community projects add a Calibre plugin and a WebDAV/Calibre manager.
- Localization is extensive (English, Chinese, Turkish, Russian READMEs); includes CJK extras such as simplified/traditional conversion and vertical Mongolian text support (a mongol dependency).

## Reading UX
- Typography: font size, style and weight; letter, line, paragraph and margin spacing; alignment; custom fonts.
- Themes and backgrounds customizable; paged and scroll modes via foliate-js (exact set of modes not individually verified).
- TTS: flutter_tts with voice, speed and pitch controls and a sleep timer. It is platform TTS, not word-level synchronized audio narration.
- Notes: several highlight colours and styles, sorting by time or chapter, colour filtering, export to TXT/Markdown/CSV, and shareable image cards.
- Stats: reading time, daily/weekly/monthly/yearly views, heatmap.
- Extras: full-book translation with a bilingual view, cloud-only books downloaded on demand, bookshelf groups and tags, and an in-app purchase for a paid tier (in_app_purchase dependency; what it gates is unverified).

## Sync
- WebDAV only in practice. The sync factory defines FTP, S3, Google Drive, OneDrive and Dropbox enum values that throw "not implemented".
- Syncs books (files), notes and reading progress; books may be remote-only and downloaded on demand. The conflict-resolution model was not inspected.
- No hosted account or server. User supplies a WebDAV endpoint (commonly a NAS), which fits the self-hosting audience but gives no real-time or multi-client semantics.

## AI features
- Providers: protocol-based registry with three protocols (OpenAI-compatible, Claude, Gemini). Built-in presets include OpenAI, Claude, Gemini, DeepSeek and OpenRouter; custom providers have user-set URL and model. Multiple API keys per provider with round-robin rotation, an optional requests-per-minute throttle, and a reasoning-effort setting. Implemented through the LangChain Dart packages (anthropic, google, openai). Keys are BYO. An OpenAI-compatible custom URL implies local servers can be used (not tested).
- Features (from the prompt enum and tool registry): chapter summary, whole-book summary ("avoid spoiling the final outcome" is merely a prompt instruction), "summarize previous content" recap, context-aware translation/dictionary, full-text translation, and mind-map generation. Users can edit the prompts.
- Chat/agent mode with tools: current chapter content, chapter by href, table of contents, reading metadata, book content keyword search (takes a bookId, so it can search any book), notes search, reading history, bookshelf lookup/organize, tags, a calculator and current time.
- Position awareness: the app tracks the reader's CFI and percentage, and the "current chapter" tool is anchored to it. However, the by-href tool explicitly lets the model read any chapter, and keyword search spans the whole book. I found no enforcement that content past the reader's position is withheld, and no character or author personas. Verdict: position-aware context, not spoiler-bounded.
- Grounding: tool retrieval returns text excerpts, but I saw no citation or quote-verification mechanism. Not verified beyond that.

## Lessons for Lore (reuse / avoid / diverge)
Reuse:
- foliate-js (MIT) as the EPUB engine, validated at scale on Android, iOS, macOS and Windows. For Lore's native Apple apps, treat it as the web reader's engine and a reference for CFI and progress handling.
- Provider design: protocol-level adapters (OpenAI-compatible, Anthropic, Gemini), multi-key rotation, RPM throttling, per-provider reasoning effort, user-editable prompts. Lore should have this in its provider-agnostic layer, plus explicit local-model support (Ollama/llama.cpp via OpenAI-compatible URL).
- Interop and format ideas: OPDS, annotations export (TXT/Markdown/CSV), WebDAV as an optional import/backup target, Calibre-side community plugins as an integration path.
- Reading-stats heatmap and note cards as proven features.

Avoid:
- Prompt-only spoiler control and tools that can fetch any chapter or search the whole book. Do not copy the "book summary: avoid spoiling" approach.
- Unimplemented-protocol placeholders and forked package dependencies (maintenance burden).
- Single-maintainer bus factor and licence flip-flops; keep Lore's licence and contributor terms (CLA or DCO) clear from day one.

Diverge (Lore's edge):
- Enforce the position boundary in the retrieval layer (index and fetch only text up to the reader's position, with structural boundaries for non-linear genres such as poetry and drama), then test it with leak evals.
- Character/author/subject personas grounded in cited passages.
- Word-level audiobook read-along (Anx has only platform TTS).
- Server-backed sync with a web reader and native Apple apps, rather than WebDAV plus Flutter.
- Offline-first design with local models.

## Unverified items
- Live star, fork, contributor and issue counts, and commit cadence (GitHub API was blocked; only a third-party listing figure was available, undated).
- Whether PDF uses a separate engine; paged/scroll mode set; conflict resolution in sync; what the paid tier gates.
- Whether the mind-map and chat flows truncate chapter text by position; I only read the tool registry and descriptions, not every tool's implementation.
- Whether the Gitee/other forks are meaningful; whether any pre-1.2.6 GPL code remains.
- Whether local-model endpoints actually work with the custom OpenAI-compatible provider.

## Sources
- https://github.com/Anxcye/anx-reader (README, LICENSE; fetched via raw.githubusercontent.com, main branch)
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/pubspec.yaml
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/service/ai/index.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/models/ai_provider.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/enums/ai_prompts.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/service/ai/tools/ai_tool_registry.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/service/ai/tools/chapter_content_by_href_tool.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/service/ai/tools/book_content_search_tool.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/service/sync/sync_client_factory.dart
- https://raw.githubusercontent.com/Anxcye/anx-reader/main/lib/providers/current_reading.dart
- https://alternativeto.net/software/anx-reader/about (star count, unverified)
- https://f-droid.org/packages/com.anxcye.anx_reader
- https://github.com/johnfactotum/foliate-js

# Audit 01: Library, import and book formats

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does

**Import pipeline.** An admin uploads EPUB, MOBI, PDF or TXT (upload route, size and extension checked; non-EPUB needs Calibre's ebook-convert on the host). The book id is a slug of an admin-supplied id or the file name (`slugifyBookId`, with a blocklist of reserved words). The source lands at `<booksRoot>/<bookId>/source.<ext>`. Replacing an existing book requires typing the id and refuses while jobs are active. `normalizeBookSourceToEpub` converts everything to `source.epub` via Calibre (idempotent: skips if an EPUB exists). Everything downstream is therefore EPUB-only; PDF and TXT quality is whatever Calibre produces.

**Preflight and prepare.** `epub-preflight.ts` (epub2 library) walks the spine and suggests a role per section with a confidence level, plus boilerplate-exclusion hints that are suggest-only. A human confirms roles via an interactive CLI or admin API, saved as `ingestion-config.json` (versioned; also holds a chapter-title mode: first-line, two-line, regex). `prepare-book.ts` then writes `book.json` (manifest), per-section plain-text files (`chapter-NNN.txt` for story, role-prefixed files for others), a concatenated `<bookId>.txt` of story text only, extracted images under `images/`, and `imageAssets` with section anchors. Cover comes from the EPUB or Calibre, an uploaded file or a URL (`book-metadata.ts`, `ensureBookCover`). Editable metadata (title, author, description, language) lives alongside.

**Internal representation.** The manifest has two parallel lists. `chapters` is story-only chronology and the unit for extraction, spoiler gating and chat boundaries (ADR-028). `sections` is the richer reader structure (title page, preface, part, appendix, notes, story) each with role, optional `sourceId` (EPUB item id), `chapterNumber`, and links back to a story chapter or boundary. Text is stored as plain text; HTML for display is regenerated (`textToHtml`, dialogue-aware paragraphing), not stored from the source (ADR-028 explicitly rejected storing raw EPUB HTML). `book-parser.ts` loads and caches the manifest, fingerprinting `book.json` by size and mtime so a re-ingest from another process is picked up. A legacy hard-coded loader for the book "1984" survives as a fixture path.

**Capabilities.** `getBookCapabilities` derives per-book tiers from runtime state, not from the manifest: readable, explorable (characters AND scenes exist), hasCharacters, hasImages/imageCount, hasAudio (active narration), and `raw` (manifest says raw and not explorable) with a `missingCapabilities` list. A "raw" book is reader-ready without any LLM ingestion. The client `BookSource` seam (ADR-033) exposes a capability record (chat, annotate, explore, audio, images, progress sync) and the UI gates on that, not on whether the source is network or offline.

**Coordinates.** There is no CFI and no global character offset. Three index spaces coexist:
1. Story chapter index (the only thing the server historically stored in reading progress; also the spoiler gate).
2. Section index in the TOC (what the reader actually navigates), including front/back matter.
3. Within a section, annotation anchors: section id/file, story chapter id, paragraph index, start/end char offsets inside that paragraph's text, plus selected text, prefix/suffix context and a small FNV text hash. Resolution tries exact offsets, then falls back to context matching, and reports not_found or ambiguous; whitespace is normalised with an index map.
`progress-locator.ts` translates between 1 and 2 (pure, shared by client, offline sync and server). Non-story sections map DOWN to the last story chapter read, so spoiler scope never rounds up. `section-identity.ts` derives a stable section id by preference: source id, story chapter id, title slug, ordinal position, with `~n` de-duplication, so progress survives re-ingest and works across network and offline copies.

**Images.** Manifest `imageAssets` with anchors (section, optional paragraph index, position before/after/inline). Reader treats inline as before-section; paragraph splicing is deferred (ADR-047). Per-book on/off preference in device local storage, default off; unanchored assets fall back to the first section.

**Packaging and DBs.** Each environment has its own SQLite file (env var selected). Books move between environments as `.lorebook` packages (ADR-024): a manifest (format version 2, schema migration list, row counts per portable table, sha256 per file, optional audio tar sibling), the book directory, and book-scoped rows from a portable-table list; import validates id, version and integrity, and checks for existing book. Pull/push shell wrappers sit on top. Offline reading uses a separate client-side package (IndexedDB) built by the server, with stable section ids stamped in.

## What worked well

- Normalise-everything-to-EPUB gives one preparation path; Calibre handles MOBI/PDF/TXT cheaply.
- The story/section split (ADR-028) cleanly separates "what the reader shows" from "what counts as progress and spoiler time"; the round-down rule is correct and well documented in code.
- Human-in-the-loop preflight with confidence scores and suggest-only exclusion avoids silently dropping content.
- The BookSource seam with capability flags removed reader drift between online and offline; a static import-graph test guards the offline bundle from server imports.
- Capabilities derived from real data (rows exist) rather than flags, so UI is honest.
- Passage anchors with exact-then-context resolution survive minor text changes; a `raw` tier lets a book be readable immediately.
- Package manifest with checksums, migrations list and integrity assertion made environment moves auditable.
- Filesystem-fingerprint cache invalidation handles cross-process re-ingest.

## What was painful or fragile

- Dual index spaces (chapter index vs section index) require a translation layer everywhere progress is stored, synced or gated; naive mixing silently lands readers in wrong places. The server schema never learned about sections.
- Section ids are heuristic (source id, then chapter id, then title, then position); position and title fallbacks break on re-ingest or reordering. Annotations store chapter index, chapter number, section id and file simultaneously, a sign of identity uncertainty.
- Plain-text-only storage loses formatting (italics, emphasis, footnotes, tables); HTML is regenerated heuristically (dialogue-aware paragraphing), and paragraph index depends on that heuristic being stable, which makes paragraph-addressed anchors and future inline images brittle.
- PDF/TXT quality depends entirely on Calibre; no scanned-PDF or OCR path, and no quality gate beyond a few manifest notes.
- Preflight is interactive/manual and EPUB-only; chapter-title modes and manual text edits/merges bolt on after the fact.
- Book id is a user-supplied slug that is also directory name, DB key and route; renaming needs a dedicated script; the legacy fixture book has special-case code in the parser.
- Package portability depends on a hand-maintained list of portable tables and delete order; schema drift risks incomplete moves. Many separate pieces (book.json, per-chapter files, concatenated text, ingestion-config, images, cover) must stay consistent on disk.
- Images: `position`/`paragraphIndex` modelled but unused; no captions/OCR.
- Capability computation hits the DB and filesystem per call.

## Invariants that must hold

- Story chapters alone define chronology for progress, extraction and chat spoiler scope; non-story sections never advance it.
- Mapping a non-story section to a progress/spoiler position rounds DOWN to the last story chapter reached.
- One shared definition of section identity and locator translation for client, server, offline; a stored position resolves identically across network and offline copies.
- Section ids are unique within a book and survive re-ingest as far as the source allows.
- Only complete offline copies are offered as a fallback; an expired session must not lock out a downloaded book.
- Offline reader code must not import server modules.
- A control whose capability is false must not invoke anything (disabled or hidden).
- Book id is validated (safe charset) before any filesystem or DB use; asset paths are checked against traversal.
- Preflight excludes only on explicit human instruction; nothing is silently dropped.
- Each environment owns its DB; books move only as packages with verified checksums and matching schema version.
- Re-ingest must invalidate caches in other processes.
- Annotation anchors must resolve deterministically or report failure; never attach to an ambiguous passage.

## Keep

- Normalise-to-one-canonical-format idea (but consider doing it in-process).
- Story-chapters-as-chronology versus richer reader sections, with round-down mapping.
- Capability-based UI gating and the source seam (network vs offline copy).
- Manifest-plus-checksums package format with version and integrity check.
- Anchors that carry quoted text, context and hash, with exact-then-fuzzy resolution.
- Human-reviewed section roles with suggest-only exclusion.
- Raw/readable tier before any AI processing; capabilities derived from presence of data.
- Offline package carrying stable section ids.

## Drop

- Special-case legacy loader and sidecar files for the 1984 fixture.
- Parallel redundancy in annotation anchors (chapter index, number, id, file all stored) once one durable identity exists.
- Concatenated whole-book text file as a separate artifact kept in sync by hand.
- Unused image anchor fields until splicing is real.
- Hand-maintained portable-table list kept separate from the schema.
- Mtime-based manifest fingerprint polling if the rebuild has a single store.

## Rethink

- **One address space.** Define a single durable position: stable section id plus offset into normalised section text (or block id plus offset), derive chapter ordinal and spoiler gate from it. Server and client store the same thing; no chapter-index/section-index translation.
- **Content model.** Store a structured block model (paragraphs with inline marks, footnotes, images with anchors by block id) rather than plain text plus regenerated HTML, so paragraph indices and image placement are intrinsic and stable. Decide explicitly on CFI: probably not, because it ties to source EPUB markup; own block ids are more durable across re-ingest and PDF/TXT origins.
- **Stable ids.** Content-derived or assigned-at-import block and section ids, persisted, with a re-ingest diff/remap step for annotations and progress instead of heuristic id fallbacks.
- **Book id.** Opaque generated id separate from slug and title; slug is display/route sugar.
- **Import quality.** Native EPUB/TXT parsing, a PDF path with quality scoring and OCR fallback, an automated first-pass role classifier with review UI rather than CLI, and an import report.
- **Storage.** Consider one database (or one per book) holding book content and derived data, so a package is a single file plus assets; schema-driven export rather than a table list.
- **Capabilities** as an explicit, cached per-book record updated by pipeline stages, not recomputed from row counts.
- **Cover/metadata** as a first-class import step with provenance (source, edited by hand), including multiple-language handling.

## Key sources consulted (file paths only)

- /home/user/lore/AGENTS.md
- /home/user/lore/docs/RUNTIME-PATH.md
- /home/user/lore/docs/decisions/ADR-024-split-runtime-dbs-lorebook-packages.md
- /home/user/lore/docs/decisions/ADR-028-story-chapters-only-chronology.md
- /home/user/lore/docs/decisions/ADR-033-booksource-seam.md
- /home/user/lore/docs/decisions/ADR-047-reader-source-image-presentation-and-image-toggle.md
- /home/user/lore/docs/work/WI-068.md
- /home/user/lore/docs/work/WI-078.md
- /home/user/lore/docs/architecture/offline-reader.md
- /home/user/lore/src/lib/types/book.ts
- /home/user/lore/src/lib/types/annotations.ts
- /home/user/lore/src/lib/server/book-parser.ts
- /home/user/lore/src/lib/server/ebook-converter.ts
- /home/user/lore/src/lib/server/storage-paths.ts
- /home/user/lore/src/lib/server/admin/epub-preflight.ts
- /home/user/lore/src/lib/server/admin/book-metadata.ts
- /home/user/lore/src/lib/server/admin/guard.ts
- /home/user/lore/src/routes/api/admin/books/upload/+server.ts
- /home/user/lore/src/lib/reader/section-identity.ts
- /home/user/lore/src/lib/reader/progress-locator.ts
- /home/user/lore/src/lib/reader/source.ts
- /home/user/lore/src/lib/annotation-anchors.ts
- /home/user/lore/scripts/prepare-book.ts
- /home/user/lore/scripts/prepare-book-source.ts
- /home/user/lore/scripts/book-export.ts
- /home/user/lore/scripts/book-import.ts
- /home/user/lore/scripts/lib/book-package.ts

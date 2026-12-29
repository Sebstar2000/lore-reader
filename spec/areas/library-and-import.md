# Library and import

Area spec. It owns how books get into Lore, the canonical text every other area reads, content versions and anchor remapping, book metadata and visibility, collections as records, and library browsing. Requirement prefix: `LIB-`.

## 1. Purpose and scope

A reader or admin adds a book. Lore converts it into [canonical text](../foundation/data-model.md#2-canonical-text), detects its structure and a proposed profile, shows a preflight report, and on confirmation makes the book `readable`. No AI is needed for any of this (RL1).

In scope:

- Upload and formats: EPUB (first-class), TXT, text-based PDF; MOBI, AZW3 and DOCX only through optional external converters.
- Conversion to canonical text: sections, blocks, units, marks, notes, assets; normalisation, sanitisation, stable ids.
- The structure-detection hook that runs structure facets; profile detection; the preflight report and confirmation.
- Metadata, contributors, covers, series metadata, rights labels; visibility and ownership.
- Content versions, re-import and the anchor remap contract.
- The Canonical Text API.
- Collections as records: create, edit, detect, membership, order. The collection boundary rules belong to [boundary-and-context](boundary-and-context.md).
- Optional public-domain importers (D10); the portable book package; library browsing and search.

Not in scope: extraction and embeddings ([ingestion](ingestion.md)), rendering ([reading-engine](reading-engine.md)), downloads for offline use ([sync-and-offline](sync-and-offline.md)), user-data export (P4, [server-and-admin](server-and-admin.md)).

## 2. Dependencies

**Foundation:** [data-model](../foundation/data-model.md) sections 1 to 3 and 7; [invariants](../foundation/invariants.md) B6, B12, P2, P3, C1 to C5, RL1, RL4, RL6; decisions [D05](../decisions/D05-licence.md), [D06](../decisions/D06-canonical-format-and-disclosure.md), [D07](../decisions/D07-language-scope.md), [D10](../decisions/D10-public-domain-importers.md), [D12](../decisions/D12-facets-and-profiles.md).

**Contracts provided**

| Contract | Consumers |
|---|---|
| Canonical Text API (read, resolve, compare, display numbering, selectors) | every area |
| Anchor remap contract | annotations-and-notebook, ingestion, audio, conversation, sync-and-offline |
| Import API (upload, preflight, confirm, re-import) | web-app, apple-apps, server-and-admin |
| Library API (books, metadata, covers, visibility, browse, search) | web-app, apple-apps, sync-and-offline |
| Collections API (records, membership, order, suggestions) | boundary-and-context, conversation, web-app, apple-apps |
| Importer adapter interface | server-and-admin (configuration) |
| Book package format | server-and-admin |
| Library events: `book.ready`, `book.contentVersionChanged`, `book.profileChanged`, `book.deleted`, `collection.changed` | ingestion, audio, sync-and-offline, boundary-and-context |

**Contracts used**

| Contract | Owner | Use |
|---|---|---|
| Facet contract, part 1 (Structure) and part 4 (unit semantics) | [genres/README](../genres/README.md) | structure detection |
| Profile registry (profiles and their detection signals) | [genres/](../genres/README.md) | profile detection |
| Job and lease protocol | [ingestion](ingestion.md) | conversion and importer jobs |
| Provider layer, role `extract` | [ai-providers](ai-providers.md) | sample-based detection calls, under budgets (RL3) |
| Auth, roles, instance config, backups | [server-and-admin](server-and-admin.md) | permissions, converter paths, backup before destruction (RL6) |
| Sync protocol | [sync-and-offline](sync-and-offline.md) | user-owned collections; content version changes on devices |

## 3. User stories

1. As a member, I drop an EPUB on the library page, check a short preflight report and start reading in under a minute.
2. As a reader, I import a plain-text file from a public-domain archive and get proper chapters, not one long page.
3. As an admin, I enable a public-domain source and follow the setup guide's **Stoic collection recipe**: import a named list of public-domain works (Marcus Aurelius and Epictetus in George Long's translations) and make a `list` collection from them. Lore ships no books (C1); the recipe is documentation plus a one-click import list.
4. As a reader, I correct a section the importer took for a chapter when it is really a preface, so it never moves my progress.
5. As a reader, I replace a book's file with a corrected edition and keep my highlights; the few that cannot be found are shown to me, not lost.
6. As a reader, I keep a book private; nobody else in the household sees it or anything about it.
7. As a reader, I see that three books form a series and accept a suggested series collection in reading order.
8. As a reader of philosophy, I accept an "author works" collection so I can ask the author across their books.
9. As an admin, I move a fully processed book to another instance without paying for extraction again.
10. As a developer of another area, I resolve a locator to a point, compare two points and get the chapter number, without knowing any source format.

## 4. Requirements

### 4.1 Intake and formats

- **LIB-1** MUST accept EPUB 2 and EPUB 3 (reflowable), parsed in-process with permissively licensed code.
- **LIB-2** MUST accept TXT. It MUST detect encoding (BOM, then UTF-8 validity, then a single-byte fallback with a warning), join hard-wrapped lines into paragraphs and propose headings from layout patterns, all shown in the preflight report.
- **LIB-3** MUST accept text-based PDF through pdf.js (Apache-2.0). It MUST remove repeated running headers, footers and page numbers, join lines into paragraphs, use the PDF outline for sections where present, and record each block's source page. A PDF with no usable text layer MUST be refused with a message that OCR is not supported.
- **LIB-4** MOBI, AZW3 and DOCX MUST be accepted only if the admin has configured an external converter (for example Calibre `ebook-convert` or Pandoc). Converters MUST run as subprocesses with a timeout, output and size limits and a scratch directory, and MUST never be linked, bundled or shipped in the default image (D05). Without a converter the upload MUST be refused with a message naming the missing tool. Converter output is parsed as EPUB and the report names the converter and its version.
- **LIB-5** MUST refuse DRM-protected files with a plain message; Lore never removes DRM. Font obfuscation alone is not DRM.
- **LIB-6** MUST treat every upload as untrusted: configurable size limit (default 200 MB), archive limits (total uncompressed size, entry count, per-entry compression ratio), rejection of path traversal and links in archives, XML parsing with external entities and network access disabled, and no remote fetches during conversion.
- **LIB-7** MUST store the original file unchanged under the content version it produced, and MUST detect duplicates by source hash, offering the existing accessible book before importing a second copy.
- **LIB-8** SHOULD accept several files in one upload, each producing its own import record.

### 4.2 Conversion to canonical text

- **LIB-9** MUST produce sections, blocks and units exactly as defined in the [data model](../foundation/data-model.md#2-canonical-text). Nothing downstream may read source markup.
- **LIB-10** MUST normalise block text: Unicode NFC, whitespace collapsed, soft hyphens and zero-width spaces removed. Joiners that carry meaning (ZWJ, ZWNJ) are kept. Quotation marks and spelling are kept as in the source (D07).
- **LIB-11** MUST sanitise: only the canonical block types and marks survive; scripts, forms, embedded frames, event handlers, source CSS and embedded fonts are dropped. Images are decoded and re-encoded with metadata stripped; SVG is kept only after allowlist sanitisation (no scripts, no external references, no foreign objects), otherwise dropped with a warning.
- **LIB-12** Section boundaries SHOULD follow the source navigation and headings, not file boundaries. Section roles MUST be proposed from explicit semantics (EPUB `epub:type`, landmarks, `linear="no"` spine items), then title and position heuristics, each with a confidence. Where detection calls are made (LIB-20), a sure answer from the model MAY correct a role that rests on heuristics, never one the source marks.
- **LIB-13** Footnotes and endnotes MUST become `note` blocks in sections with role `notes`. Notes found inside a body section move to a generated `notes` section placed directly after it. Each note reference becomes a `noteref` mark targeting the note block; each note block lists its references.
- **LIB-14** Figures MUST become `figure` blocks referencing an asset, with alt text and caption. The caption is the block's text so it can be cited. Missing alt text is a preflight warning; Lore never invents alt text in R1.
- **LIB-15** MUST keep inline semantics as marks: emphasis, strong, small caps, links (internal links resolved to locators; external links kept as plain URLs, never fetched), note references, language (from `xml:lang`), and the two marks added by this spec: `linebreak` and `pagebreak` (see section 7).
- **LIB-16** Ids MUST be deterministic: the same source, converter version and confirmed preflight choices (which include the roles a model settled) produce the same section ids, block ids and content version (see decision LD1).
- **LIB-17** Conversion of a 150,000-word EPUB SHOULD finish within 30 seconds on the reference hardware, excluding any model call.

### 4.3 Structure and profile detection

- **LIB-18** After base conversion MUST run the structure-detection hook: each registered structure facet runs its detector in the contract's order (explicit semantics, then markup heuristics with confidence, then an optional model tie-break on a sample). Below the facet's threshold the text stays prose and the report says so.
- **LIB-19** The hook MUST be generic. It MUST NOT name genres or facets in its own logic; facets register detectors through the facet contract. R1 registers `prose` and `units`; `verse` and `script` register when their profiles ship.
- **LIB-20** MUST propose a profile, facet set and boundary policy with a confidence, from: metadata (subjects, classification codes, series data), structure signals from the hook, and, if the `extract` role is bound and detection calls are enabled, cheap model calls over short samples, capped in number and size (see "AI check at import" below). Profiles supply their own detection signals through the profile registry. Structure and sample signals adjust a proposal's confidence; without a sure model answer they never propose a profile on their own (see "Built at M05"), and a model answer that contradicts the metadata proposes none.
- **LIB-21** With no provider, or below a confidence threshold, MUST propose no profile and default the boundary policy to `progressive` (the safest). The book is still readable.
- **LIB-22** Every model call during import MUST go through the provider layer with budgets (RL2, RL3), be listed in the report, and send only the samples (C4).

### 4.4 Preflight and confirmation

- **LIB-23** MUST produce a preflight report (section 6.2) before any book becomes visible. The reader or admin MUST be able to: change section roles; merge or split sections at headings; exclude sections; accept or reject each detected structure and the unit boundaries; edit metadata, cover, rights label and visibility; choose profile, facets and policy; accept or reject proposed collection memberships.
- **LIB-24** Exclusions MUST be explicit. Only high-confidence boilerplate (a source's own table-of-contents page, source licence text) MAY be preselected for exclusion, visibly. Excluded content stays in the stored source and can be restored by re-import.
- **LIB-25** Confirmation MUST be atomic: canonical text, assets, book record and profile are written in one transaction; a failed or cancelled import leaves nothing visible (RL6). On success the book is `readable` and `book.ready` is emitted.
- **LIB-26** Admins MAY enable automatic confirmation for importer jobs when every confidence is above threshold and the report has no warnings.
- **LIB-27** Unconfirmed imports MUST expire after a configurable period (default 7 days) and their files be removed.

### 4.5 Metadata, contributors, covers, rights

- **LIB-28a** MUST record a book's **standard identifiers** where available (ISBN-13 and ISBN-10, the source's ebook id such as a Project Gutenberg number, other stable source ids), and MAY record an optional `workId` linking editions and translations of one work (light setup only: set by hand or from matching identifiers; no features depend on it in Release 1).
- **LIB-28** MUST read title, subtitle, contributors with roles, language, description (sanitised), publisher, identifiers, subjects, dates and series from OPF (Dublin Core, EPUB 3 `belongs-to-collection`, Calibre `calibre:series` and `calibre:series_index`), PDF info and DOCX core properties.
- **LIB-29** MUST store original publication date separately from edition date and an edition note, because rights and author-works order depend on them.
- **LIB-30** Contributors MUST be library records shared across books (section 7), matched by normalised name; admins MUST be able to merge and rename them.
- **LIB-31** Every metadata field MUST record its provenance: `source`, `importer`, `detected` or `edited` (with user id).
- **LIB-32** Covers MUST come from the source's declared cover, else an uploaded image, else a generated typographic cover (no AI). Source and uploaded covers are stored in standard sizes; the generated cover is drawn when served.
- **LIB-33** Editing metadata or the cover MUST NOT create a content version.
- **LIB-34** Every book MUST carry a rights label: `user-supplied` for uploads; `public-domain` with source, source id and note only from an importer or set by an admin.
- **LIB-35** Lore MUST NOT fetch metadata or covers from online services by default (P6).

### 4.6 Visibility and ownership

- **LIB-36** Every book is on one or more shelves (data model §3): the `library` shelf, its owner's `personal` shelf (a **private** book is one only there), or admin-made `shared` shelves. A private book, its knowledge and everything anchored to it are visible only to its owner (P2). Admins see only its size and owner for storage management. Admins MAY put a library book on shared shelves and grant users shelf membership; the web UI for shared shelves arrives with supervised accounts at the latest (D20).
- **LIB-37** Upload is open to every user (owner decision 2026-12-13, LO1). Uploads by admins and members go to the `library` shelf by default, or to the uploader's personal shelf if they choose; an instance setting MAY restrict library uploads to admins. A supervised user's uploads go to their personal shelf only, if a guardian allows uploads (E3). The owner of a private book MAY move it to the library if they may add library books.
- **LIB-38** A library book MAY become private only by an admin, and only while no other user has reading state or user data on it.
- **LIB-39** Deleting a book MUST take a backup first (RL6), show the number of users with data on it (counts only), and keep user data, which becomes `orphaned` with its quote selectors and stays in user export (P3, P4).
- **LIB-40** The owner or an admin MAY download the original source file.

### 4.7 Content versions, re-import and remap

- **LIB-41** A new content version MUST be created by re-import from a new file, re-conversion of the stored source (converter upgrade or changed preflight choices), a change of normalisation rules version, or a structure change (adding or removing a structure facet, changing unit boundaries or section roles). A change to section roles or unit boundaries alone, with every block's text unchanged, is a **structural revision**: knowledge is carried forward by locator (section 6.4) and only unit, apparatus and counting assignments are recomputed. Apparatus changes still apply B6, so a block that moves into or out of counting text re-runs the passes that read it.
- **LIB-42** Re-import MUST go through preflight with a diff summary: sections and blocks unchanged, changed, added and removed, and predicted anchor outcomes by status, as counts across all users (no user content, P2).
- **LIB-43** Confirming a re-import MUST take a backup (RL6), switch the book's current content version with compare-and-swap on the previous one, build the remap table, emit `book.contentVersionChanged`, and cancel running jobs for the old version. Facets with changed text become `stale` (ingestion decides what to re-run).
- **LIB-44** The remap contract (section 6.4) MUST classify every anchor as `exact`, `moved`, `fuzzy` or `orphaned`, never attach an anchor to an ambiguous match, and never delete one (P3).
- **LIB-45** Remapping MUST never make anything available earlier than before (review A1). A **reader point** (position, frontier, `reachedUnits`) MUST round down: the reader is treated as having read less. A **knowledge or turn stamp** (`learnedAt`, `asOf`, `firstSeen`, citations used as stamps, a turn's `boundaryAt`) MUST round up to the next point that exists in the new content version, or the item MUST be marked `unresolved` and not served. Because stamps are stored as locators (data model §2), a stamp whose block exists unchanged needs no rounding at all.
- **LIB-46** Superseded content versions MUST stay readable while anything references them or a device reports holding them, and for at least 90 days; remap tables are kept permanently, so an anchor pushed late from an offline device can still be remapped.

### 4.8 Collections

- **LIB-47** MUST support collections of kinds `series`, `author`, `list` and `comparison`, owned by a user or by the library (admins manage library collections).
- **LIB-48** MUST propose series membership from metadata at import (normalised series name plus a shared author), into an existing series collection or a new one, and let the reader confirm. Order comes from the series index (decimals allowed) and is editable.
- **LIB-49** MUST suggest an `author` collection for any contributor with the author role on two or more books the user can see; ordered by original publication date. Suggestions can be accepted or dismissed and are not re-offered after dismissal unless membership changes.
- **LIB-50** MUST let users create, rename, describe, reorder and delete their own `list` collections and add or remove members. `comparison` collections MAY be created by the conversation area through this API.
- **LIB-51** A library collection MUST contain only library books. A user's collection may contain library books and that user's private books; other users never see private members.
- **LIB-52** User-owned collections MUST carry the sync envelope ([data model §11](../foundation/data-model.md#11-sync-envelope)).

### 4.9 Public-domain importers (D10)

- **LIB-53** Importers MUST be off by default, enabled per source by an admin, and use only each source's sanctioned catalogues, feeds or bulk downloads, never page crawling (C1, C3).
- **LIB-54** Importers MUST rate-limit, cache catalogues and downloads, identify themselves with a generic client name, and allow catalogue refresh only on demand or on an admin schedule.
- **LIB-55** Importers MUST strip source boilerplate and trademark references where the source's terms require it, either completely or not at all, and record provenance (source, source id, edition, retrieval date, what was removed).
- **LIB-56** Imported books MUST carry the label "public domain in the US; check your country" with the source, and then use the normal pipeline.
- **LIB-57** Release 1 MUST ship a Project Gutenberg adapter that uses the offline catalogue and an official mirror, excludes works marked as copyrighted and distributed by permission, and identifies itself per the source's robot policy. The adapter interface (section 6.6) MUST make further free ebook sources easy to add; each is added only where its terms allow automated access (for example, Standard Ebooks restricts its feeds and bulk downloads to patrons and approved projects, so its adapter would use a patron's own credentials or individual downloads within its terms; verify). Adapter access rules MUST be checked against each source's current terms at build time. No source beyond Project Gutenberg is added until the owner asks for it (D25, E10).

### 4.10 Book package

- **LIB-58** (after Release 1) An admin (or a private book's owner) MUST be able to export a book as a book package and import it on another instance. The package never contains user data. A package of a book not marked public domain carries knowledge only, never the source file or canonical text, and applies only to a book the receiving instance already holds, matched by content version (review A32).
- **LIB-59** Package import MUST verify format version and checksums, apply the same untrusted-input limits and sanitiser as uploads, and recompute the content version hash, refusing on mismatch.
- **LIB-60** The set of book-scoped records in a package MUST come from schema declarations, not a hand-kept table list.

### 4.11 Browsing and search

- **LIB-61** MUST list the books a user can see, filterable by collection, contributor, profile, language, capability tier, visibility and reading status, and sortable by title, author, series order, date added and last read, with cursor pagination.
- **LIB-62** MUST search case- and diacritic-insensitively across title, subtitle, contributor names and alternate names, series, collection titles and subjects. Full-text search inside books is not this API.

## 5. Invariants

This area enforces **B6** (through point derivation), **B12** (unknown content version or failed remap is an error, never a silent fallback), **P2**, **P3** (main test owner), **C1**, **C3** (main test owner), **C4**, **RL1**, **RL4** (one import conversion per book at a time) and **RL6**.

| Id | Invariant |
|---|---|
| LIB-I1 | Canonical text is the only text other areas read. No API returns source markup or source HTML. |
| LIB-I2 | Ids are deterministic: same inputs, same ids and content version (LIB-16). |
| LIB-I3 | Within a content version, `seq` is unique and dense, and every block belongs to exactly one section. |
| LIB-I4 | A content version is immutable once confirmed. Changes create a new version. |
| LIB-I5 | Remapping never moves a reader point later, never moves a knowledge or turn stamp earlier, and never picks between equal candidates. |
| LIB-I6 | Nothing is excluded without an explicit, visible choice. |
| LIB-I7 | External converters never run in-process and never without a timeout. |
| LIB-I8 | A private book never appears in a library collection, a library listing or another user's search. |

## 6. Interfaces and contracts

### 6.1 Import API

| Operation | Input | Output | Errors |
|---|---|---|---|
| `startImport` | file, or importer ref `{source, sourceId}`, or package; options: visibility, target book (for re-import), `allowDuplicate` | ImportRecord (`received`) | `too-large`, `unsupported-format`, `converter-missing`, `drm-protected`, `duplicate` (with book id), `forbidden` |
| `getImport` | import id | status, progress, report when ready | `not-found` |
| `updatePreflight` | import id, report revision, edits (section 4.4) | new report and revision; affected stages re-run | `stale-revision`, `invalid-edit` |
| `confirmImport` | import id, report revision | book, content version; for re-import, remap summary | `stale-revision`, `conflict` (book changed), `job-failed` |
| `cancelImport` | import id | cancelled | |
| `reconvert` | book id, optional new preflight choices | ImportRecord against the stored source | `forbidden` |
| `updateBookProfile` | book id, profile, facets, policy | BookProfile; `book.profileChanged`. A structure-facet change starts `reconvert` instead | `forbidden` |

Import statuses: `received`, `converting`, `awaiting-confirmation`, `confirmed`, `failed`, `cancelled`, `expired`. Conversion runs as a server-local job through the job protocol; it is not leased to workers, because the server is the only writer and holds the converters.

### 6.2 Preflight report

| Part | Content |
|---|---|
| Source | format, size, hash, converter and version, duplicate matches |
| Sections | ordinal, title, level, proposed role, confidence, reason, what the AI check made of it, word count, preselected exclusion |
| Structure | per structure facet: applied or not, confidence, evidence (semantic markup, heuristic, model), affected sections, units with titles and ranges |
| Profile | proposed profile, facets, policy, confidence, signals used, what the AI check said |
| AI check | model, calls, sections asked and changed, kind of book, why it stopped early (cost is in the call records) |
| Metadata | fields with provenance; cover preview; proposed contributors and matches |
| Collections | proposed series membership and order; author-works suggestion |
| Rights | proposed label and note |
| Warnings | missing alt text, dropped SVG, low PDF text quality, encoding fallback, empty sections, unresolved internal links, untested language for AI features (D07) |
| Re-import only | diff summary and predicted anchor outcomes (LIB-42) |

### 6.3 Canonical Text API

All reads take a book id and a content version (default: current), check access (P2), and fail with `unknown-content-version` rather than falling back (B12). This API serves reading, offline download, ingestion and remap. It is **not** a reader-facing knowledge path: conversation, explorer, recaps and notebook drafts read text only through the [bounded data layer](boundary-and-context.md), which uses this API underneath (B3).

| Operation | Semantics |
|---|---|
| `getManifest` | sections (id, ordinal, role, counts, title, level, first and last seq, unit ids), units, assets, stats (blocks, words, counting length), content version, converter version, current version |
| `getSection`, `getBlocks(range of seq or ids)`, `getUnit` | blocks with type, text, marks, attrs, unit id |
| `getAsset` | bytes, media type, dimensions, size variant |
| `getBundle` | the canonical text bundle: one serialisation of a whole content version (JSON per section plus assets), reused by offline download and the book package |
| `resolveLocator(locator)` | section, unit, point, `counts`; errors `unknown-block`, `offset-out-of-range` |
| `toPoint(locator)` | `(seq, offset)`. In apparatus: a `note` block maps to the point of its earliest note reference; anything else maps to the end of the last counting block before it (B6) |
| `compare(a, b)` | order of two points or locators |
| `textOf(range)` | normalised text of the range |
| `makeSelector(range)` | text-quote selector built the same way everywhere: `exact`, plus 32 UTF-16 units of `prefix` and `suffix` |
| `findQuote(selector, scope)` | candidate ranges with scores |
| `display(locator)` | section title, chapter number, part number, percentage, source page if known |

Display rules: chapter numbers count `body` sections of the top level in reading order, separately from `part` dividers. Percentage is the UTF-16 length of counting text before the point over the total counting length. Apparatus shows its rounded-down percentage. None of these are stored as coordinates (D06).

### 6.4 Anchor remap contract

`remap(bookId, fromVersion, toVersion, anchors[])` returns, per anchor, a status, the new range (unless orphaned) and a score. `remapPoint(bookId, from, to, point)` returns a point. Versions more than one step apart are remapped by composing remap tables.

| Status | Meaning |
|---|---|
| `exact` | The anchor's blocks exist unchanged in the new version; range unchanged. |
| `moved` | The `exact` text was found once in the new version, at another block or offset. |
| `fuzzy` | The text was not found exactly; one best match is above the similarity threshold (default 0.85) and clearly ahead of the runner-up. Shown for review. |
| `orphaned` | No match above threshold, or tied candidates. Kept with its selector and shown, never dropped. |

Search order: the block-id map, then the same section neighbourhood, then the whole book. `remapPoint(…, direction)` takes a direction. `down` (reader points) takes the last block at or before the point whose text survived, so reader points never move later. `up` (knowledge and turn stamps) takes the first surviving block at or after the point, or returns `unresolved`, so stamps never move earlier (LIB-45, LIB-I5).

**Knowledge across content versions.** Stamps and citations on knowledge are locators (`blockId`, `offset`), not points (data model §2). Knowledge whose cited and stamped blocks all exist unchanged in the new content version is carried forward as is; its points are re-derived in the new version. Knowledge that cites or is stamped at a changed or removed block is dropped, and the sections holding those blocks are queued for re-extraction. Progressive snapshots are re-run from the first changed section onward, because each snapshot depends on the one before. Nothing with an unresolved stamp is served (B12, BND-15, ING-44).

Each area applies results to its own records: annotations and cards (annotations-and-notebook), knowledge carry-forward as above (ingestion), timing tracks per changed section (audio), turn citations and `boundaryAt` lazily on read, rounding up (conversation), reading state, rounding down (sync-and-offline).

### 6.5 Library and collections API

Books: `listBooks(filter, sort, cursor)`, `searchBooks(query)`, `getBook`, `updateMetadata`, `setCover`, `setVisibility`, `deleteBook`, `downloadSource`, `exportPackage(parts)`. Contributors: `listContributors`, `mergeContributors`, `updateContributor` (admin). Collections: `list`, `get`, `create`, `update`, `delete`, `addMember`, `removeMember`, `reorder`, `listSuggestions`, `acceptSuggestion`, `dismissSuggestion`. Every operation checks ownership and visibility on the server (P1, P2).

### 6.6 Importer adapter

An adapter declares: id, display name, terms reference, access method (bulk file, catalogue dump, feed), rate limit, boilerplate rules and rights note. It implements `readCatalog` (download and parse the source's catalogue) and `fetchBook(sourceId)`, returning a file plus identifiers and provenance that then enter `startImport`. Caching the catalogue, searching it, rate limiting, download caching, jobs and the rights label are shared code, not per adapter (amended at M20). Fetches run as jobs.

### 6.7 Book package

A single archive: `manifest.json` (package format version, schema version, book metadata, contributors, rights label, profile, content version, converter version, file list with SHA-256), the source file, the canonical text bundle, the cover, and optional parts: knowledge (entities, facts, snapshots, passages, with facet ids and versions), embeddings (kept only if the target uses the same model id) and narration (audio and timing tracks). The book id is kept. On import: if the id is unknown, the book is created; if it exists with the same content version, missing parts are offered; otherwise the package is treated as a re-import (with remap preview) or imported as a new book with a new id. Knowledge for a facet version the target does not have is dropped and the facet marked `stale`. A package of a private book imports as private to the importing user.

## 7. Data model sketch

Refinements of the [foundation](../foundation/data-model.md). Fields marked **(extension)** add to foundation records.

| Record | Fields |
|---|---|
| Book (extension) | subtitle, sortTitle, description, publisher, originalPublished, editionDate, editionNote, identifiers[], subjects[], seriesMeta {name, index}, coverAssetId, addedBy, addedAt, status (`ready`, `deleted`), provenance per metadata field |
| Contributor (new) | id, name, sortName, altNames[], identifiers[] (as found in metadata, never fetched). Book contributors reference it with a role |
| ContentVersion (new) | id (hash), bookId, previous version, converter id and version, source file hash, preflight choices, stats, structure results, status (`current`, `retained`, `pruned`), created |
| Section (extension) | sourceRef (source document and fragment, for id derivation and diagnostics) |
| Block marks (extension) | `noteref` {target block id}; `linebreak` (zero-length, a hard line break in prose); `pagebreak` {label} (print page boundary from an EPUB page list or PDF page) |
| Block attrs (extension) | `note`: label, refs[]; `table`: cells with offsets into `text`; `sourcePage` |
| Unit (extension) | id, kind (`poem`, `essay`, `story`, `letter`, `play`, `case`), title, ordinal, startSeq, endSeq, detection confidence |
| Asset | id (content hash), bookId, media type, size, width, height, role (`figure`, `cover`), sourceRef |
| ImportRecord | id, requestedBy, kind (`upload`, `importer`, `package`, `reconvert`), target book id, file name, source hash, format, converter, status, report and revision, choices, error, timestamps, expiry |
| RemapTable | from version, to version, block map (old id → new id or none, status), section diff, summary counts |
| Collection (extension) | description, coverAssetId, members {bookId, order (decimal), source (`metadata`, `author-match`, `manual`), addedBy}, seriesKey |
| CollectionSuggestion | user id, kind, key, book ids, status (`pending`, `accepted`, `dismissed`) |
| ImporterSource | adapter id, enabled, settings, catalogue cached at, last fetch, error |

The content version hash covers sections (id, role, title, level), blocks (id, seq, type, text, marks, attrs), units, and asset hashes. It excludes metadata and covers (LIB-33).

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made in this spec**

- **LD1. Section ids.** Options: derived from position and title; derived from the source reference; or carried forward by matching. Chosen (amended 2026-12-13): on first import a section id is a hash of the **source identity** and its source reference (or role, ordinal and title where the format has none). The source identity is the book's strongest standard identifier (for example an ISBN or a source ebook id) plus the source file's hash, never the instance's book id, so two instances importing the same file produce the same section ids, block ids and content version. This is what lets a knowledge pack for a public-domain book be shared between instances later. On re-import, new sections matched to old ones (source reference, then title, then block overlap) reuse the old section id, so unchanged blocks keep their ids even when files are reorganised. Block ids then follow the data model. Trade-off: ids depend on the previous version, which is acceptable because they stay deterministic given it.
- **LD2. Notes live in apparatus.** Footnotes move to a generated `notes` section after their body section (LIB-13), so reading a note never counts as reading, and a note's point is its reference's point. This refines B6 for endnotes at the back of a book.
- **LD3. Roles and structure are part of the text.** Changing them creates a content version; this keeps points and the apparatus rule tied to one immutable version. Because knowledge stamps are locators, a structure-only change (a structural revision, LIB-41) carries knowledge forward and does not switch AI features off or queue a full paid re-extraction.
- **LD4. Packages keep the book id** and may carry knowledge and narration, so a processed book moves without paying for extraction again.

**Open, with recommendations**

- **LO1. Who may add library books.** Options: admins only; members by default with an admin switch. Recommend members by default (the household vision is a shared library), with an instance setting to restrict.
- **LO2. Model call in profile detection.** Recommend on by default when the `extract` role is bound, with an admin switch, because the cost is a few thousand tokens and it is shown in the report.
- **LO3. In-process MOBI and DOCX.** foliate-js (MIT) can parse MOBI and Mammoth.js (BSD-2-Clause, verify) can read DOCX. Recommend evaluating after R1 to remove the converter dependency for common formats.
- **LO4. Low-quality PDFs.** Recommend importing with a warning above a minimum text-quality score and refusing below it; the score is tuned on fixtures.

## 9. Lessons from v1

- Converting everything to one format was right; doing it only through an external tool made non-EPUB quality uncontrollable. Parse common formats in-process.
- Storing plain text and regenerating display markup by heuristic made paragraph addresses brittle and lost emphasis, notes and tables. Store structured blocks with marks.
- Two or three index spaces (chapter, section, paragraph) needed translation everywhere and placed readers wrongly. One coordinate system only (D06).
- Section ids with title or position fallbacks broke on re-import; annotations stored several ids at once out of uncertainty. Derive ids deterministically and remap explicitly.
- A user-supplied slug used as id, directory and key made renaming hard. Opaque ids; the slug is display only.
- Human-reviewed section roles with confidence and suggest-only exclusion worked; an interactive command-line review did not scale. Keep the review, in the app.
- A package with a manifest, checksums and versions made moves auditable; a hand-kept table list drifted. Declare portability in the schema.
- Capabilities derived from real data kept the UI honest. Keep that, recorded per stage rather than recomputed per request.

## 10. Acceptance criteria and evals

Deterministic suites, no model calls (recorded responses replayed where detection uses a model):

1. Every R1 fixture in `fixtures/` (prose fiction, a philosophy text, an essay collection with units) imports from EPUB with correct section roles, notes linked both ways and figures with captions.
2. The same work as a hard-wrapped TXT and as a generated text PDF imports with chapters detected; a scanned PDF is refused with the OCR message.
3. Importing the same file twice gives the same content version and ids; changing only metadata gives no new version.
4. A synthetic edit suite (typo fixes, paragraph splits and merges, moved sections, deleted passages, duplicated sentences) remaps every seeded anchor to the expected status, with zero anchors attached to an ambiguous match, zero reader points moved later and zero knowledge or turn stamps moved earlier. A structure-only change carries every fact forward unchanged.
5. A security corpus (archive bomb, path traversal, XXE, script and event-handler injection, malicious SVG, DRM-encrypted EPUB, converter that hangs) is refused, sanitised or timed out as specified, with no partial book left.
6. Series detection works on an EPUB 3 collection fixture and a Calibre-metadata fixture; author-works suggestions appear at two books.
7. Package round trip into a fresh instance yields identical content version, block ids and knowledge counts.
8. Visibility: a private book never appears in another user's list, search, collection or API response (shared test with server-and-admin).
9. The whole flow from upload to reading works with no provider configured (RL1).
10. Profile detection proposes the correct profile for each R1 fixture with recorded model responses, and `progressive` with no profile when the model is absent and metadata is silent.
11. Structure detection precision and recall are measured by each structure facet's eval suite through this hook.
12. A 150,000-word EPUB converts within LIB-17's target.

## 11. Out of scope, or later

- OCR for scanned PDFs, fixed-layout EPUB and comics (after R1).
- In-place import of an existing Calibre library folder, and bulk folder watch (after R1).
- Serving OPDS catalogues and a KOSync-compatible endpoint (after R1; see [sync-and-offline](sync-and-offline.md)).
- Importing EPUB media overlays as narration (owned by [audio](audio.md), after R1).
- MathML beyond its text alternative; right-to-left and non-Latin layout testing (after R1, D07).
- AI-drafted alt text, metadata lookup from online services (later, opt-in only).

## New terms for the glossary

- **Preflight report**: the import summary the reader or admin confirms before a book becomes readable.
- **Remap table**: the stored mapping of blocks from one content version to the next, used to remap anchors and points.
- **Book package**: a portable archive of one book (source, canonical text, optional knowledge and narration, no user data) for moving between instances.
- **Contributor**: a library-level record of a person credited on books (author, translator, editor, illustrator), distinct from an entity in a book.
- **Canonical text bundle**: the single serialisation of a content version's canonical text and assets.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M02 Accounts, sessions and shelves | LIB-36 to LIB-38 |
| M04 EPUB and TXT import to canonical text | LIB-1, LIB-2, LIB-5 to LIB-17, LIB-23 to LIB-27, LIB-41 to LIB-46, with the parts listed under "Built at M04" below arriving later |
| M05 Metadata, profile detection and the library | LIB-18 to LIB-22, LIB-28, LIB-28a, LIB-29 to LIB-35, LIB-39, LIB-40 (moved from M02 on 2026-12-13: deleting a book and downloading its source need stored books and source files), LIB-61, LIB-62 |
| M20 Project Gutenberg importer | LIB-53 to LIB-57, and LIB-26 for importer jobs |
| M23 Collections and collection-scoped voices | LIB-47 to LIB-52 |
| After Release 1 | LIB-3, LIB-4, LIB-58 to LIB-60 |

### Built at M04 (2026-12-13)

How M04 met its requirements, and the parts that arrive with later milestones because the things they act on do not exist yet.

- **LIB-8** is met by the import API taking one file per request: a client uploading several files sends one request each, and each produces its own import record.
- **LIB-9** units are empty until the structure-detection hook (LIB-18, M05) and the `units` facet (M21) produce them. Built at M21: units are detected at import and stored with the canonical text (see [philosophy-and-essays, Built at M21](../genres/philosophy-and-essays.md#built-at-m21-2026-12-18)); preflight lists them and accepts `units` edits (LIB-23), and `per-unit` is offered once a book has units.
- **LIB-11**: PNG and JPEG are re-encoded; GIF is re-encoded as PNG (first frame); other raster formats (WebP, TIFF, BMP) are dropped with a warning, since there is no permissive pure-JavaScript re-encoder for them yet.
- **LIB-23**: M04's preflight edits cover the title, section roles, merges, splits at headings, exclusions and visibility (chosen at upload). Structures and unit boundaries (M05, M21), other metadata, cover and rights (M05), profile, facets and policy (M05) and collection memberships (M23) are added with those milestones.
- **LIB-25**: the profile is written from M05. **LIB-26** applies to importer jobs, which start at M20.
- **LIB-37**: supervised readers are refused uploads until supervised accounts and the guardian setting exist (M27).
- **LIB-43**: cancelling running jobs for the old version and marking facets `stale` start with the job table (M15); M04 has no jobs or facets to act on.
- **Remap (section 6.4)**, refinements found while building the remap suite:
  - When a re-import reorders sections, a reader point rounds down to the last surviving block that is before it in **both** versions, so a chapter moved later cannot carry a reader forward. When no such block exists, the point is the start of the book (offset 0 of its first block).
  - A stamp whose block survives stays where it is. A stamp that has to leave its block rounds up past every surviving block that was before it in the old version, so text moved earlier cannot pull it back; if no block is left after that, the stamp is `unresolved`.
  - A `moved` match of short text (under 32 UTF-16 units) needs its stored context to agree. Exact text found without that agreement is `orphaned` and is not passed on to the fuzzy search, so a common phrase is never attached elsewhere in the book on text alone.
  - `exact` checks the anchor's context only within its own sections, so an edit in a neighbouring section does not demote it.
  - A quote may cross a section boundary: its selector's context and the exact-text search use the whole book's text, blocks joined with a line break, the same text a range reads as.
- **B6 in the Canonical Text API**: a locator in apparatus maps to the point just after the last counting block before it; a note maps to the point of its earliest reference (LD2).

### Built at M05 (2026-12-13)

How M05 met its requirements, the product calls made while building it, and the parts that arrive later.

- **LIB-18, LIB-19**: the structure-detection hook runs every registered structure facet in order and names none itself. M05 registers `prose` only; `units` registers with its module (M21), `verse` and `script` with their profiles. The report lists each facet's result.
- **LIB-20, LIB-21 (refinement)**: profiles register their own detection signals (fiction and philosophy from their genre documents: subjects and classification codes, dialogue density, recurring names, "Chapter N" headings, note density, argument markers). A profile is proposed only when the book's **metadata** names its kind of book; structure and sample signals raise or lower the confidence and are shown in the report, but alone they never propose a profile, and a metadata signal alone (a matching subject, 0.55) is under the 0.6 threshold, so it needs a supporting signal (series data or one from the text), because without the model tie-break they cannot tell a novel from a narrative history and a wrong `open` policy would spoil the book. Otherwise the book has no profile and `progressive`, as LIB-21 says, and the report says which way the text leans so the reader can choose. The sample model calls (LIB-20, LIB-22) were added on 2026-12-28: see "AI check at import".
- **LIB-23**: preflight now also edits every metadata field, the cover (the source's or a generated one), the rights label (public domain only by an admin), and the profile and policy. The `per-unit` policy is refused until units exist (M21). Accepting or rejecting structures beyond prose arrives with those facets; collection memberships with collections (M23).
- **LIB-28**: EPUB metadata comes from Dublin Core, EPUB 3 refinements (`title-type`, `role`, `file-as`, `belongs-to-collection` with `group-position`), EPUB 2 `opf:` attributes and Calibre's series meta. Contributors keep the MARC roles `aut`, `trl`, `edt` and `ill`; other roles (producers, transcribers, designers) are not library contributors and are left out. Plain text reads "Field: value" header lines (authors, translators, editors, illustrators, language, release date) and an "[EBook #n]" number, which becomes the strongest identifier. PDF and DOCX metadata arrive with those formats. The description is reduced to plain text.
- **LIB-29**: an EPUB 2 `original-publication` date is the original date; an unnamed or `publication` date is the edition date; dates are kept as `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
- **LIB-30**: contributors are matched by a folded name key (case, diacritics and punctuation ignored). Renaming keeps the old spelling as an alternate name, and merging moves the books and names over, so later imports with either spelling match. Admins do this through the API; the admin page for it arrives with M28.
- **LIB-31**: provenance per field is `source`, `importer` (a server-made import such as the sample book), `detected` (the sort title and a title from the file name) or `edited` with the user and time.
- **LIB-32**: stored covers are JPEG at 160, 400 and 800 pixels wide (never scaled up). The generated cover is an SVG drawn on request from the title and authors, so it follows metadata edits and needs no file. Cover URLs carry a version and are cached for good.
- **LIB-34**: the bundled sample book (SRV-16) is the first importer-labelled book; LIB-56's wording ("public domain in the US; check your country") is in its note.
- **Re-import**: a re-import replaces the text only; the book keeps its metadata, cover (an uploaded one included; the report shows `keep`), rights label and confirmed profile unless the preflight changes them.
- **LIB-39**: an admin may delete any book; an owner may delete their private book, or their library book while nobody else has data on it. Deleting takes a backup, removes the book from every shelf, cancels its open re-imports, deletes its text, section, unit, asset and cover rows, and keeps the book record as a tombstone with its content versions marked `pruned`, so user data on it stays as orphaned and in export. The files (source, assets, covers) are removed later by the hourly file collection, once no retained backup names them, so every kept backup still restores (SRV-O1). Counts of other readers with data come from a registry the areas that own such data fill (reading state M08, annotations M09).
- **LIB-40**: the original file of the current content version, for its owner or an admin.
- **LIB-61**: the filters and sorts built are listed in [web-app](web-app.md) "Built at M05"; collection filters arrive with M23. M08 added the reading-status filter (`reading`: not started until the frontier first moves, reading, finished from 99% of the counting text, all from the caller's own current pass) and sorting by last read (the reading state's last change, then unopened books newest first). Pagination keys on the sort value and book id, so pages stay correct as books are added. The capability tier filter (integration check after M10, 2026-12-16) matches the book's own tier as its view reports it: `searchable` while its passages are ready for its current text in the current embedding space, otherwise `readable`; nothing is `full` before M15. Re-imports re-index passages and deleting a book removes its passages and vectors.

### AI check at import (2026-12-28)

What LIB-20 to LIB-22 left until the `extract` role existed, built after a live trial on 30 public-domain books (574 sections, hand labelled): the rules had 476 section types right and DeepSeek V4.1 Flash 567; for the kind of book, 19 and 30 of 30. Code: `server/src/library/ai-check.ts`.

- **What is asked**: one short question per section ("what kind of section is this?") and, for a new book, one about the book ("what kind of book is this?"). One section per question is what the trial tested. A section's sample is its place and word count, its title and its neighbours' titles, and its first 700 and last 200 characters; the book's is its title, subjects, up to 12 section titles and three extracts of 900 characters. Nothing else is sent (C4). The upload page tells every reader that this may happen, private books included; the admin's AI page gives the detail.
- **When**: after conversion, before the report, if `extract` is bound and the admin setting `library.aiCheck` is on (the default; Admin, Library). Never for sections the source itself marks (`epub:type`, landmarks) or whose role a person chose, nor for the bundled samples. A re-import keeps the book's profile, so the book question is left out.
- **Limits**: at most 600 sections (300 from each end of a longer book), the usual call cap, budgets charged to whoever adds the book, two minutes in all. Calls are recorded with purpose `import-check`.
- **What an answer does**: at confidence 0.8 or more it sets the proposed role; below that the rules' role stands with confidence 0.5, so an importer job waits for a person (LIB-26). A section of more than 60 words is never made a part divider. Answers that together would take more than half of the main text's words out of it are not used at all. No answer preselects an exclusion (LIB-24).
- **Kind of book**: the answer is a signal of kind `model` for the profile that covers it. It can propose a profile where the metadata is silent, or settle metadata that names two. When it contradicts the metadata, or names a kind with no profile yet (drama, poetry, science, life, practical) against metadata that names one, nothing is proposed and the policy is `progressive` (LIB-21). An importer job confirms an `open` book by itself only when the metadata names that kind and no other.
- **It can only help**: with no model, a refused budget, a failure or the time limit, the rules' proposals stand and the report says why the check stopped. Cancelling the import stops the questions, and a late answer is dropped.
- **LIB-16**: the answers are kept beside the converted text until the import ends, so edits and confirmation see the same proposals. Once a check has run, even in part, every section's role is stored with the version's choices (marked as settled, not chosen by a person), so converting that version again asks nothing and gives the same text. A settled role whose section a newer converter no longer has is dropped. A book imported before this check is asked about at its first re-conversion, and the preflight shows what would change. Taking back a split drops the choices of the section it had made.

### Built at M20 (2026-12-13)

How M20 met its requirements, and the product calls made while building it.

- **Adapter interface (section 6.6, amended)**: an adapter declares its id, display name, terms (link, date checked, summary), access method, request interval, boilerplate rule and rights note, and implements `readCatalog` and `fetchBook`. Caching the catalogue, searching it, rate limiting, download caching, jobs, the import and the rights label are shared code, so adding a source is one file (`server/src/importers/`). An importer's import record has kind `upload` (the M04 check allows `upload` and `reconvert`); its fetch job and the book's `book_sources` record say it came from an importer.
- **LIB-53**: each source is an instance setting, off by default. Any reader who may add books can use an enabled source (product call): the fetched book goes through the same rules as an upload (the library or their private shelf, members-may-add, quota), and supervised readers are refused until M27.
- **LIB-54**: requests to a source go one at a time, two seconds apart (the Project Gutenberg robot policy's own example), with the client name `LoreReader/<version> (self-hosted e-reader; public-domain importer)` and nothing about the instance or its users. Book files and catalogue records are cached for seven days. The catalogue is refreshed only when an admin asks; a schedule is not built (the requirement allows either). The catalogue is a file under `<data>/importers/<source>/`, not database rows: it is a regenerable cache, so refreshing it is not a bulk database operation and backups stay small (RL6).
- **LIB-55**: the Project Gutenberg stripper removes the header, licence footer, generated cover and cover page, generator marks, identifiers and links, then checks that no reference to the source is left in any text file. If one is (a book that names the source in its own text), the file is used unchanged with its licence, and the preflight preselects the licence section for exclusion as for an upload. Provenance (source, source id, mirror URL, edition from the source's header, retrieval time, treatment and what was removed) is a `book_sources` record shown on the book page and in the Book API as `importedFrom`.
- **LIB-56**: the label is `public-domain`, source "Project Gutenberg", the source's book number, and the note "Public domain in the US; check your country."
- **LIB-57**: checked against the source's robot policy on 2026-12-13. The catalogue is the offline CSV feed (`cache/epub/feeds/pg_catalog.csv.gz`), text entries only. Books and their catalogue records (RDF) come from an official mirror, `https://gutenberg.pglaf.org/` by default (the source's own high-speed mirror, which carries the generated EPUB files), configurable as `importers.gutenbergMirrorUrl`. A book is fetched only when its record says "Public domain in the USA.", and refused again if the file's own package metadata says otherwise; anything else, including no statement, is refused (fail closed) and the entry is then hidden from search. The CSV catalogue has no rights column, which is why the check is per book.
- **LIB-28 for importers (checkpoint fixes, 2026-12-18)**: the catalogue record the adapter already fetches for the rights check also fills what the file lacks, because the generated files miss what the source's page shows. Its contributors (roles `aut`, `trl`, `edt` and `ill` only, as for EPUB) merge with the file's by role and person (the same words in any order, from the name or the sort name): a match takes the record's name in reading order and its sort name, file contributors the record does not name stay, and record contributors the file lacks are added after them. Names are in reading order ("Doe, Jane" reads "Jane Doe", a lower-case rank is left off, a title after the comma such as "Emperor of Rome" keeps the name as written) and the catalogue form as the sort name; its summary is the description when the file has none, kept with the source's "automatically generated summary" note; its Library of Congress subject headings follow the file's subjects; its language fills a gap. Each field it sets is marked as from the importer. Producer and transcriber credits, bookshelves and the reading-ease score are not library metadata and are left out.
- **LIB-28a, LD1**: an imported book's identifiers are the source's (`gutenberg:<number>`) first, plus any ISBN the file declared, in place of the file's source links; the source identity uses the source's id, so two instances importing the same book get the same ids.
- **LIB-26**: off by default (`importers.autoConfirm`). A job confirms itself only when the report has no warnings and no duplicates, a profile is proposed with confidence at least 0.6 (the profile threshold), and every section's role confidence is at least 0.6. Anything else waits for a person.

### Built at M19: security review (2026-12-28)

Any member can upload, so a hostile or broken file must cost only its own import.

- **Disk**: imports aim to leave 256 MB free on the disk, for the database, its backups and small files such as covers. An upload, a conversion, a confirmed book and a re-conversion each claim room before they write, and room claimed by one is not offered to another, so uploads arriving together cannot pass the floor between checks. A file is counted with the whole blocks and the directory entry it takes, not only its length. Without room they stop with `import.disk-full`, and an import waiting for confirmation can be confirmed later. It is a target kept by counting, not space set aside: the file system's own records are only allowed for, and the database, backups, catalogue downloads and other programs are not held to it. A disk filled by those is what the low-space warning is for (SRV-40). One user may have 200 imports open at once (`import.too-many-open`). Staging files left behind by an interruption are removed after a day.
- **Isolation**: converting a book, and drawing covers, run in workers with a time and memory limit. The conversion worker also tries the work that preparing the book will later need, and refuses a book that would hold the server up. An import whose conversion was running at two stops of the server fails with `conversion-interrupted` rather than being tried for ever.
- **Images**: before decoding, a PNG's data must match the size it declares, a GIF's first frame must lie inside its canvas, and a JPEG may have 64 scans. An SVG is refused when its references would expand past 100,000 elements, form a cycle, or its styles use escapes. A book's images have a total size limit.
- **LIB-37 and quotas**: the private-shelf quota counts what a book takes once stored, not the size of its zip. Role, shelf access and quota are checked again when an import is confirmed, inside the transaction that adds the book.
- **LIB-54**: the Gutenberg importer follows at most five redirects and stays on the host it asked, checking each one before following it.

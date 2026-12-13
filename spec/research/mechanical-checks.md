# Mechanical checks

Run by a Sonnet subagent on 2026-12-11.

Scope: 71 markdown files under `spec/` (including `spec/research/`) plus the root `README.md`. No spec file was edited. Scripts live in the session scratchpad and are not part of the pack.

## 1. Links

- Links checked: 668 relative markdown links (17 of them with `#anchor`), including links whose text wraps across lines. External `http(s)` links were not fetched.
- Broken file links: none.
- Broken anchors: none.
- Links inside code spans and fenced blocks were ignored.

## 2. Requirement, invariant and decision references

Method: 1,465 id mentions matched against definitions (list item starting `**ID**`, table first cell `| ID |`, heading, or area-local ids such as `LD1`, `ND5`, `QO3`, `OD-1`, `SRV-D2`, `EXP-OD1`). 1,081 distinct ids are defined.

**Citations with no definition anywhere: none** (for every `PREFIX-N` requirement id of LIB, SRV, BND, ENG, WEB, SYNC, AUD, NOTE, CONV, AI, EXP, QA, ING, APP, FIC, PHIL, SH, BIO, HIS, POE, DRA, TC, SCI).

**Foundation invariants:** ids cited range over B1 to B12, G1 to G6, P1 to P7, C1 to C5, S1 to S6, R1 to R6. No out-of-range id (no B13, G7, P8, C6, S7, R7) appears. Note: `R1` to `R6` collide in notation with release names (R1, R2 ...); the check could not distinguish them mechanically, but every R2 to R6 hit read in context was an invariant citation.

**Decision ids:** every `D01` to `D16` citation exists in `decisions/README.md`; no `D00` or `D17+` anywhere.

Notation inconsistencies (informational, not broken):

- `PROGRESS.md` lines 27 to 35 use unpadded `D1` to `D9` as row ids, while the rest of the pack uses `D01` to `D16`. Three decision files also use unpadded forms in prose: `D16-web-online-only.md:3` (D9), `D14-progressive-generation.md:3` (D9), `D12-facets-and-profiles.md:3` (D1, D11).
- Several definitions are written inline in a sentence rather than at the start of a list item or table row, so a stricter reader would miss them: `FIC-I1`, `FIC-I2`, `FIC-I3` are defined inline at `genres/fiction.md:177` (cited at `fiction.md:200`).

Cross-file citations of area-local ids (each resolves in its home file; listed because the local id is meaningless without the file name):

| Citing location | Id | Defined in |
|---|---|---|
| areas/boundary-and-context.md:99 | `D-ENG-5` | areas/reading-engine.md |
| areas/server-and-admin.md:134 | `LO1` | areas/library-and-import.md |
| areas/web-app.md:69 | `SRV-D4` | areas/server-and-admin.md |
| foundation/architecture.md:39 | `EXP-OD1` | areas/explorer-views.md |
| foundation/data-model.md:53 | `LD2` | areas/library-and-import.md |
| foundation/invariants.md:15 | `NOTE-I4` | areas/annotations-and-notebook.md |
| genres/README.md:47 | `ING-O4` | areas/ingestion.md |
| genres/biography-and-memoir.md:146 | `BND-I4` | areas/boundary-and-context.md |
| genres/history.md:154 | `EXP-OD3` | areas/explorer-views.md |
| genres/philosophy-and-essays.md:222, 346 | `ND2` | areas/annotations-and-notebook.md |
| genres/philosophy-and-essays.md:237 | `NOTE-I5` | areas/annotations-and-notebook.md |
| genres/philosophy-and-essays.md:257 | `BND-I3` | areas/boundary-and-context.md |
| genres/philosophy-and-essays.md:306 (unqualified) | `QO3` | areas/quality-and-evals.md |
| genres/philosophy-and-essays.md:345 (unqualified, in `PO-2` row) | `OD-1` | areas/boundary-and-context.md (audio.md also has an `OD-1`: ambiguous name) |
| genres/self-help.md:174 | `NOTE-I3` | areas/annotations-and-notebook.md |
| roadmap.md:104 | `SRV-D2` | areas/server-and-admin.md |
| roadmap.md:116 (qualified "audio OD-1") | `OD-1` | areas/audio.md |
| roadmap.md:149 (qualified "QA open decision QO3") | `QO3` | areas/quality-and-evals.md |

Ambiguity: `OD-1` is defined in both `areas/audio.md` (codec) and `areas/boundary-and-context.md` (reached units); `philosophy-and-essays.md:345` cites it bare. `D-ENG-n` ids are local to `reading-engine.md` and cited from `boundary-and-context.md`. Range citations such as "CONV-20 to CONV-22" were checked only at the endpoints.

## 3. Section structure

**Area specs (14 files):** all have sections 1 to 11 in the required order (Purpose and scope; Dependencies; User stories; Requirements; Invariants; Interfaces and contracts; Data model sketch; Decisions; Lessons from v1; Acceptance criteria and evals; Out of scope or later), followed by "New terms for the glossary". Missing or misordered: none. Heading wording varies slightly ("and eval expectations" in 5 files; "Out of scope, or later" in 8); not a defect.

**Genre profiles (9 files):** eight (drama, fiction, history, philosophy-and-essays, poetry, science-and-nature, self-help, true-crime) follow the 13-part outline in order, plus the glossary section. One deviates:

- `genres/biography-and-memoir.md`: 13 numbered sections, but the outline is rearranged. Section 4 is "Facets used" and section 5 is "Facet introduced: `lives`" (with sub-sections 5.1 to 5.10, including 5.9 Evals), so the outline's part 4 "Facets introduced" is split in two and there is **no standalone "Evaluation" section** (part 8). Sections 6 to 13 are therefore shifted by one (6 Interactions, 7 Requirements and invariants, 8 Contracts used, 9 Ethics and safety, 10 Decisions, 11 Lessons, 12 Acceptance criteria, 13 Out of scope).

Other genre notes: the outline asks for about 1,500 to 2,500 words; every profile is 3,455 to 4,781 words (see check 6). `self-help.md` heading 9 is "Ethics and safety: health policy (S4 in detail)"; fine.

## 4. Glossary coverage

Method: parsed the "New terms for the glossary" section of the 14 areas and 9 genre profiles (112 terms), compared case-insensitively (singular/plural, parenthetical aliases) with the term column of `foundation/glossary.md`. Usage counted as distinct non-research spec files (excluding the glossary) that contain the term, with the number of files in parentheses. Note: `glossary.md:130` says genre-specific terms (for example speech, cue, check-in, evidence label) are defined in the genre profile that introduces them, so most items below are by design; flagged here only because the task asked.

**All 14 area specs: every listed term is in the glossary** (the one parse hit, `annotations-and-notebook.md:321`, is a pointer line "(Alternate: defined by sync-and-offline)"; the glossary has "Alternates").

**(a) Cross-cutting terms used in two or more spec files, not in the glossary (18):**

| Term | Introduced in | Files using it | Where else |
|---|---|---|---|
| Speech | genres/drama.md | 15 | roadmap (2), biography-and-memoir (2), fiction (1), poetry (2), README (2), history (4), science-and-nature (3), ai-providers (3), reading-engine (1), conversation (1), ingestion (1), audio (26), architecture (1), data-model (2) |
| Speaker key | genres/drama.md | 2 | data-model (1) |
| Cue | genres/drama.md | 8 | true-crime (1), biography-and-memoir (1), fiction (1), README (1), philosophy-and-essays (1), self-help (6), reading-engine (3) |
| Presence | genres/drama.md | 3 | fiction (1), quality-and-evals (1) |
| Identity reveal | genres/fiction.md | 2 | data-model (1) |
| Reckoning | genres/history.md | 2 | data-model (1) |
| Composite witness | genres/history.md | 2 | D15-voices-as-identity-and-stance (1) |
| Argument state | genres/philosophy-and-essays.md | 7 | roadmap (1), fiction (1), README (1), boundary-and-context (1), architecture (1), D14-progressive-generation (1) |
| Holder | genres/philosophy-and-essays.md | 4 | biography-and-memoir (1), ingestion (1), data-model (1) |
| Implicit premise | genres/philosophy-and-essays.md | 2 | explorer-views (1) |
| Scansion | genres/poetry.md | 2 | ingestion (1) |
| Echo | genres/poetry.md | 2 | boundary-and-context (1) |
| Current-knowledge note | genres/science-and-nature.md | 2 | explorer-views (1) |
| Explanation level | genres/science-and-nature.md | 2 | data-model (1) |
| Check-in | genres/self-help.md | 8 | PROGRESS (1), roadmap (2), philosophy-and-essays (3), annotations-and-notebook (3), apple-apps (3), product (1), D01-first-release-nonfiction-genre (4) |
| Evidence label | genres/self-help.md | 2 | true-crime (1) |
| Case role | genres/true-crime.md | 2 | explorer-views (2) |
| Legal status | genres/true-crime.md | 6 | roadmap (1), biography-and-memoir (1), science-and-nature (1), explorer-views (5), data-model (1) |

Caveat: `Speech`, `Cue`, `Presence`, `Holder`, `Echo`, `Check-in`, `Legal status` are common words, so many of the other-file hits are ordinary use, not the genre term. Genuine cross-file use of the term itself includes: `Argument state` (architecture, roadmap, D14, boundary-and-context, fiction), `Check-in` (D01, annotations-and-notebook, apple-apps, product, roadmap), `Identity reveal`, `Reckoning`, `Explanation level`, `Speaker key`, `Holder` (data-model), `Legal status` (data-model, explorer-views), `Case role` (explorer-views), `Current-knowledge note` (explorer-views), `Implicit premise` (explorer-views), `Composite witness` (D15), `Scansion` (ingestion), `Echo` (boundary-and-context). Candidates for glossary promotion are those with a foundation or area owner.

**(b) Genre-local terms used only in their own genre file (17):**

| Term | File | Occurrences |
|---|---|---|
| Narrating self / experiencing self | genres/biography-and-memoir.md | 1 |
| Story-time-at-point | genres/biography-and-memoir.md | 5 |
| Aside horizon | genres/drama.md | 8 |
| Character state | genres/fiction.md | 7 |
| Reveal pair | genres/fiction.md | 7 |
| Story-time horizon | genres/history.md | 5 |
| Era limit | genres/history.md | 5 |
| Unit focus | genres/philosophy-and-essays.md | 3 |
| Line numbering scope | genres/poetry.md | 1 |
| Workshop | genres/poetry.md | 11 |
| Era horizon | genres/science-and-nature.md | 8 |
| Harm floor | genres/science-and-nature.md | 8 |
| Digest | genres/self-help.md | 15 |
| Health note | genres/self-help.md | 12 |
| Practice strength | genres/self-help.md | 5 |
| Investigation horizon | genres/true-crime.md | 6 |
| Theory card | genres/true-crime.md | 2 |

Note: `Line numbering scope` (poetry) occurs only in its own glossary-terms entry and is never used in the profile body; `Narrating self / experiencing self` is one combined entry for two terms.

## 5. Hygiene scan

Scope: every `.md` under `spec/` (including `research/`) and `README.md`, case-insensitive.

- Email addresses: none.
- URLs containing fly.dev, ts.net or personal-looking hosts: none. Hosts present are public sources (github.com, raw.githubusercontent.com, registry.npmjs.org, standardebooks.org, huggingface.co, gutenberg.org, arxiv.org and similar) plus the placeholder `https://<your-domain` (`areas/server-and-admin.md:63, 70`). GitHub URLs are third-party projects (research landscape files only).
- The owner's name, private network hosts and personal email domains: none.
- A list of in-copyright titles and character names (now kept only as salted hashes in `tools/checks/hygiene-policy.json`, so the list itself names nothing): none.
- Quoted sentences from 1984: none. A search for distinctive terms coined in that book found nothing. "1984" and "Orwell" appear only as a named reference (`README.md` of spec:133, `genres/fiction.md:198`, `areas/quality-and-evals.md:51, 73, 282`, research files), consistent with the stated policy.

Other findings from the scan (not in the requested list):

- Absolute local paths to the v1 repository (`/home/user/lore/...`) appear as source lists in 11 research files: audit-01 (27 lines), audit-02 (35), audit-03 (27), audit-04 (26), audit-05 (17), audit-06 (25), audit-07 (18), audit-08 (12), audit-09 (23), audit-10 (19), audit-11 (16). Example: `research/audit-02-ingestion-extraction.md:104`. These are environment-specific paths; no personal names in them.
- Research files cite v1 ADR ids (for example `ADR-043`) and work items (`WI-069`); these are v1 references, not pack ids.
- `research/audit-10-evals-testing-harness.md:16` mentions "two modern fantasy novels" without naming them.

## 6. Word counts

### Areas

| File | Words |
|---|---|
| areas/ai-providers.md | 3915 |
| areas/annotations-and-notebook.md | 4611 |
| areas/apple-apps.md | 4724 |
| areas/audio.md | 4475 |
| areas/boundary-and-context.md | 4383 |
| areas/conversation.md | 5316 |
| areas/explorer-views.md | 4034 |
| areas/ingestion.md | 4816 |
| areas/library-and-import.md | 5347 |
| areas/quality-and-evals.md | 4726 |
| areas/reading-engine.md | 4894 |
| areas/server-and-admin.md | 6203 |
| areas/sync-and-offline.md | 4116 |
| areas/web-app.md | 4490 |
| **Total** | **66050** |

### Genres

| File | Words |
|---|---|
| genres/README.md | 1551 |
| genres/biography-and-memoir.md | 4269 |
| genres/drama.md | 4343 |
| genres/fiction.md | 3822 |
| genres/history.md | 4065 |
| genres/philosophy-and-essays.md | 4797 |
| genres/poetry.md | 4047 |
| genres/science-and-nature.md | 4466 |
| genres/self-help.md | 4653 |
| genres/true-crime.md | 3455 |
| **Total** | **39468** |

### Foundation

| File | Words |
|---|---|
| foundation/architecture.md | 1732 |
| foundation/data-model.md | 2515 |
| foundation/glossary.md | 2562 |
| foundation/invariants.md | 1991 |
| foundation/product.md | 1047 |
| **Total** | **9847** |

### Decisions

| File | Words |
|---|---|
| decisions/D01-first-release-nonfiction-genre.md | 160 |
| decisions/D02-open-boundary-for-nonfiction.md | 141 |
| decisions/D03-going-back.md | 176 |
| decisions/D04-real-person-voices.md | 131 |
| decisions/D05-licence.md | 130 |
| decisions/D06-canonical-format-and-disclosure.md | 129 |
| decisions/D07-language-scope.md | 58 |
| decisions/D08-sign-in.md | 66 |
| decisions/D09-architecture-and-kept-decisions.md | 274 |
| decisions/D10-public-domain-importers.md | 81 |
| decisions/D11-pack-layout.md | 48 |
| decisions/D12-facets-and-profiles.md | 150 |
| decisions/D13-reading-engine-base.md | 162 |
| decisions/D14-progressive-generation.md | 164 |
| decisions/D15-voices-as-identity-and-stance.md | 125 |
| decisions/D16-web-online-only.md | 73 |
| decisions/README.md | 247 |
| **Total** | **2315** |

### Other

| File | Words |
|---|---|
| README.md | 1235 |
| roadmap.md | 2805 |
| PROGRESS.md | 810 |
| README.md | 70 |

Research folder (22 files): 42990 words in total, not itemised.

Notes: area specs run 3,915 to 6,203 words (largest `server-and-admin.md`); genre profiles run 3,455 to 4,781 words against the outline's guide of 1,500 to 2,500. Counts are whitespace-separated tokens (`wc -w` gives slightly different numbers for some files).

# Explorer views

Area spec. It defines how the book as structured data becomes visible: a framework in which facets declare view types over bounded queries, the server answers them through the bounded data layer, and clients render them with every element linked back to the text.

## 1. Purpose and scope

Ingestion turns a book into cited, position-stamped entities, facts and snapshots. This area makes that data something a reader can look at: a "who is this?" card, a recap, a people index, and later timelines, maps, relationship graphs, argument maps and case boards. It also makes the same data available to people who want to build their own views (the "platform" goal in [product.md](../foundation/product.md)).

In scope:

- The **view framework**: view types declared by facets (facet contract part 6), view requests, the view data envelope, boundary marking, empty and partial states, and export.
- The **Explorer views API** (architecture section 4), including discovery and documented bounded reads for third-party tools.
- The **catalogue** of view types, which facet introduces each, and when.
- **Shared renderers** for web and Apple clients, with performance and accessibility rules.

Not in scope: extracting the data (ingestion and the facets), computing the boundary (boundary-and-context), page layout of the reader (reading-engine), and the notebook (annotations-and-notebook).

## 2. Dependencies

**Foundation.** [data-model.md](../foundation/data-model.md) sections 2 (locators, ranges, points), 4 (facets, profiles), 5 (entities, aliases, facts, snapshots, passages) and 7 (collections). [invariants.md](../foundation/invariants.md): B1 to B4, B7, B8, B11, B12, G1, G3, G4, G6, P2, P6, RL1, S6, C5. Decisions D02, D05, D12, D14, D16.

**Contracts this area provides**

| Contract | Consumers |
|---|---|
| Explorer views API: view type discovery, bounded view data, element detail, name resolution, export | web app, Apple apps, external tools |
| Book data reads over HTTP: documented, bounded, read-only queries of entities, facts and snapshots by facet and type | external tools, community views |
| View renderer package: web components that render view data and emit events | web app, Apple apps (WKWebView) |
| View type declaration schema (the shape of facet contract part 6) | facets, genre profiles |

**Contracts this area uses**

| Contract | Owner | Used for |
|---|---|---|
| Boundary service and bounded data layer | [boundary-and-context](boundary-and-context.md) | every view read (B3); boundary descriptor; future-terms set |
| Facet contract, parts 6 and 10 | [genres/README](../genres/README.md) | view type declarations; export formats |
| Canonical text API | [library-and-import](library-and-import.md) | display locations for citations; content version checks |
| Engine API | [reading-engine](reading-engine.md) | open the reader at a cited range and decorate it |
| Conversation API (voice listing, create conversation) | [conversation](conversation.md) | "ask about this" from an element |
| Notebook and annotation API | [annotations-and-notebook](annotations-and-notebook.md) | "save to notebook" from an element |
| Auth, users and admin API | [server-and-admin](server-and-admin.md) | sessions, book visibility (P2), admin switches (S6), tile source config |
| Eval harness | [quality-and-evals](quality-and-evals.md) | deterministic view leak suites |

## 3. User stories

1. As a fiction reader, I tap a name and see who this person is as of where I am, with links to the passages that told me.
2. As a reader returning after a week, I open "previously in this book" and get a recap that stops at my position.
3. As a reader of a long novel, I open a list of the characters I have met so far.
4. As a history reader, I see a timeline of events the book has told me about, with fuzzy dates shown honestly, and I can switch between story order and telling order.
5. As a philosophy reader, I see one essay's argument as a small tree, expand an objection, and jump to the sentence it comes from.
6. As any reader, I always know what a view is showing: "Showing what you know up to Chapter 7".
7. As a screen-reader user, every graph or map has a list or table that gives me the same content and links.
8. As a hobbyist developer, I read the API documentation and build my own visualisation of a book in my library, bounded the same way Lore's own views are.
9. As an admin, I configure a self-hosted map tile file so maps work without sending readers' map requests to a third party.

## 4. Requirements

### Framework

- **EXP-1** MUST: Every view type is declared by a facet through facet contract part 6. The core renders by presentation kind (card, list, table, graph, timeline, map, tree, board, stage) and never branches on genre or profile names (D12).
- **EXP-2** MUST: Every view read goes through the bounded data layer (B3), with a boundary resolved by the boundary service from server-held reading state (B1). A view request carries a boundary mode, never a boundary point.
- **EXP-3** MUST: View data is built only from stored book knowledge. Serving a view makes no model call, so views work without any AI provider once data exists, and cost nothing to open.
- **EXP-4** MUST: Every element that states something about the book carries at least one citation, and every served citation is inside the boundary. Citations past the boundary are dropped from the element; an element with none left is omitted.
- **EXP-5** MUST: Labels, states and summaries in view data (a relationship's current state, an entity's name and aliases, a legal status, a node's size or rank) are computed from in-bounds data only.
- **EXP-6** MUST: Each view shows a **boundary marker** naming what it covers, derived from the boundary descriptor ("Showing what you know up to Chapter 7", "Whole book (open)", "Units you have reached"), plus any override in force.
- **EXP-7** MUST: View requests default to the `follow` boundary mode. The reader can choose `furthest`, `whole` or `up-to-here` for an open view; the choice is explicit, shown in the marker, and not remembered after the view closes unless the reader pins it.
- **EXP-8** MUST: Under the `open` policy, elements whose `learnedAt` is past the reader's position are marked "later in the book" (D02), and the reader can switch to `up-to-here`.
- **EXP-9** MUST: Hindsight data appears only when the boundary is the whole book (B4), labelled "with hindsight".
- **EXP-10** MUST: Outside-knowledge elements (enrichment coordinates, gazetteer links, current-knowledge notes) are opt-in per the facet, visibly labelled and dated, and kept apart from book elements (G3). Generated items are never shown as book data (G4).
- **EXP-11** MUST: Collection-scoped views follow B7. Each element names its book; a series member later than the furthest book started contributes nothing; content from an unstarted open-policy member is signposted.
- **EXP-12** MUST: Empty, partial and unavailable states are explicit (section 6, `completeness`). The message for "nothing yet" is the same whether or not data exists past the boundary.
- **EXP-13** MUST: If the boundary cannot be computed, the request fails closed with a clear message (B12).
- **EXP-14** MUST: Every model-written string in a view (cards, recaps, any view data) is screened against the book's future-terms set at serve time under progressive and per-unit boundaries; a hit withholds the element and is logged (defence in depth beside B11).
- **EXP-15** SHOULD: Admins can disable view types per book or library-wide (an extension of S6).

### Linking back to the text

- **EXP-16** MUST: Activating a citation opens the reader at that range and decorates it through the Engine API. In a collection view it opens the cited book.
- **EXP-17** SHOULD: Each element offers "ask about this" (opening a conversation with the element's citation as the selected range and, where the boundary layer lists one, the relevant voice, B9) and "save to notebook" (a passage card anchored to the citation).
- **EXP-18** MUST: "Who is this?" from a selection resolves the selected text against in-bounds names and aliases only. An unknown name and a name not yet learned return the same empty result.

### Export

- **EXP-19** MUST: Any view can be exported as JSON that is exactly the view data shown, including the boundary descriptor, provenance labels and citations (locators with text-quote selectors).
- **EXP-20** MUST: Each view type lists at least one further open format from facet contract part 10 (section 6 catalogue), for example Argdown for arguments, EDTF dates in CSV and JSON for timelines, GeoJSON for maps, Markdown for cards and recaps.
- **EXP-21** MUST: A whole-book export (all data a facet holds for a book) is a request with the `whole` mode and is labelled as such; it includes hindsight data only under that label.

### Rendering, performance and accessibility

- **EXP-22** MUST: Renderers are network-free: they receive view data and emit events (open citation, select, ask, save, request more). The client fetches.
- **EXP-23** MUST: Every graph, timeline, map, tree and board has a list or table alternative with the same elements, labels and links, reachable in one step.
- **EXP-24** MUST: Views are keyboard operable, expose names and roles to assistive technology, never encode meaning by colour alone (support and objection, legal status and provenance have text labels), follow the reader's theme and fonts, scale text to 200 percent and honour reduced motion.
- **EXP-25** MUST: Layout, extents and counts are computed from in-bounds data only: no timeline axis reaching future dates, no map fitted to future pins, no "12 more" counts or reserved gaps for hidden elements.
- **EXP-26** SHOULD: Dense views cap what they show by default (focus on one entity, one thesis, one window of time), page or expand on request, and load each renderer only when opened.
- **EXP-27** SHOULD: On a modest home server, a card or list returns in under 300 ms and a graph or timeline in under 1 s at p95 for a 200,000-word book, measured by the eval harness.
- **EXP-28** MUST: The client makes no automatic requests to third parties (P6). Map tiles come only from a source the admin configured; no public tile host is a default.

### Platform

- **EXP-29** MUST: The Explorer views API and every view type's element schema are described in the OpenAPI description in `api/`, with JSON Schemas generated from the facet registry.
- **EXP-30** SHOULD: Bounded book data reads (entities, aliases, facts, snapshots by facet and type) are exposed read-only over HTTP with the same boundary semantics, so others can build views without server changes.
- **EXP-31** SHOULD: The API documentation includes worked examples on public-domain fixtures and a guide to building a view, and states the boundary rules a third-party view inherits.
- **EXP-32** MUST: View type ids are versioned with their facet's semver; breaking changes to an element schema need a new major version, and the previous one is served for at least one release.

## 5. Invariants

This area enforces B1, B2, B3, B4, B7, B12, G1 (for view citations), G3, G4, P2 (a private book's views return not found to others) and P6, and relies on G6 and D14.

| Id | Invariant |
|---|---|
| EXP-I1 | **No leak through metadata.** Nothing in a response (element ids, counts, page totals, extents, layout coordinates, ranks, empty-state wording, error codes) varies with data past the boundary. Tested by comparing responses for a book truncated at the boundary with the same book in full. |
| EXP-I2 | **No unbounded view route.** Every view and data route takes a resolved boundary; a static check fails any explorer query that does not call the bounded data layer. |
| EXP-I3 | **Export equals display.** An export contains exactly the elements, labels and citations of the view data at the same boundary and parameters. |
| EXP-I4 | **No generation at view time.** Explorer routes never call the provider layer. |
| EXP-I5 | **Overrides are explicit.** A view never shows data under a boundary wider than `follow` unless the reader chose it, and the marker says so. |

## 6. Interfaces and contracts

### Operations

| Operation | Input | Output | Errors |
|---|---|---|---|
| `listViewTypes` | scope (book or collection) | view types available, each with status: `ready`, `partial`, `needs-facet`, `needs-extraction`, `disabled` | `not-found` |
| `getView` | scope, view type id and version, parameters, boundary mode | ViewData | `boundary-unavailable`, `unknown-view-type`, `invalid-parameters`, `disabled`, `not-found` |
| `getElement` | scope, view type, element id, boundary mode | one element with full detail and citations | as `getView`; an out-of-bounds id returns `not-found`, identical to an unknown id |
| `resolveName` | scope, selected text or range, boundary mode | zero or more entity refs with card view links | as `getView` |
| `exportView` | as `getView`, plus format | file in the format, with the boundary statement | as `getView`, plus `unsupported-format` |
| `queryKnowledge` | scope, facet, entity kind or fact type, filters, page cursor, boundary mode | bounded entities, facts or snapshots | as `getView` |

All operations require a session, read the user from it (P1) and resolve the boundary on the server. A client may send its current position, as for conversations; the boundary service decides what it means.

### View type declaration (part of the facet contract)

```
ViewTypeDeclaration {
  id                "chronology.timeline"   // facet-namespaced
  version           semver (follows the facet)
  presentation      card | list | table | graph | timeline | map | tree | board | stage
  scopes            [book, collection]
  query             named bounded query + parameter schema
  elementSchema     JSON Schema
  requires          facets and capability status needed; optional layers (enrichment)
  alternative       list | table             // required unless presentation is card, list or table
  exports           [json, ...formats]
  surfaces          [selection, margin, panel, explorer]
  policyFlags       e.g. legal-status labels required, outside layer present
}
```

### ViewData envelope

```
ViewData {
  viewType, version, scope
  boundary     { mode, override: bool, perBook: [{ bookId, policy, point?, reachedUnits?, whole: bool }], label }   // full description (review 3.3)
  completeness { state: complete | partial | empty | unavailable,
                 coveredTo: [{ bookId, point }], reason }
  elements     [ViewElement]
  relations    [{ from, to, kind, label, citations }]
  sources      { contentVersion per book, facet versions }
  page         { cursor }            // no total
}

ViewElement {
  id, kind, label, fields           // per elementSchema
  entities     [{ entityId, role }]
  citations    [{ bookId, range, quote, displayLocation }]
  provenance   text | outside
  scope        bounded | hindsight
  relative     behind | ahead        // ahead only under open policy
  storyTime    EDTF string, optional
}
```

`partial` means extraction for the facet has run up to `coveredTo`, which is before the boundary; the view shows what exists and says "Lore has processed this book up to Chapter 5". `unavailable` means the facet is not enabled or extraction has not run; the view says what is needed and who can start it. Neither state reveals anything past the boundary.

### Renderer contract

`render(container, viewData, options)` where options carry theme tokens, reading preferences and reduced-motion. Events: `open-citation(bookId, range)`, `select(elementId)`, `ask(elementId)`, `save(elementId)`, `request(parameters)` for focus, expand and paging.

### Catalogue of view types

| View type | Presentation | Introduced by | Reads | Further export | When |
|---|---|---|---|---|---|
| Entity card ("who is this?") | card | `narrative` (fiction); reused by `lives`, `case`; concept card by `ideas` | latest dossier snapshot at or before the boundary, in-bounds aliases, first-seen link, key facts | Markdown | R1 (narrative); concept card R1 MAY |
| Recap ("previously in this book") | card | `narrative`; `ideas` adds "where the argument stands" | recap snapshots since a chosen point, at or before the boundary; previous series member's last recap | Markdown | R1 |
| People or character index | list | `narrative`; `lives`; `case` (with case roles) | entities whose `firstSeen` is within the boundary | CSV | R1 SHOULD (narrative); after R1 for others |
| Relationship graph | graph, list alternative | `narrative`, `lives` | relationship facts, state as of the boundary; ego view of one entity by default | GraphML | after R1 (fiction, biography) |
| Timeline | timeline, table alternative | `chronology`; used by `lives`, `case`, `narrative` | dated facts with EDTF `storyTime`, precision and quote; telling order by `seq`; lanes (for example crime and investigation) | CSV and JSON with EDTF | after R1 (history, biography) |
| Map | map, list alternative | `chronology` places plus `enrichment` coordinates | places mentioned within the boundary; points only, not borders | GeoJSON | after R1 (history) |
| Argument map | tree, outline alternative | `ideas` | one thesis per unit or section; supports and objections; depth 3 shown, collapsed by default; "author asserts" versus "author reports"; implicit premises marked | Argdown | after R1 (philosophy) |
| Concept map and prerequisite ladder | graph and ordered list | `ideas`; prerequisites added by the science-and-nature profile | concepts, definitions, uses across the book or an author collection | CSV | after R1 (philosophy, science) |
| Case board | board, table alternative | `case` | people with case roles, evidence, two timelines, legal status of every claim as of the boundary | JSON | after R1 (true crime) |
| Who's on stage | stage | `performance` | on stage at the position, entrances and exits, asides and who heard them | JSON | after R1 (drama) |
| Poem echoes | list, graph optional | `poetics` | recurring images and words among poems the reader has reached | CSV | after R1 (poetry) |

Genre-specific rules live in the genre profiles; the framework enforces the ones that are general. Two worth stating here: timelines render EDTF uncertainty as written ("c. 1450", "spring 1812") and never invent precision, with relative dates ("three years later") shown as relative; case boards always show a text legal-status label and never call a person guilty before the text establishes a conviction (S2).

### Rendering libraries (candidates)

| Need | Candidates | Licence |
|---|---|---|
| Timeline | vis-timeline | Apache-2.0 or MIT (verify) |
| Map | MapLibre GL JS with PMTiles, or Leaflet for raster tiles | BSD-3-Clause, BSD-3-Clause, BSD-2-Clause (verify) |
| Graph layout | Cytoscape.js, or d3-force | MIT, ISC (verify) |
| Tree layout | dagre, or a hand-written tidy tree | MIT (verify) |

Each is lazy-loaded with its renderer. Libraries outside the D05 permissive list are not used.

## 7. Data model sketch

This area adds no book knowledge. It owns:

| Record | Fields | Notes |
|---|---|---|
| ViewTypeDeclaration | as section 6 | in code, in the facet registry |
| ViewPin (after R1) | user, scope, view type, parameters, boundary mode | a saved view setup; syncs with the standard envelope (data-model section 11) |
| MapSource (instance config) | kind (`pmtiles-file`, `tile-url`), location, attribution, disclosed host | admin-set; none by default |
| ViewDisable (admin) | scope (book or library), view type id | extends S6 controls |

A cache of ViewData MAY exist; its key must include the content version, facet versions, view type version, parameters and the exact set of in-bounds inputs (for example the boundary point), and it respects book visibility (P2).

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made in this spec**

- **EXP-D1: Views read stored data only.** No model calls at view time (EXP-I4). Keeps views free, fast, deterministic, testable without a judge, and available with AI off once data exists. Anything that needs generation is a conversation.
- **EXP-D2: Cards and indexes use the view framework.** The facet contract lists "cards" under reader tools and "explorer views" separately; this spec serves both through one API and envelope, differing only by presentation and surface. One boundary path, one test suite.
- **EXP-D3: Overrides for views mirror conversations.** B8 is written for conversations; views get the same modes, explicit and shown (EXP-7, EXP-I5).

**Open, with recommendations**

- **EXP-OD1: Where shared renderers live.** Options: (a) inside `engine/`; (b) a sibling package `views/` under MPL-2.0, network-free, sharing the engine's theme tokens and toolchain; (c) web-only in `web/` (AGPL), with Apple apps fully native; (d) native everywhere. Trade-offs: (a) bloats the reading bundle with map and graph libraries and couples releases; (c) and (d) duplicate work and drift. **Recommend (b)**, hosted in WKWebView by the Apple apps, with SwiftUI used for simple cards and lists where native feel matters. This adds a row to the architecture's repository table.
- **EXP-OD2: Views offline in the Apple apps.** Views need server-computed boundaries. **Recommend online-only in R1** ("needs a connection", as for conversations). After R1, consider caching the last ViewData per view and showing it offline only if its boundary point is at or before the device's current position.
- **EXP-OD3: Map tiles.** **Recommend no default tile source**; document self-hosting a PMTiles file under `/data`, and allow a remote tile URL only with the host shown to the admin. Without a source, the map view shows its list alternative.
- **EXP-OD4: Third-party renderers inside the app.** **Recommend not in R1** (script injection risk); external tools use the API. Revisit with sandboxed frames later.
- **EXP-OD5: Tokens for external tools.** Personal read-only API tokens belong to server-and-admin. **Recommend** after R1, scoped to read operations.
- **EXP-OD6: Library choices.** Settle by a short spike per view type against size, accessibility and licence (section 6).

## 9. Lessons from v1

1. Explorer endpoints were unbounded unless the client passed a chapter parameter, and some returned whole-book descriptions. Views must take a server-resolved boundary with no default (EXP-2, EXP-I2).
2. The client's claimed position was trusted. The boundary comes from stored reading state (B1).
3. Labels computed over the whole book (arcs, beliefs, states) leaked and had to be recomputed at serving time. Compute every label from in-bounds data (EXP-5); prefer progressive snapshots (D14).
4. Mismatched chapter indexes made boundaries wrong. Use points only.
5. The explorer was a set of lenses nobody prioritised, with emoji icons and an internal diagnostics lens shown to readers. Ship few views, each answering one reader question, tied to a genre milestone; keep diagnostics in admin tools.

## 10. Acceptance criteria and evals

1. A deterministic leak suite runs for every view type on fixtures at several boundary points. It asserts that no element, alias, citation, label, count, extent or error differs from the same view over the book truncated at the boundary (EXP-I1), and that no string in the response is in the future-terms set.
2. The entity card and character index on the Stevenson fixture show nothing of its late reveal before the reveal point, including through aliases and "who is this?" lookups.
3. A static check fails any explorer route or query that bypasses the bounded data layer, and any explorer route that calls the provider layer.
4. With the boundary unresolvable, every operation fails closed.
5. Every element in a test corpus has at least one in-bounds citation, and activating it opens the reader at that range.
6. JSON exports equal the displayed view data; each format export validates (Argdown parses, GeoJSON validates, EDTF strings parse).
7. Every renderer passes an automated accessibility audit with no serious violations, and its list or table alternative contains the same element set.
8. Recap and entity card meet EXP-27 on the reference hardware named by the quality-and-evals area.
9. With AI switched off and data present, cards, recaps and indexes still work; with no extraction, they show the `unavailable` state.
10. Open-policy views on the *Meditations* fixture mark elements past the position "later in the book"; per-unit views show only reached units.

## 11. Out of scope or later

| Item | When |
|---|---|
| Relationship graph, timeline | the fiction and biography milestones after R1 |
| Map, argument map, concept map and ladder, case board, who's on stage, poem echoes | each with its genre milestone after R1 |
| Offline view cache in the Apple apps | after R1 (EXP-OD2) |
| Saved and pinned views | after R1 |
| Personal API tokens, third-party renderers | after R1 (EXP-OD4, EXP-OD5) |
| Second-reading views (foreshadowing, arcs) | with the second-reading mode after R1 |
| Reading-group shared views | later |

## New terms for the glossary

- **View type**: a facet-declared kind of explorer view (or card), with a presentation, a bounded query, an element schema and export formats.
- **Boundary marker** (in a view): the visible statement of what a view covers, derived from the boundary descriptor. (The engine's in-text boundary marker is the same idea in the reader.)

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M18 Character voices, "who is this?" and "Where was I?" | EXP-16 to EXP-18 |
| After Release 1 | EXP-1 to EXP-15, EXP-19 to EXP-32 |

### Built at M18 (2026-12-24)

Built directly, without the view framework, in `server/src/explorer/` over the bounded layer; element text passes the same screen as answers.

- **EXP-18**: `POST /api/v1/books/{bookId}/who-is` with the selected text (up to 80 characters). It matches a whole name or alias first, then a part of one, then a name inside the selection, and returns at most five cards. An unknown name and one not yet learned give the same empty answer.
- **The card** has the name and aliases as known here, the latest dossier when there is one, up to three recent facts, and a button to talk with the person when their voice may speak. It calls no model.
- **EXP-16**: every element's citations open the reader at the passage.
- A card holds for one place in the book. When the reader turns back it goes at once and is asked for again there; reading on refreshes it. A page on screen that is not in the book's text is refused (`boundary.unavailable`).
- **EXP-17 (part)**: the card offers "Ask the book more" and "Talk with". Asking about one element with its citation selected, and saving it to the notebook, wait for M24 ([acceptance ledger](../acceptance-ledger.md)).

# Reading engine

Area spec. The shared web component that renders canonical text for reading, in the web app and inside WKWebView in the Apple apps. Licence: MPL-2.0 (`engine/`, D05).

## 1. Purpose and scope

Reading comes first. The engine is what makes Lore a next-generation Kindle before it is anything else: fast, calm, beautiful text that works with AI switched off (RL1) and for readers who use screen readers, large text or accessibility fonts. Everything Lore adds (voices, notebook, read-along) reaches the reader through the engine's decorations and events, never by changing the text.

In scope:
- The **Engine API**: open, navigate, report position, locate, decorate, read-along, search, preferences, events, and a message bridge for native hosts.
- Rendering every canonical block type, guided by facet rendering hints.
- Paged and scroll modes, two-page spreads, location numbers, progress, time-left estimates.
- Typography, themes, fonts and per-book overrides.
- Accessibility as a release gate.
- Position reporting precise enough for the server to compute the frontier (B6).
- Performance budgets and testing.
- The engine base (D13: Lore's own engine, decided by the M06 spike).

Not in scope: chrome around the text (toolbars, scrubber widget, panels, action menus) belongs to the hosts ([web-app](web-app.md), [apple-apps](apple-apps.md)); fetching and storing text ([library-and-import](library-and-import.md), [sync-and-offline](sync-and-offline.md)); the frontier and boundary computation (server, B1, B6); audio playback and timing generation ([audio](audio.md)); annotation storage and re-anchoring ([annotations-and-notebook](annotations-and-notebook.md)).

## 2. Dependencies

Foundation: [product](../foundation/product.md), [architecture](../foundation/architecture.md) §6, [data model](../foundation/data-model.md) §2 (canonical text, locator, point), §6 (Preferences), §9 (TimingTrack), [invariants](../foundation/invariants.md).

**Provides**

| Contract | Consumers |
|---|---|
| Engine API (in-process calls and events) | web app, Apple apps |
| Engine message bridge (JSON envelope over a host channel) | Apple apps, later Android |
| Rendering-hint vocabulary that facets may set | genre profiles via the facet contract ([genres/README](../genres/README.md) §1) |
| Movement signal in position reports | [sync-and-offline](sync-and-offline.md) (frontier), [audio](audio.md) |

**Uses**

| Contract | Owner | Use |
|---|---|---|
| Canonical text API: `getManifest`, sections, assets, `display` | [library-and-import](library-and-import.md) | the host supplies them; the engine never calls the server |
| TimingTrack format | [audio](audio.md) | read-along |
| Annotation anchors (range plus text-quote selector) | [annotations-and-notebook](annotations-and-notebook.md) | the host resolves anchors to ranges and passes decorations |
| Preferences record and sync | [sync-and-offline](sync-and-offline.md) | the host persists; the engine applies |

## 3. User stories

1. As a reader, I turn pages instantly in paged or scroll mode, across chapters, and see location, time left and a scrubber showing how far I have read.
2. As a reader with dyslexia or low vision, I pick an accessibility font, spacing, a theme or 200 percent text, and the page reflows without losing my place.
3. As a blind reader, I read the whole book with a screen reader; page turns follow my reading and notes and figures are announced.
4. As a reader, I tap a footnote marker, read the note in a popover and carry on.
5. As a reader, I select text to highlight, note, ask about or save as an idea.
6. As a listener, I watch each word light up with the narration while the page turns with the audio.
7. As a reader of verse or a play, I see lines, indentation, line numbers, speakers and stage directions laid out properly.
8. As a reader, I search the book or peek ahead through the contents, and neither spoils the story nor moves my progress.

## 4. Requirements

### API and isolation
- **ENG-1** The engine MUST expose the operations and events in §6 and nothing that depends on a specific host. Hosts use only this API.
- **ENG-2** The engine MUST have no network access of its own. Text and assets arrive only through host loaders, which return data or a URL on a host-controlled, non-network scheme (blob URLs on the web; the custom schemes of [apple-apps](apple-apps.md)). It MUST run under a content security policy that allows only those schemes, and ship with a test that a full fixture session makes zero network requests.
- **ENG-3** The engine MUST build its DOM from canonical blocks and marks as text nodes and elements it creates. It MUST NOT interpret any book string as markup (architecture §8).
- **ENG-4** The same API MUST be available in-process (web) and over the message bridge (native). One contract test suite MUST run against both.
- **ENG-5** The engine MUST verify that every loaded section belongs to the opened content version and fail with `content-version-mismatch` otherwise.

### Rendering
- **ENG-6** MUST render every block type in the data model: `heading`, `paragraph`, `line`, `speaker`, `stage`, `figure`, `table`, `quote`, `note`, `separator`; and every mark: emphasis, strong, small caps, link, `noteref`, language, `linebreak`, `pagebreak`.
- **ENG-7** The text content the engine renders for a block MUST equal the block's `text` exactly. Anything added for display (line numbers, page labels, note markers, ornaments) MUST sit outside the offset mapping and be hidden from assistive technology unless it is meaningful.
- **ENG-8** Verse: each `line` block is one line; `indent` sets indent level; a line too long for the measure wraps with a hanging indent so it never looks like a new line; stanza changes add space; `splitPart` continuations are stepped to start where the previous part ended; line numbers come from `lineNumber` (never computed), shown at the interval the hint sets.
- **ENG-9** Scripts: speaker labels set apart (small caps by default), speeches grouped by `speechId`, stage directions styled distinctly; two layouts, speaker above the speech (narrow) and speaker in a hanging column (wide).
- **ENG-10** Figures render inline at their block position, scaled to fit the page, never cut across pages, with caption and alt text; a tap or Enter opens a zoom view. A figure whose asset fails to load shows its alt text.
- **ENG-11** Footnotes: activating a `noteref` MUST open an accessible popover with the note's rendered text, with "go to note" and dismissal that returns focus. Opening a popover is not movement.
- **ENG-12** Separators MUST render as a visible mark, so a scene break at a page edge is never lost as whitespace.
- **ENG-13** Internal links navigate as a jump; external links emit `linkActivated` and are never opened by the engine.
- **ENG-14** Rendering MUST branch only on block types, attributes, marks and rendering hints (§6.6), never on profile or genre names (ENG-I7). Unknown hints are ignored with a warning.

### Layout and navigation
- **ENG-15** MUST offer paged and scroll modes. Paged mode MUST cross section boundaries seamlessly in both directions (the last page of a section is followed by the first page of the next, and back).
- **ENG-16** Scroll mode MUST scroll continuously across sections, loading neighbours lazily.
- **ENG-17** SHOULD show two-page spreads when the content area is wide enough for two comfortable measures; preference `auto`, `never`, `always`.
- **ENG-18** MUST compute **location numbers** from the content version alone (§6.4), identical on every device and setting.
- **ENG-19** MUST report progress through counting sections only, so apparatus never moves progress (B6), and MUST report the source page label when `pagebreak` marks exist.
- **ENG-20** MUST supply a progress model for a host scrubber: sections with location spans and roles, the frontier point, and a preview for any location (section title and location).
- **ENG-21** SHOULD estimate time left in section and book from the reader's own pace (§6.4), and say so while it is still learning.
- **ENG-22** MUST keep a back stack of jumps so the host can offer "back to where I was".
- **ENG-23** Every change that affects layout (preferences, viewport, font load, hints) MUST re-paginate and restore the reading anchor, so the position locator stays on the visible page.
- **ENG-24** Pagination MUST be deterministic for the same text, preferences, viewport and fonts. It MUST NOT split a verse line, leave a speaker label or heading alone at the foot of a page, or cut a figure; it SHOULD avoid splitting short stanzas.

### Typography and preferences
- **ENG-25** MUST support: font family, size (named steps), bolder text, line spacing, paragraph spacing and indent style, letter and word spacing, margins, maximum line length, alignment (start or justified), hyphenation (on by default with justification, language-aware through `lang`), theme, mode, spread, images shown or hidden, footnote style (popover or jump). Values are named steps, not free sliders.
- **ENG-26** MUST ship themes: light (paper), sepia, dark, true black, high contrast light, high contrast dark, and "follow system". SHOULD offer a warmth tint.
- **ENG-27** MUST accept resolved preferences from the host (user-level merged with per-book overrides; data model §6). The engine does not merge or store them.
- **ENG-28** Fonts: MUST bundle Literata, Source Serif 4, Atkinson Hyperlegible Next, Lexend and OpenDyslexic, plus system serif and sans stacks (on Apple platforms, the system's own reading fonts). Each font name renders in its own face. Bundling rules in §8 (D-ENG-4).

### Decorations and selection
- **ENG-29** MUST paint decorations without mutating content DOM: the CSS Custom Highlight API where it is reliable, and an overlay layer otherwise (D-ENG-2). Margin items (note icons, boundary marker, facet cues) use the overlay.
- **ENG-30** Decoration styles MUST be named tokens resolved per theme, never raw colours. Highlight colours MUST include at least five colours and an underline style.
- **ENG-31** MUST emit selection events with the range, text, a text-quote selector and screen rects, and MUST let the host clear or set a selection. The host owns the action menu; on Apple platforms the host may use the native edit menu.
- **ENG-32** Selections and decorations MUST support ranges across blocks and sections.

### Read-along
- **ENG-33** MUST highlight the current word and sentence from a TimingTrack and an audio clock supplied by the host, interpolating locally between clock updates so the bridge carries a few messages per second, not one per word.
- **ENG-34** MUST degrade by the timing's quality: words with status `estimated` still highlight; when the host sets granularity to sentence (audio decides the threshold) only sentences highlight; with no timings, nothing highlights and nothing breaks.
- **ENG-35** With "follow" on, MUST turn pages or scroll to keep the current word visible, reporting movement `follow-audio`; a manual page turn pauses following until the host resumes it.
- **ENG-36** Tapping a word during read-along MUST emit its locator so the host can seek.

### Search
- **ENG-37** MUST search the whole book's text, streaming hits as ranges with a snippet, section and location, cancellable, with case- and diacritic-insensitive matching by default and a whole-word option.
- **ENG-38** For books whose policy is progressive or per-unit, hits beyond the boundary point supplied by the host MUST be hidden by default behind one line, "Matches later in the book are hidden", with no count and no snippet; the line is shown on every bounded search, whether or not later matches exist. The reader MAY reveal them by an explicit choice ("Show matches later in the book"); revealing is a reading action and changes no reading state. With no boundary point supplied, every hit is treated as beyond (fail closed, B12). This is the same rule as BND-17 and WEB-22 (D-ENG-5).

### Accessibility (a release gate)
- **ENG-39** Content MUST stay in reading order in the DOM with semantic elements (headings, block quotes, figures with captions, tables), `lang` from language marks and block attrs, and landmarks the host can label.
- **ENG-40** When assistive technology moves into text on another page, the engine MUST turn to it (movement `assistive`). In paged mode this covers the section on screen; reaching another section takes a page turn (see Built at M25). Section changes MUST be announced through a live region.
- **ENG-41** Everything MUST be keyboard operable: page turns (arrows, Page Up and Down, Space), start and end of section, footnote popovers, figures, links, decorations. Key handling MUST never fire while focus is in an editable field, and MUST NOT hijack browser zoom.
- **ENG-42** MUST honour reduced motion (no slide or curl; instant or fade turns; no animated follow-scroll), `prefers-contrast` and `prefers-color-scheme`, and on iOS the host's Dynamic Type mapping.
- **ENG-43** Text MUST scale to 200 percent with no clipping, overlap or lost function, in both modes.
- **ENG-44** Every theme MUST give body text a contrast of at least 7:1; text over every highlight colour at least 4.5:1; and read-along MUST stay distinguishable without colour in high-contrast themes (underline or outline). A CI check computes these for every theme and token.
- **ENG-45** Verse line numbers and page labels are hidden from screen readers by default; speaker labels are announced; annotations are reachable non-visually through a keyboard command to move to the next decoration, with its label.

### Position reporting
- **ENG-46** MUST report position as defined in §6.3, with a movement kind on every report. The engine reports facts; it never decides the frontier.
- **ENG-47** `open`, `restore`, `reflow` and jump reports MUST NOT carry a `readingSpan`. Opening a book is not reading (B6). Hosts forward only reading spans and jumps to the sync protocol (SYNC-21, SYNC-22); the other movements update the host's UI only.
- **ENG-48** Position reports MUST be emitted once per settled movement (after a page turn, or when scrolling stops), not per frame.

## 5. Invariants

Enforced here: **B6** (the engine labels movement so apparatus, opening and jumps never advance the frontier; progress counts only counting sections), **RL1** (the engine needs no AI and no network), **C1** and **C5** (fixtures and screenshots use only worldwide public-domain text, C2), **P7** (the engine keeps no user data; hosts own storage).

Area invariants:

| Id | Invariant |
|---|---|
| ENG-I1 | **One coordinate system.** Every locator the engine emits or accepts is `{ blockId, offset }` in UTF-16 code units of normalised block text. DOM offsets never leave the engine. |
| ENG-I2 | **Rendered text equals canonical text.** For every block, the text in the offset mapping equals `block.text`. |
| ENG-I3 | **Content is never mutated to decorate.** Highlights, read-along, search hits and markers never insert or split content nodes. |
| ENG-I4 | **No network.** The engine makes no network requests; all bytes come through host loaders on host-controlled schemes. |
| ENG-I5 | **Movement is honest.** Only reading movements (§6.3) carry a `readingSpan`. |
| ENG-I6 | **Anchor is preserved.** After any reflow, the previous position locator is on the visible page. |
| ENG-I7 | **No genre branches.** Rendering depends only on block types, attributes, marks and hints. A static check fails engine code that reads a profile or genre name. |

## 6. Interfaces and contracts

### 6.1 Operations

| Operation | Input | Output and semantics | Errors |
|---|---|---|---|
| `open` | manifest (from `getManifest`), initial locator or none, preferences, hints, reader context (policy, frontier point), host loaders, host strings (the engine's own words in the reader's language; API 1.2) | `ready` with location count and capabilities; position report with movement `open` or `restore` | `content-version-mismatch`, `section-load-failed` |
| `close` | | releases DOM and memory | |
| `goTo` | locator, `{location}`, `{progress}`, section id, unit id; jump source | resolved locator; report with movement `jump` | `unknown-block`, `offset-out-of-range` |
| `next`, `previous` | | one page (paged) or one viewport (scroll); movement `read` | |
| `back`, `forward` | | walks the jump stack | |
| `getPosition` | | latest position report | |
| `locate` | x, y in engine coordinates | locator, block id, decoration ids under the point, or none | |
| `rangeInfo` | range | rects, text, text-quote selector (prefix and suffix of 32 code units) | `unknown-block` |
| `decorate` | group, items `{ id, range or point, style token, label, ariaLabel }` | replaces the group's items | `unknown-block` (item skipped, reported) |
| `clearDecorations` | group | | |
| `setSelection`, `clearSelection` | range | | |
| `setPreferences` | partial preferences | applied preferences; `layout` event after reflow | `invalid-preferences` |
| `setReaderContext` | policy, frontier point, boundary point (the last the server gave, or offline the host's local reader point (BND-2) for progressive books) | updates the boundary marker and search filtering | |
| `search`, `cancelSearch` | query, options | streamed `searchHit` events, then `searchDone` | |
| `readAlongLoad` | section id, TimingTrack entries | read-along starts | `unknown-section`, `unknown-block` |
| `readAlongClock` | position ms, rate, playing (the engine takes the time of receipt) | | `invalid-request` |
| `readAlongMode` | granularity (`word+sentence`, `sentence`, `word`, `off`), follow | applied mode; follow on resumes following | `invalid-request` |
| `readAlongSpeak` | word range or none, sentence range or none, from a speech engine with no clock (device read-aloud, audio AUD-42; API 1.3) | read-along starts | `unknown-block`, `offset-out-of-range` |
| `readAlongStop` | | read-along ends; taps are taps again (API 1.3) | |
| `progressModel` | | sections with location spans, roles, counting flag; frontier; total locations | |
| `nextDecoration` | direction (next or previous), groups (default: all but read-along and search) | the decoration's id, group, label, range or point, covered text (at most 200 code units) and the position report; a decoration on the page on screen does not move the page, one elsewhere is a jump with source `annotation`; none when there is no more that way (ENG-45; API 1.2) | `invalid-request` |
| `capabilities` | | API version, painter in use, spread available, fonts available | |

Host loaders (called by the engine): `loadSection(sectionId) → blocks or URL` and `loadAsset(assetId) → URL`. The web host fetches through the API and hands over data or blob URLs; the Apple host serves the local text package through its custom scheme.

Decoration groups: `highlight`, `note`, `bookmark`, `read-along-word`, `read-along-sentence`, `boundary`, `search`, `citation` (a temporary highlight for a cited range), and `facet:<id>` for facet margin cues.

### 6.2 Events

`ready`, `position` (§6.3), `layout` (page counts, spread on or off), `selection`, `selectionCleared`, `tap` (zone `left`, `center`, `right`, with locator if on text), `decorationActivated` (id, group), `noteRef` (note block id; the engine shows the popover unless the footnote preference is "jump"), `linkActivated` (external URL), `figureActivated`, `readAlongWord` (locator of the tapped word's start), `followChanged` (following true or false; API 1.3), `searchHit`, `searchDone`, `sectionAnnounced`, `error` (code, message).

### 6.3 Position report

```
{ locator,                // first character of the first line box on the visible page or viewport top
  visibleRange,           // whole spread or viewport; the server computes the reader point from it (BND-2)
  sectionId, sectionRole, counts,
  location: { current, total }, progress: { book, section },   // counting sections only
  page?: { index, count },  pageLabel?,                         // paged mode; source page if known
  movement: "open" | "restore" | "read" | "jump" | "reflow" | "follow-audio" | "assistive",
  jumpSource?: "toc" | "link" | "footnote" | "search" | "scrubber" | "goto" | "annotation" | "citation" | "back",
  readingSpan?,           // only for read, follow-audio and assistive movements forward
  dwellMs, wordsVisible,  // for the previous view
  pastFrontier?,          // a jump that lands beyond the frontier
  timeLeft?: { sectionMin, bookMin, learning } }
```

**Reading movements** are: `next` and `previous`, swipes and keys that turn one page, continuous scrolling of at most about one and a half viewports per gesture, `assistive` and `follow-audio`. Everything else is a jump, including a fast fling, a scrollbar drag and the scrubber. A forward reading movement carries a `readingSpan` (the term defined by [sync-and-offline](sync-and-offline.md)): the range the reader just moved past, on the open content version. The engine also reports `dwellMs` and `wordsVisible` so the frontier policy in [sync-and-offline](sync-and-offline.md) can discount riffling (D-ENG-3). Hosts show "Mark as read up to here?" for `pastFrontier` jumps (WEB-24). Hosts send the current `visibleRange` with every request that needs a boundary (conversation turns, selections, cards, views), so the boundary includes the page on screen when the reader is at or behind the frontier (BND-1, BND-2). The `locator` remains the start of the visible range.

### 6.4 Derived numbers

- **Location**: the concatenated text of all blocks in `seq` order is divided into spans of 150 UTF-16 code units; location n is the span containing the locator. Locations cover the whole book, apparatus included, so every block can be reached by number.
- **Progress** and **time left** use counting sections only. Words are counted with a language-aware segmenter. Time left is remaining words divided by the reader's pace. Pace is a rolling median of words per minute over reading movements, ignoring dwells under one second or over five minutes, starting at 250 and marked `learning` until about ten pages. The host persists pace (§7).

### 6.5 Message bridge

The transport is specified by [apple-apps](apple-apps.md); this area owns the operations and payloads it carries. One JSON envelope in both directions:

```
{ v: 1, id, kind: "command" | "reply" | "event", type, payload }
reply payload: { ok: true, result } | { ok: false, code, message }
```

`type` is an operation or event name from §6.1 and §6.2. The engine calls host loaders as commands in the reverse direction. On load the engine sends a handshake with its version and API version; the host replies with platform and capabilities. A major-version mismatch is refused with `unsupported` (APP-56). Payloads are plain JSON; read-along clock updates are the only frequent messages and stay at a few per second (ENG-33).

### 6.6 Rendering hints

Facets select hints from this vocabulary; the book's resolved facet set yields one hint set passed to `open`.

| Hint | Values | Typical source |
|---|---|---|
| `verse.lineNumbers` | `off`, every N | `verse` |
| `verse.preserveIndent` | boolean | `verse` |
| `verse.keepStanzas` | max lines kept together | `verse` |
| `script.layout` | `stacked`, `hanging`, `auto` | `script` |
| `script.stageStyle` | `italic`, `bracketed` | `script` |
| `units.startOnNewPage` | boolean | `units` |
| `units.titleInRunningHead` | boolean | `units` |
| `notes.style` | `popover`, `jump` (default for the preference) | `prose` |

A facet that needs a hint not in this table proposes it in its profile document; the engine adds it as a minor API version.

## 7. Data model sketch

The engine stores nothing. It refines two foundation records that hosts persist:

| Record | Added fields (refinement of data model §6) |
|---|---|
| Preferences | `fontFamily`, `fontSize`, `bolder`, `lineSpacing`, `paragraphSpacing`, `indentStyle`, `letterSpacing`, `wordSpacing`, `margins`, `maxLineLength`, `align`, `hyphenate`, `theme`, `warmth`, `mode` (`paged`, `scroll`), `spread`, `images` (`show`, `hide`), `footnotes` (`popover`, `jump`), `readAlong` (granularity, follow), `pageTurnAnimation` (`slide`, `fade`, `none`), `readingPaceWpm`. Per-book overrides hold any subset. |
| ReadingState | none; the engine's `readingSpan` and movement are inputs to the frontier rule, not stored fields. |

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**D13, engine base (decided by the M06 spike, 2026-12-13, and confirmed by the owner, 2026-12-14: Lore's own engine over its generated DOM, paginated with CSS multi-column, behind the Engine API; no engine base dependency; WKWebView gate at M31; see [D13](../decisions/D13-reading-engine-base.md)).** Superseded original plan, kept for the record: spike Readium ts-toolkit with readium-css (BSD-3-Clause) and foliate-js (MIT). Each spike renders canonical blocks as generated XHTML per section for three fixtures (prose, verse, script) and is scored on: pagination quality and memory in WKWebView on the oldest supported iPhone; word-level read-along performance; screen-reader behaviour in paged mode; decoration API; API stability and maintenance. epub.js is ruled out (unmaintained). **Original recommendation (superseded):** Readium ts-toolkit plus readium-css, wrapped entirely behind the Engine API so the base can be replaced; borrow foliate-js ideas (overlayer, paginator) only where Readium falls short. Neither base supplies word-level read-along, so the engine implements it either way.

**D-ENG-1, generated DOM from canonical blocks (decided).** The engine never renders source HTML, only blocks it builds. This makes ENG-I2 checkable and removes the sanitisation burden from the engine.

**D-ENG-2, highlight painter (decided, with a check).** One decoration layer with two painters: CSS Custom Highlight API, and an overlay of absolutely positioned rects from `Range.getClientRects`. The engine chooses per platform by a capability test plus a known-defect list; the old app found WebKit could leave a deleted custom highlight painted, so WKWebView starts on the overlay until a device test proves otherwise. Both painters pass the same tests.

**D-ENG-3, riffling and the visible page (resolved in [sync-and-offline](sync-and-offline.md) SYNC-23).** A reading span advances the frontier only if `dwellMs` reaches about 15 percent of the expected time for `wordsVisible` at the reader's pace (at least 0.5 s), so careful skimmers advance and a riffle through 50 pages does not. The page the reader is looking at is inside the boundary through the reader point, computed from the visible range sent with each request (BND-2), not through the dwell rule. The engine reports the facts; the server decides.

**D-ENG-4, font bundling (decided, licences to verify at build).** All five families are SIL OFL-1.1 per Fontsource metadata (Atkinson Hyperlegible Next: verify). Ship WOFF2, unmodified where a family declares Reserved Font Names (subset only families without them, or rename), with each family's OFL text in the bundle and on the hosts' licence screen. Small faces load with the engine; large faces (OpenDyslexic is about 350 KB) load on first use. The Apple apps bundle every face for offline use. OpenDyslexic's benefit is contested; present it as a choice, not a recommendation.

**D-ENG-5, local in-book search under the boundary (decided).** Search must work offline in the Apple apps and feel instant, so the engine searches the text it can load, locally. In-book search is a reading tool over text the reader can page to anyway, not a read of book knowledge; it still never shows spoilers by accident: past-boundary hits are hidden without a count until the reader explicitly reveals them (ENG-38). The boundary point comes from the host (the server's last answer, or offline a local reader point (BND-2) under progressive policy; whole book under open policy); none means fail closed. Server-side text search follows BND-17.

**D-ENG-6, images on by default (decided).** The old app defaulted images off because placement was unreliable. Canonical text now places figures inline in reading order with captions, so images show by default; the preference remains.

## 9. Lessons from v1

- A reader component mixing paging, selection, chat and audio became unmaintainable. The engine renders and emits events; hosts own chrome.
- Pagination driven by a long list of reactive dependencies broke with each new setting. Use one pagination module with an explicit invalidation key (content version, section, layout preferences, viewport, font load state, hints).
- Section-scoped paging gave no book-wide numbers, time left or scrubber. Derive locations from canonical text, not layout.
- Highlights re-injected as DOM marks and read-along that found "the nth paragraph" drifted when rendering changed. Anchor by block id and offset; paint without touching content.
- Opening a book re-stamped a resumed position and let a stale device win. Label every report with its movement.
- WebKit differed from desktop browsers and was verified on devices late. Test in WKWebView on real devices from the first milestone.
- The accessibility font set and named-step settings with live preview were strengths; screen-reader and keyboard depth was missing.

## 10. Acceptance criteria and evals

Fixtures (worldwide public domain, C2; ids assigned in `fixtures/`): prose (Stevenson, *Jekyll and Hyde*), long prose for memory tests (Eliot, *Middlemarch*), philosophy with notes (Marcus Aurelius, *Meditations*, Long), verse (Rossetti, *Goblin Market and Other Poems*; Milton, *Paradise Lost* for line numbers), script (Wilde, *The Importance of Being Earnest*; a Shakespeare play from Standard Ebooks or Gutenberg for split lines), figures (Carroll, *Alice's Adventures in Wonderland* with Tenniel's illustrations), plus synthetic edge-case books (surrogate pairs, combining marks, right-to-left language marks, a 50,000-word section, a one-word section, a wide table, markup-like strings).

1. **Mapping:** property tests show locator to DOM to locator round-trips for every character of every fixture; ENG-I2 holds for every block.
2. **Pagination:** for every fixture, mode, spread and a grid of preferences and viewports, the concatenated visible ranges of a section equal its text with no gap or overlap; no line is clipped; ENG-24 rules hold; ENG-I6 holds after each preference change.
3. **Visual regression:** screenshots per fixture, theme, mode, font and size in Chromium, Firefox and WebKit, with reviewed baselines.
4. **Real devices:** before each release, a recorded checklist on an iPhone (small and large), an iPad (spreads) and a Mac in WKWebView: pagination, read-along, footnotes, selection with the native menu, memory, VoiceOver.
5. **Accessibility:** automated checks (axe-core, MPL-2.0) on fixture pages; computed contrast for every theme and token (ENG-44); scripted keyboard-only sessions; 200 percent text runs; manual screen-reader passes (VoiceOver on iOS and macOS, NVDA on Windows) per release. Any failure blocks release.
6. **Movement:** scripted sessions assert that open, restore, reflow, TOC, search, scrubber, link and footnote navigation never carry `readingSpan`, and that page turns and assistive reading do.
7. **Isolation:** zero network requests per session (ENG-I4); markup-like strings render as literal text; the contract suite passes in-process and over the bridge.
8. **Performance budgets** (p95 on the reference devices named by [apple-apps](apple-apps.md); relative regression guards in CI):

| Measure | Budget |
|---|---|
| Page turn, input to new page painted (within a section) | 50 ms |
| Page turn across a section boundary (neighbour prefetched) | 150 ms |
| Open to first text painted, content local | 1 s |
| Re-pagination after a preference change, 20,000-word section | 500 ms, anchor kept |
| Read-along word change after the clock passes word start | within one frame; drift under 50 ms; main-thread work under 2 ms per update; no content DOM mutation; end-to-end lag including the bridge within the 100 ms of [audio](audio.md) |
| Painting 500 highlights in a section | 50 ms |
| Search, 300,000-word book | first hit 300 ms, complete 2 s |
| Memory, 1,000,000-word book in WKWebView | under 150 MB; after 500 page turns within 10 percent of after 50 |

## 11. Out of scope or later

- Fixed-layout and page-image rendering for PDFs and comics (after R1; R1 renders text-based PDFs as canonical text).
- Dictionary, translation and word lookup inside the engine (after R1; Apple hosts may expose the system Look Up from the native menu in R1).
- Facet overlays that need knowledge data: meter and rhyme overlay, cast list as of position, rehearsal "hide my lines" (poetry and drama milestones, after R1); they will use decorations and hints, not engine branches.
- Vertical text and right-to-left books (after R1, D07); the DOM and locators must not assume left-to-right.
- User-installed custom fonts (after R1).
- Android host (after R1), using the same bridge.

## New terms for the glossary

| Term | Meaning |
|---|---|
| **Decoration** | Something the engine paints over text without changing it: a highlight, note marker, read-along word or sentence, boundary marker, search hit, citation or facet cue. |
| **Location number** | A book-wide position number derived from canonical text alone (150 UTF-16 code units per location), the same on every device and setting. |
| **Movement** | The kind of change behind a position report: `open`, `restore`, `read`, `jump`, `reflow`, `follow-audio` or `assistive`. Only reading movements may advance the frontier. |
| **Rendering hint** | A declarative layout instruction from a facet, chosen from the engine's hint vocabulary. |

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M06 Reading engine spike and engine API | ENG-1 to ENG-14, ENG-29 to ENG-32 |
| M07 Web reader | ENG-15 to ENG-28, ENG-37, ENG-38, ENG-46 to ENG-48 |
| M25 Reader excellence on the web | ENG-39 to ENG-45 |
| M26 Device read-aloud on the web | ENG-33 to ENG-36 |

### Built at M06 (2026-12-13)

Code in `engine/src/`; contract suite in `engine/src/contract.test.ts` (jsdom, in process and over the bridge); browser tests in `engine/e2e/`; spike in `engine/spike/`.

- **Engine base (D13):** decided by the spike: Lore's own engine. See [D13](../decisions/D13-reading-engine-base.md).
- **Frame:** the engine renders into a same-origin frame it creates in the host's container, gives the frame its own content security policy (no network sources; images and fonts only from the host's schemes) and runs no script inside it. Rects and `locate` coordinates are relative to the frame, which fills the container. `locate` on a margin marker returns the marker with a null locator. At M06 every section is loaded at `open` and laid out as one column; paged and scroll layouts, lazy section windows (ENG-16), the jump stack (`back`, `forward`, ENG-22) and full position reports (`visibleRange`, progress, pages, reading spans, ENG-46 to ENG-48) are M07's. M06 reports carry the locator, section, location and movement.
- **Loaders (ENG-2):** return data, or a URL whose scheme the host allows (`blob:` by default; the Apple apps add their custom scheme). Network schemes are always refused. The browser tests serve only the harness and fail on any other request, under a content security policy with no network sources for data or images.
- **Bridge:** either side may start: the host sends a `hello` event on connecting and a waiting engine answers with a new handshake; a host that hears no handshake in time refuses calls with `unsupported`.
- **Errors:** besides §6.1's codes, operations can fail with `unknown-section`, `invalid-request` (a malformed call) and `not-open`; `decorate` also skips items with `unknown-style` (not a token) and `invalid-item`.
- **Decorations (ENG-29, ENG-30):** style tokens are `yellow`, `green`, `blue`, `pink`, `purple`, `orange`, `underline`, `read-along-word`, `read-along-sentence`, `search-hit`, `search-current`, `citation` and `marker`, each resolved per theme. Groups `note`, `bookmark`, `boundary` and `facet:*` paint margin markers (buttons, so they are reachable without a pointer); the others paint ranges. The engine draws the `boundary` marker itself from `setReaderContext`; `decorate` and `clearDecorations` refuse the `boundary` group with `invalid-request`, so the host cannot replace it. A page break keeps its label in `data-page` and draws nothing yet; M07's `pageLabel` (ENG-19) reads it from that span. WebKit starts on the overlay painter (D-ENG-2).
- **Preferences:** M06 applies `theme` (the six themes and "follow system") and `footnotes`; the rest of ENG-25 is M07's.
- **Fixtures:** the M04 importer produces paragraphs with line breaks for the verse and script fixtures, since verse and script detection registers after R1 (LIB-19); `line`, `speaker` and `stage` rendering is tested on the synthetic edge-case book and `fixtures/synthetic/synthetic-structure`.

### Built at M07 (2026-12-13)

Code in `engine/src/` (`layout.ts`, `progress.ts`, `search.ts`, `preferences.ts`, `fonts.ts`); unit tests in `engine/src/derived.test.ts`; browser tests in `engine/e2e/engine.e2e.ts`.

- **Layouts (ENG-15 to ENG-17, ENG-24):** every section is rendered once at open into a detached element, so the offset mapping and decorations keep stable nodes; a window of sections is attached. Paged mode attaches the current section alone, pages it with CSS multi-column (one column, or two side by side), and moves between pages by translating the root, so the last page is always reachable; turning past a section's last page attaches the next section at its first page, and back. Scroll mode attaches the current section and its neighbours and adds or drops them as the reader scrolls, keeping the text under the reader still. Text loads at open, not lazily: locations, progress and search need the whole text, and loading it is cheap next to laying it out. Spreads (`auto`) appear when the frame is wider than tall and fits two columns of about 26 ems. Verse lines, figures, headings and speaker labels are kept whole and headings and speakers never end a column; `verse.keepStanzas` is not applied yet (M25).
- **Positions (ENG-46 to ENG-48):** the visible range is measured from character rectangles (the first character whose line is on the page, to before the first past it). `next` and `previous` and scrolling of at most 1.5 viewports per gesture (settled after 150 ms without scrolling) are `read`; anything else is a jump with a back-stack entry. Only forward reading carries `readingSpan`, from the previous locator to the new one. `back` and `forward` both report `jumpSource: "back"`. `pastFrontier` is reported on jumps when the host supplies a frontier. `goTo` also accepts `progress` (0 to 1 over counting sections) for scrubbers.
- **Derived numbers (ENG-18 to ENG-21):** progress counts counting sections only; the progress model lists sections with location spans and the frontier, and hosts derive previews from it. Words are counted with `Intl.Segmenter` in slices after open, so `timeLeft` is absent for the first moments. Pace samples need at least 20 words; `timeLeft.paceWpm` lets the host persist the pace, which it passes back as `readingPaceWpm`.
- **Preferences (ENG-25 to ENG-27):** all of ENG-25 as named steps; font size is a step from 1 to 10 (14 to 37 pixels, the default step 4 is 18 pixels); unknown keys or values fail with `invalid-preferences`. A theme, warmth, footnote or animation change repaints without re-paginating; anything else re-paginates and keeps the anchor (ENG-23, ENG-I6), as do viewport changes and font loads. Since the 2026-12-18 checkpoint a reflow also keeps on screen the text the reader is acting on: a tapped decoration or a selection, until the next movement. If the anchor's page no longer shows it (a host panel narrowed a two-page spread to one page), the engine shows that text's page and keeps the anchor, so widening again restores the original view. The engine styles its frame with constructed style sheets, so it works under a host policy that forbids inline style elements (the web app's, SRV-73); the browser tests now run under such a policy.
- **Fonts (ENG-28, D-ENG-4):** Literata (the default), Source Serif 4, Atkinson Hyperlegible Next, Lexend and OpenDyslexic, all OFL-1.1, as the WOFF2 files of their Fontsource packages, unmodified (latin and latin-ext, OpenDyslexic latin only). Hosts supply bytes or a URL through an optional `loadFont` loader; a family loads into the frame on first use and falls back to its stack if it fails. Over the bridge, fonts travel as URLs. The licences are on the web app's font licences page.
- **Search (ENG-37, ENG-38):** case and diacritic folding with matches mapped back to the original code units (a match takes any combining marks that follow it), whole-word option, streamed in slices, cancellable, at most 500 hits. A bounded search does not look past the boundary at all, so it cannot leak whether later matches exist; snippets never run past it; no policy or no boundary point fails closed.
- **Keys and gestures:** the engine turns pages on arrow and page keys (and space in paged mode), swipes and wheel gestures in paged mode, and sends every other key to the host as a `key` event for its shortcuts (API 1.1 adds `next`, `previous`, `back`, `forward`, `progressModel`, `search`, `cancelSearch`, and the `searchHit`, `searchDone` and `key` events).

### Built at M25 (2026-12-16)

Engine 0.8, API 1.2. Code in `engine/src/` (`engine.ts`, `render.ts`, `styles.ts`, `decorations.ts`, `contrast.ts`), with `directionOf` in `api/src/language.ts`; unit tests in `engine/src/contrast.test.ts`, `render.test.ts` and `contract.test.ts`; browser tests at the end of `engine/e2e/engine.e2e.ts`.

- **ENG-39:** the frame's title and the text's landmark (`main`) take names the host passes as `strings` at `open`, with every other word the engine shows itself (note popover labels, "Go to note", "Close", the boundary marker's label, missing-image text); English defaults stand in for any left out. Sections are regions named by their title, table headers carry `scope`, and the frame and every block or language mark carry `lang`, with `dir` where the direction differs (from `Intl.Locale` text info, or a list of right-to-left languages and scripts).
- **ENG-40:** paged mode never scrolls, so when the browser scrolls anyway (focus moving into text on another page, or a screen reader asking for an element to be shown), the engine takes the scroll back and turns to that page: to the focused element when focus moved, otherwise by the whole pages scrolled. In scroll mode a scroll that settles just after focus moved is reported as `assistive` rather than read or jump. Either way the report's movement is `assistive`, which carries a reading span when forward. A screen reader's cursor can reach only the section on screen in paged mode; moving into another section needs a page turn.
- **ENG-41:** Home and End go to the start and end of the section on screen (a jump with source `goto`). Footnote popovers open from the keyboard (the marker is a link), take focus, close on Escape and return focus; figures zoom from their button the same way.
- **ENG-42:** unchanged from M07 (reduced motion turns off page-turn animation; "follow system" follows `prefers-color-scheme` and `prefers-contrast`), plus a forced-colours rule: overlay highlights become outlines in the system highlight colour and margin markers use system button colours.
- **ENG-43:** at size step 10 (37 pixels, about 205 percent of the default) in a 320-pixel frame both modes read the edge-case book end to end without gaps; footnote popovers scale with the text and are placed inside the frame (above the marker when there is no room below, scrolling inside when taller than the frame); line numbers sit in a margin reserved when the `verse.lineNumbers` hint is on, so they are never cut off.
- **ENG-44:** `engine/src/contrast.test.ts` computes, for every theme, body text at least 7:1, links and muted text at least 4.5:1, text over every highlight token at least 4.5:1, marker labels at least 4.5:1, and underlines on read-along and search tokens in the high-contrast themes. The dark and true-black read-along word colour was darkened to pass. Margin markers now carry the text colour on pale tokens (a bookmark's flag was unreadable on blue) and are 24 pixels square (WEB-52 target size).
- **ENG-45:** line numbers and page labels stay hidden from screen readers; speaker labels are paragraphs, so they are read. `nextDecoration` visits decorations in reading order (ties by group and id), from the one visited last while the reader has not moved, else from the page start; a margin marker visited takes focus. The web reader binds it to `]` and `[` and announces the label and text.
- **`verse.keepStanzas`:** stanzas of up to that many lines are kept on one page (`break-inside: avoid`); longer ones break between lines.
- **Not built here:** screen-reader passes with VoiceOver and NVDA (manual, before Release 1, §10 item 5); visual regression baselines (§10 item 3); the real-device checklist (M31).

### Built at M26 (2026-12-16)

Engine 0.9, API 1.3. Code in `engine/src/engine.ts` (read-along section) with the lookups in `api/src/timing.ts`; contract tests in `engine/src/contract.test.ts`; browser tests at the end of `engine/e2e/engine.e2e.ts`.

- **ENG-33:** `readAlongLoad` takes one section's timing entries and `readAlongClock` the host's clock. The engine finds the word and sentence at the clock's time with the shared `spokenAt` (the same timing definition as AUD-30) and, while playing, sets one timer for the next moment the highlight can change, so the host sends clock updates only when playback starts, stops, seeks or changes speed. The engine uses the time it received a clock update rather than a host timestamp: the two clocks are not comparable across the bridge. Device read-aloud has no clock: `readAlongSpeak` paints the word and sentence the speech engine reports (API 1.3). Painting uses the `read-along-word` and `read-along-sentence` groups, through the normal decoration painters.
- **ENG-34:** `readAlongMode` sets the granularity; `sentence` drops the word, `word` drops the sentence, `off` paints nothing. Estimated words highlight like aligned ones. Entries without sentences highlight words only; with no timings nothing is painted.
- **ENG-35:** with follow on, a spoken word off screen brings its page or scroll position on screen (in another section too), reported as `follow-audio`. Any page turn, jump, scroll or assistive move by the reader pauses following and emits `followChanged` false; the host's `readAlongMode({ follow: true })` ("back to the voice") resumes it at once and emits `followChanged` true.
- **ENG-36:** while read-along is active, a tap or click on text emits `readAlongWord` with the start of the word under it and no `tap`, so the host can play from there without turning a page. `readAlongStop` ends read-along; taps are taps again.
- `follow-audio` reports still carry a reading span when forward (§6.3); the web host does not forward them, because the player reports what it spoke itself (audio AUD-44).

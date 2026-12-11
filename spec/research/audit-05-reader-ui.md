# Audit 05: Reader UI

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
- One reader component (`src/lib/reader/Reader.svelte`, about 1,800 lines, ADR-034) renders any `BookSource` (network or offline). The `/read/[bookId]` and `/offline` routes only construct a source and mount it. Everything optional sits behind capability flags (annotate, chat, audio, images). Chat (`CharacterSidebar`) and `AudiobookPlayer` are dynamically imported so the offline bundle stays small. Source-specific honesty is passed as a `notice` prop, and `chromeTopRem` lets the reader work with or without the global nav.
- The reading unit is a section, not a continuous book. The reader shows one section at a time and navigates by table of contents. Section roles include story, preface, part divider, epilogue and appendix. Part dividers become their own pages.
- It has two view modes. Scroll is a scrolling pane. Paged uses CSS multi-column with a translateX page stride, tap zones, arrow-key paging, and a "last page of previous section" jump when paging backwards. The page count is recomputed in an effect that depends on every layout preference and on a viewport ResizeObserver.
- Reading position has two index spaces: a section index and a story-chapter index. `progress-locator.ts` is the one place that translates between them. Non-story sections round down to the last story chapter reached, because chapter index also gates spoiler scope.
- Images (ADR-047): the Images control is a three-state toggle in the toolbar. Figures render as before-section or after-section stacks. Unanchored assets fall back to the first section's before-stack. The control stays visible but disabled when a book has none. The preference is stored per book in localStorage and is not account-synced. Default is off. There is no paragraph-level inline placement yet.
- Typography and settings (PR #17, `docs/specs/reader-settings-refresh.md`): a Text / Layout / Theme panel with a live preview strip, a bottom sheet on mobile and an anchored popover on desktop. It offers size stepper, 9 fonts (system serif and sans stacks plus self-hosted Atkinson Hyperlegible, Lexend and OpenDyslexic), bolder-text toggle, line, paragraph and letter spacing, justified or left alignment, three widths, 5 presets, a 3-level warmth overlay, and a reset. Preferences sync to the account (compare-and-swap revisions, single-flight pushes) with a local mirror for offline.
- Themes (ADR-021): a warm light "Reading Room" and a dark "Midnight Edition", with user-selectable palettes via CSS custom properties. The refresh added reading palettes (paper, sepia, high contrast, true-black, slate, warm night). Swatches render as mini page tiles.
- Selection and annotation: the reader captures selections on pointer-up and offers highlight, note, and "Ask Lore about this passage" via a small toolbar. It also has bookmarks (a hover paragraph rail), a notebook panel and saved-marker re-application after layout changes.
- Chat is reached from a reader-bar button that opens a resizable dock (about 46 to 60 percent of the viewport width on desktop, an overlay on phones). Audio is a read-along player with sentence and word highlighting. Tools such as the notebook, settings and images are toolbar buttons.
- Book Explorer (`/explore/[bookId]`) has lenses for relationships (constellation), characters, story map, scenes and embeddings. The docs say it is not a current priority.
- Onboarding tour, help centre and a spotlight overlay exist. The PWA/offline stack is covered by a separate audit.

## What worked well
- The single-component rule plus a static test (`test-reader-shell.ts`) stopped online and offline drift. Offline got typography, TOC, paged mode and images for free.
- Server-rendered first paint with seeded TOC, and SSR reading prefs from layout data rather than a shared singleton store. This avoids hydration mismatches and cross-request leakage.
- A deliberate, evidence-based font strategy: small faces bundled and precached, the 348 KB OpenDyslexic served cache-on-first-use. Font names render in their own face. The accessibility font set is a real differentiator.
- The settings panel has named steps rather than continuous sliders, a live preview of real book text, and presets. Text-size shortcuts use bare `+`/`-` and leave browser zoom alone.
- Hyphenation tied to alignment, reduced-motion handling, and focus-visible rings on controls.
- Position preservation across reflows: a reading anchor is captured when settings open and restored afterwards.
- Reading position that never rounds up past what has been read, which keeps the spoiler boundary honest.

## What was painful or fragile
- `Reader.svelte` is a 1,800-line monolith mixing navigation, paging, selection, annotations, chat dock resizing, images, audio and chrome. Layout math (`100dvh` minus chrome constants) is hand-tuned.
- Paged mode is CSS columns plus translateX with measured strides. It needs manual re-measurement via a long list of dependencies in one effect, and "every setting that changes layout must be listed here" is a standing trap. Pagination happens per section, so page numbers are not book-wide and there is no "N pages left in chapter" or book percent in the surface described by the docs.
- `backdrop-filter` on the sticky header made `position: fixed` children anchor to the header. This forced the settings panel out of the header and a rect-measured popover.
- Prefs store as a module singleton broke SSR, and sync produced several data-loss bugs (offline launch overwriting the mirror, lost edits under overlapping saves, infinite retry). Fixed, but it shows how costly "settings follow the account and work offline" is.
- Section-at-a-time rendering with `{@html}` content: highlights are re-applied as DOM markers after every layout change, so offsets are fragile.
- Images are only a before or after stack per section, which is a poor fit for illustrated books. Inline placement is deferred because extraction cannot supply reliable paragraph indices.
- Desktop-first (ADR-006) was never formally superseded when mobile became first-class. The phone layout was bolted on later with a breakpoint-gated dock.
- Accessibility depth is unclear. There are aria labels, aria-pressed and focus rings, but there is no evidence of a screen-reader pass, landmark audit, or keyboard-only coverage of the chapter list (the dismiss layer uses an empty keydown handler). A high-contrast palette exists, and there is no evidence of a full audit.
- The Explorer is a collection of lenses that were never prioritised, and uses emoji icons.

## Invariants that must hold
- One reader implementation only. It depends on a source interface and never on where content came from.
- Chat and audio load on demand by capability, and are never statically imported into the offline path.
- Section index and story-chapter index stay distinct, with a single shared translation rule. Non-story sections map down, never up, because chapter index gates spoiler scope.
- Progress is only written for an initial section if the reader resolved that section itself, and a stale saved position must not be overwritten by a fallback.
- Server-rendered first frame and hydrated state must agree. Reader prefs come from layout data on the server, never from a shared module-level store.
- Preference sync is single-flight with revision compare-and-swap. A change made mid-flight must still be sent, a failed push must not retry in a tight loop, and an unreadable session must not erase the local mirror or restamp another account's mirror.
- Every setting that changes text layout must trigger re-pagination and marker re-application, then restore the reading anchor.
- Typing in inputs or editable fields must never trigger page turns or text resize. Browser zoom must not be hijacked.
- Source images: unanchored assets appear on the first section only, so the toggle is truthful. The Images control stays visible when unavailable.
- Themes must be reachable from nested elements (swatches draw from their own palette), and users on a removed palette must be remapped, not reset.
- Warmth tint must not apply to the settings panel while a palette is being chosen.

## Keep
- Single reader plus a source seam plus capability flags, and the static shell test.
- Section roles with part-divider pages, the locator translation module, and the "round down" rule.
- Font set and delivery split, own-face font names, named-step settings, presets, live preview using real text, and warmth overlay.
- Dual-mode palettes via CSS custom properties, including sepia, true black and high contrast.
- Account-synced prefs with an offline mirror, if rebuilt with the invariants above and their regression tests.
- Highlights, notes, bookmarks and "ask about this passage" as the bridge from reading to chat.
- Images off by default, with a per-device preference.

## Drop
- The 10-palette "expressive" tail (saturated palettes such as neon or ocean styles) as first-class choices.
- Emoji icons in the Explorer and the embeddings lens as a reader-facing feature.
- Hand-tuned `100dvh` and rem chrome arithmetic and the `backdrop-filter` header trap.
- Dismiss layers with empty keydown handlers.
- Pagination as a side-effect of a long list of reactive reads.
- Treating the Explorer as part of the reader's core scope (it is explicitly low priority).

## Rethink
- Rendering model. Consider a continuous per-book flow, or at least book-wide location numbers, with lazy section loading. Measure paged layout in a dedicated, testable pagination module (column engine with a clear invalidation key) instead of an effect. Evaluate virtualised scroll for long sections and a preserved anchor via a stable range locator, not DOM offsets.
- Highlight anchoring. Use text-quote plus position selectors resilient to reflow and re-ingestion, applied through the CSS Custom Highlight API where supported instead of re-injecting marks.
- Component decomposition: shell, content view, paging engine, selection and annotation layer, dock host, settings. Each with its own tests.
- Mobile-first reader chrome with auto-hiding bars, a bottom progress scrubber, tap-zone paging with swipe, and safe-area handling. Desktop should be the enhancement, not the base, since the product targets phone PWAs.
- Accessibility as a gate: screen-reader landmarks and live regions for section changes, full keyboard operability for TOC and dock, focus return from the panels, text scaling to 200 percent without clipping, contrast checks on all palettes, and reduced-motion for paging.
- Images: either true inline placement (needs extraction to emit positions) or a clear full-bleed figure model with tap-to-zoom. Add captions and alt text.
- Chat reach: a persistent, discoverable entry, selection-to-ask, and spoiler-boundary indicator ("grounded to chapter N") in the dock.

Gaps versus a genuinely good e-reader (Kindle, Apple Books):
- No in-book text search (none found in the reader), no dictionary, translate or word lookup, no footnote popovers, no X-Ray style quick reference outside chat.
- No book-wide page or location numbers, no time-left estimate, no draggable progress scrubber, and no clear "reading position" thumbnails. Chapter-scoped paging only.
- No per-book font and theme overrides, no brightness control, and no auto-theme from the system preference (not confirmed in the code read).
- No evident swipe page-turn animation, no two-page spread on large screens, and no margin controls beyond three widths.
- Annotation export, sharing, colour choices beyond yellow (the code hard-codes yellow), and a review/search view of notes are limited.
- Illustrated books and PDFs are second-class: no inline image placement, no fixed-layout, and PDFs go through Calibre conversion.
- No real-device (iOS) verification of the offline reader yet, as recorded in current status.

## Key sources consulted (file paths only)
- /home/user/lore/AGENTS.md
- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/decisions/ADR-006-desktop-first-responsive-later.md
- /home/user/lore/docs/decisions/ADR-021-dual-theme-ui-palettes.md
- /home/user/lore/docs/decisions/ADR-034-single-reader-component.md
- /home/user/lore/docs/decisions/ADR-047-reader-source-image-presentation-and-image-toggle.md
- /home/user/lore/docs/specs/reader-settings-refresh.md
- /home/user/lore/src/lib/reader/Reader.svelte
- /home/user/lore/src/lib/reader/progress-locator.ts
- /home/user/lore/src/lib/reader/images.ts
- /home/user/lore/src/lib/reader/annotations.svelte.ts
- /home/user/lore/src/lib/components/ReaderSettings.svelte
- /home/user/lore/src/lib/components/reader-settings/
- /home/user/lore/src/lib/components/ThemePicker.svelte
- /home/user/lore/src/lib/components/explorer/
- /home/user/lore/src/routes/explore/[bookId]/+page.svelte
- /home/user/lore/scripts/test-reader-shell.ts

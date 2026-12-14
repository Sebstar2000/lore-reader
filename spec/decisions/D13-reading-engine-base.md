# D13: Reading engine base

Status: **decided by the M06 spike (2026-12-13): own engine over Lore's generated DOM, paged with CSS multi-column, behind the Engine API**. **Confirmed by the owner (2026-12-14)**: Lore builds its own custom engine from the start, because a base like Readium adds overhead while most of Lore's features (boundary, read-along, facets, verse and scripts) need custom engine work anyway. The WKWebView half of the spike still runs at M31 (see "Gate").

## Context
The shared web engine must render canonical text in paged and scroll modes, paint decorations (highlights, read-along words, a boundary marker), lay out verse and scripts, and run inside WKWebView. Writing pagination from scratch is months of edge cases.

## Options
1. **Readium ts-toolkit with readium-css** (BSD-3-Clause; very active; strong typography and accessibility preferences; decorations API).
2. **foliate-js** (MIT; compact; paginator, overlayer and CFI; single maintainer, unstable API; proven inside native shells by other readers).
3. Own engine over canonical text.

## Recommendation before the spike
Spike options 1 and 2 against Lore's canonical format (render canonical blocks as generated XHTML per section) with three fixtures (prose, verse, script). Choose on: pagination quality in WKWebView, decoration performance for word-level read-along, accessibility, API stability. Wrap the choice behind Lore's own engine API so it can be replaced. Lean: Readium ts-toolkit, for maintenance and accessibility. epub.js is ruled out (unmaintained).

## The spike (M06)
Method, code and raw data: [engine/spike](../../engine/spike/README.md); results table: [RESULTS.md](../../engine/spike/RESULTS.md).

All three options rendered the same input, the engine's own generated DOM from canonical blocks (D-ENG-1), for prose, verse and script fixtures plus the synthetic structure book, in Chromium at desktop and phone sizes. Option 3 was measured as a prototype: the M06 engine's frame paged with CSS multi-column, which is also how options 1 and 2 paginate underneath.

| Criterion | Readium ts-toolkit | foliate-js | Own |
|---|---|---|---|
| Pagination quality (clipped lines, stranded labels, over every checked page) | none, none | none, none | one clipped line, two stranded labels (fixed by break rules at M07) |
| Page turn, median (call to two animation frames after it resolves) | 47 to 83 ms | 114 to 130 ms | 9 to 33 ms |
| Open to first text | 215 to 295 ms | 70 to 155 ms | 44 to 204 ms (whole book in one frame) |
| 500 highlights through the base's API, until painted | 213 to 238 ms (locators resolved by text search in the frame) | 28 to 50 ms | 28 to 74 ms (the `decorate` call alone: 4 to 9 ms in the engine's e2e) |
| Word-level read-along (moving one word decoration) | not measured | not measured | 0.10 ms p95 for the `decorate` call per word (engine e2e; style and paint not included) |
| Heap growth over 40 turns | up to 19 MB (145-section verse book) | up to 9 MB | up to 2 MB |
| Integration | in-memory `Publication`, fetch client, positions, frame sizing CSS; readium-css overrides Lore's typography; scripts injected into the content frame (sandbox `allow-same-origin allow-scripts`) | small custom element; closed shadow root; reached through its load events | none: the Engine API is the integration |
| Bundle | 123 KB gzip | 15 KB gzip | 14 KB gzip |
| API stability | 88 releases in 2026; decorator warns of breaking changes in minor versions | 2 npm releases (2025); one maintainer | ours |

What the spike showed beyond the numbers:

- Both bases are EPUB navigators. Their value is in loading publications (resources, EPUB CSS, fixed layout, CFI, publication-level TTS). Lore never renders a source EPUB (D-ENG-1): it renders its own DOM from canonical blocks, so that value does not apply.
- Everything Lore must have that is hard (the offset mapping, decorations with two painters, selection with quote selectors, word-level read-along, location numbers, search under the boundary, movement labelling) is Lore's own work with either base. The spec already said so for read-along, decorations (D-ENG-2) and search (D-ENG-5).
- What a base adds is pagination, and both bases paginate with CSS multi-column in a frame. Done over the engine's own frame, the same technique turned pages fastest, used least memory and kept direct DOM access for the mapping and painters.
- Readium's decorations need Readium locators, which it resolves by searching text in the frame: three to eight times slower than painting from the offset mapping, measured the same way, and a second coordinate system (ENG-I1) to keep in step.

### Limits of the evidence
- **Chromium only.** Firefox and WebKit could not be installed where the spike ran; WKWebView is M31's (see "Gate").
- **Screen-reader behaviour in paged mode was not measured** for any option. It was Readium's strongest argument (accessibility). Lore's DOM is the same under all three, so semantics do not differ; the paged-mode behaviour (ENG-40) is engine work in every option and is tested at M25 and M31.
- **Not like for like.** The own prototype loads the whole book into one frame, without M07's section windows, so its open time and memory are not final. readium-css changes the typography (about twice as many lines per page on desktop), so pagination counts compare quality, not quantity. foliate-js's `next()` does not report the end of a book, so its short synthetic book "turns" past the end.
- **Turn times are frame-scheduled.** Headless Chromium does not lock animation frames to 60 Hz, so the figures rank the options but are not device latencies.

## Decision
**Option 3: Lore's own engine.** The engine renders canonical blocks into its own same-origin frame and paginates with CSS multi-column (M07), behind the Engine API. It borrows ideas, not code dependencies, from both bases where useful: foliate-js's paginator and overlayer (MIT), readium-css's user-setting model and accessibility defaults (BSD-3-Clause), with attribution in the source where an idea is followed closely.

## Gate
The WKWebView half of the spike (pagination quality and memory on the oldest supported iPhone, VoiceOver in paged mode) runs at M31. If the own paginator falls short there, fix it in the engine. Only if it cannot be fixed within that milestone, port foliate-js's paginator (MIT) into the engine's frame as code Lore owns (it already loads the engine's generated XHTML in the spike). Adopting Readium or another engine base is not reconsidered. The Engine API does not change either way.

## Consequences
- M07 builds paged and scroll layouts in `engine/` (ENG-15 to ENG-24) on CSS multi-column, starting from the spike's prototype, with the break rules of ENG-24 (headings and speaker labels not left at a page foot).
- No reading-engine runtime dependency; the engine stays MPL-2.0 code with permissive inputs only.
- The architecture's "built on an existing permissively licensed engine" becomes "Lore's own engine, informed by Readium and foliate-js".

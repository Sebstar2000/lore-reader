# D13: Reading engine base

Status: **open; resolved by a spike in the engine milestone**.

## Context
The shared web engine must render canonical text in paged and scroll modes, paint decorations (highlights, read-along words, a boundary marker), lay out verse and scripts, and run inside WKWebView. Writing pagination from scratch is months of edge cases.

## Options
1. **Readium ts-toolkit with readium-css** (BSD-3-Clause; very active; strong typography and accessibility preferences; decorations API).
2. **foliate-js** (MIT; compact; paginator, overlayer and CFI; single maintainer, unstable API; proven inside native shells by other readers).
3. Own engine over canonical text.

## Recommendation
Spike options 1 and 2 against Lore's canonical format (render canonical blocks as generated XHTML per section) with three fixtures (prose, verse, script). Choose on: pagination quality in WKWebView, decoration performance for word-level read-along, accessibility, API stability. Wrap the choice behind Lore's own engine API so it can be replaced. Lean: Readium ts-toolkit, for maintenance and accessibility. epub.js is ruled out (unmaintained).

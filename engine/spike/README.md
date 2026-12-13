# D13 reading-engine spike (M06)

Evidence for [D13](../../spec/decisions/D13-reading-engine-base.md). Three bases render the same input, the
engine's own generated DOM from canonical blocks (D-ENG-1), and are measured the same way:

| Base                                                          | Adapter                  | How the text gets in                                                                                                 |
| ------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Readium ts-toolkit 2.19.1 (`@readium/navigator`, readium-css) | [readium.ts](readium.ts) | each section serialised to XHTML, served from memory through a fetch-compatible client to an in-memory `Publication` |
| foliate-js 1.0.1 (paginator and overlayer)                    | [foliate.ts](foliate.ts) | each section serialised to XHTML as a blob URL                                                                       |
| Own: the M06 engine's frame paged with CSS multi-column       | [own.ts](own.ts)         | the engine's Engine API (`open` with host loaders)                                                                   |

Books: prose (Stevenson), verse (Rossetti), script (Wilde), converted by the server's M04 importer
(`node tools/engine/canonical.ts`), and `fixtures/synthetic/synthetic-structure` because the M04 importer
does not yet produce `line`, `speaker` and `stage` blocks from those EPUBs (verse and script structure
detection belongs to the structure facets).

Measured per base, book and size (Chromium desktop 1280×720 and Pixel 7 emulation), in [page.ts](page.ts)
and [common.ts](common.ts):

- **Open**: open call to first text painted.
- **Page turn**: 40 turns from the start, each timed from the call to two animation frames after it
  resolves. Headless Chromium does not lock frames to 60 Hz, so these rank the bases; they are not device
  latencies.
- **Pagination quality** on every page: line boxes cut by an edge of the reading area, and headings or
  speaker labels left at the foot of a page with what follows them on the next.
- **500 highlights** through the base's own decoration API, until painted.
- **JS heap** after open and after the turns.
- External requests (all bases made none).

Results are in [results.json](results.json) and summarised in [RESULTS.md](RESULTS.md).

## Running it

Not part of the workspace or CI. From `engine/spike/`, with the repository installed:

```sh
npm install --no-save          # the three bases, pinned in package.json (BSD-3-Clause and MIT)
node ../../tools/engine/canonical.ts
../../node_modules/.bin/vite build
cd .. && PW_CHROMIUM_PATH=/opt/pw-browsers/chromium node spike/measure.ts [readium,foliate,own]
```

## Limits

Chromium only: Firefox and WebKit could not be installed where the spike ran, and the WKWebView half of
the spike (pagination and memory on the oldest supported iPhone, VoiceOver in paged mode) moves to M31 as
the roadmap says. Phone figures are emulation, not a device. The own-engine paging is a prototype of what
M07 builds, not M07 itself. foliate-js's `next()` does not report the end of the book, so it keeps
"turning" on the last page of the short synthetic book.

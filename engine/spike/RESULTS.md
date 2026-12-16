# D13 spike results

Chromium (headless), 2026-12-13. Method and limits: [README.md](README.md). Raw data: [results.json](results.json).

| Size    | Book                   | Base       | Open (ms) | Turn median / p95 (ms) | Pages checked | Clipped lines | Stranded labels | 500 highlights (ms) | Heap after open / 40 turns (MB) |
| ------- | ---------------------- | ---------- | --------- | ---------------------- | ------------- | ------------- | --------------- | ------------------- | ------------------------------- |
| desktop | stevenson-jekyll-hyde  | Readium    | 269       | 49.4 / 83.2            | 40            | 0             | 0               | 214                 | 8 / 14                          |
| desktop | stevenson-jekyll-hyde  | foliate-js | 155       | 116.2 / 133.9          | 40            | 0             | 0               | 33                  | 4 / 10                          |
| desktop | stevenson-jekyll-hyde  | Own        | 90        | 31.2 / 32.2            | 40            | 0             | 0               | 32                  | 4 / 5                           |
| desktop | rossetti-goblin-market | Readium    | 294       | 82.5 / 83.1            | 40            | 0             | 0               | 213                 | 13 / 32                         |
| desktop | rossetti-goblin-market | foliate-js | 70        | 114.8 / 133.2          | 40            | 0             | 0               | 28                  | 6 / 13                          |
| desktop | rossetti-goblin-market | Own        | 180       | 10.8 / 16.2            | 40            | 0             | 0               | 49                  | 6 / 7                           |
| desktop | wilde-earnest          | Readium    | 290       | 47 / 82.7              | 40            | 0             | 0               | 221                 | 9 / 11                          |
| desktop | wilde-earnest          | foliate-js | 93        | 114 / 166.4            | 40            | 0             | 0               | 47                  | 5 / 9                           |
| desktop | wilde-earnest          | Own        | 105       | 26.4 / 28.2            | 40            | 0             | 1               | 58                  | 5 / 5                           |
| desktop | synthetic-structure    | Readium    | 226       | 82.8 / 92.5            | 8             | 0             | 0               | 215                 | 8 / 12                          |
| desktop | synthetic-structure    | foliate-js | 83        | 116.5 / 133.2          | 40            | 0             | 0               | 50                  | 3 / 10                          |
| desktop | synthetic-structure    | Own        | 44        | 32.8 / 35.5            | 8             | 0             | 0               | 30                  | 3 / 3                           |
| phone   | stevenson-jekyll-hyde  | Readium    | 259       | 49.4 / 82.9            | 40            | 0             | 0               | 214                 | 8 / 13                          |
| phone   | stevenson-jekyll-hyde  | foliate-js | 137       | 116.2 / 132.9          | 40            | 0             | 0               | 33                  | 4 / 8                           |
| phone   | stevenson-jekyll-hyde  | Own        | 80        | 29.8 / 32.5            | 40            | 0             | 0               | 28                  | 4 / 5                           |
| phone   | rossetti-goblin-market | Readium    | 256       | 49 / 83                | 40            | 0             | 0               | 215                 | 13 / 23                         |
| phone   | rossetti-goblin-market | foliate-js | 73        | 130.2 / 141            | 40            | 0             | 0               | 33                  | 6 / 15                          |
| phone   | rossetti-goblin-market | Own        | 204       | 8.8 / 17.9             | 40            | 0             | 0               | 74                  | 6 / 8                           |
| phone   | wilde-earnest          | Readium    | 295       | 47.3 / 82.7            | 40            | 0             | 0               | 238                 | 9 / 11                          |
| phone   | wilde-earnest          | foliate-js | 80        | 129.7 / 133.1          | 40            | 0             | 0               | 31                  | 4 / 8                           |
| phone   | wilde-earnest          | Own        | 106       | 24.6 / 29              | 40            | 0             | 1               | 39                  | 5 / 6                           |
| phone   | synthetic-structure    | Readium    | 215       | 82.8 / 84.7            | 8             | 0             | 0               | 215                 | 8 / 12                          |
| phone   | synthetic-structure    | foliate-js | 74        | 116.5 / 133.2          | 40            | 0             | 0               | 33                  | 3 / 10                          |
| phone   | synthetic-structure    | Own        | 51        | 32.6 / 33.1            | 8             | 1             | 0               | 33                  | 3 / 3                           |

## Other evidence

|                                                               | Readium ts-toolkit                                                                                         | foliate-js                                                        | Own                                                                                     |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Spike page bundle with the engine's renderer, minified (gzip) | 627 KB (123 KB)                                                                                            | 50 KB (15 KB)                                                     | 46 KB (14 KB), the whole engine                                                         |
| Runtime dependencies                                          | 6 Readium packages plus 4 others                                                                           | none                                                              | none                                                                                    |
| Scripts inside the content frame                              | yes: injected modules; frame sandbox `allow-same-origin allow-scripts`                                     | no                                                                | no (the engine works from the parent on a same-origin frame)                            |
| Highlights from Lore locators                                 | via Readium locators, resolved by text-quote search in the frame                                           | DOM ranges                                                        | DOM ranges from the offset mapping (also measured at 4 to 9 ms in the engine's own e2e) |
| Typography                                                    | readium-css overrides the generated CSS (margins, font, spacing) unless configured through its preferences | the app's CSS                                                     | the engine's CSS                                                                        |
| Releases                                                      | 117 versions since 2024-10, 88 in 2026; the decorator warns breaking changes can ship in minor versions    | 2 npm releases (2025-04); development on GitHub by one maintainer | ours                                                                                    |
| Licence                                                       | BSD-3-Clause                                                                                               | MIT                                                               | MPL-2.0                                                                                 |
| Sizing                                                        | the app must style `.readium-navigator-iframe` and supply positions for a generated publication            | self-contained custom element (closed shadow root)                | the engine's frame                                                                      |

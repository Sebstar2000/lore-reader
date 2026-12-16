# Licensing

Lore Reader is open source. Different parts of the repository use different licences, chosen so that the server stays open while the apps, the reading engine and the API can be used more widely (decision [D05](spec/decisions/D05-licence.md)).

Copyright © 2026 Sebastian Samuel McConkey Greene, the project's copyright holder, and contributors under the [contributor licence agreement](CLA.md).

| Path                                                     | Contents                                                        | Licence                                                          | Licence file                         |
| -------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------ |
| `server/`                                                | server, jobs, worker mode                                       | AGPL-3.0-only                                                    | [server/LICENSE](server/LICENSE)     |
| `web/`                                                   | web app                                                         | AGPL-3.0-only                                                    | [web/LICENSE](web/LICENSE)           |
| `evals/`                                                 | eval scenarios and harness                                      | AGPL-3.0-only                                                    | [evals/LICENSE](evals/LICENSE)       |
| `engine/`                                                | shared reading engine                                           | MPL-2.0                                                          | [engine/LICENSE](engine/LICENSE)     |
| `api/`                                                   | OpenAPI description and shared types                            | MPL-2.0                                                          | [api/LICENSE](api/LICENSE)           |
| `apple/`                                                 | SwiftUI apps for iOS and macOS                                  | MPL-2.0                                                          | [apple/LICENSE](apple/LICENSE)       |
| `fixtures/`                                              | public-domain sample books and the project's synthetic fixtures | text: public domain worldwide; our markup and manifests: CC0-1.0 | [fixtures/LICENSE](fixtures/LICENSE) |
| `spec/`                                                  | the specification pack                                          | CC-BY-4.0                                                        | [spec/LICENSE](spec/LICENSE)         |
| everything else (`tools/`, CI configuration, root files) | repository tooling                                              | AGPL-3.0-only                                                    | [LICENSE](LICENSE)                   |

A `views/` package (MPL-2.0) will be added when the explorer view framework is built.

**Bundled model weights.** The container image includes the bge-small-en-v1.5 embedding model by BAAI under the MIT licence (AI-10, AI-38), in the ONNX export published at `Xenova/bge-small-en-v1.5` on Hugging Face. The weights are not in the repository: [`tools/models/fetch.ts`](tools/models/fetch.ts) installs them at the revision and checksums pinned in [`server/src/ai/embed/model.json`](server/src/ai/embed/model.json), and the notice is in [`server/src/ai/embed/MODEL-LICENSE`](server/src/ai/embed/MODEL-LICENSE), which ships beside it. Lore never bundles or downloads weights with non-OSI or non-commercial terms; users pull any other local models through their own runtime.

**Bundled third-party data.** `server/src/auth/common-passwords.bin`, the list of common passwords that sign-up refuses, is derived from `Pwdb_top-1000000.txt` in [SecLists](https://github.com/danielmiessler/SecLists) (MIT licence, copyright (c) 2018 Daniel Miessler; the full notice is in [`server/src/auth/common-passwords.LICENSE`](server/src/auth/common-passwords.LICENSE), which ships beside it). It holds only 4-byte hash prefixes of the entries, no words; [`tools/passwords/build.ts`](tools/passwords/build.ts) rebuilds it from a pinned commit.

**Term reference list.** `server/src/boundary/reference/en-common.bin`, the English list the term index uses to tell rare words from ordinary ones (ING-35), is derived from 200 public-domain books from Project Gutenberg (only their book numbers are kept, in [`tools/terms/build.ts`](tools/terms/build.ts), which rebuilds it). It holds only 4-byte hash prefixes of words, no text, and no Project Gutenberg trademark or licence text, so no notice is needed.

## Rules that keep this map true

- **Permissive dependencies only.** Packages may depend only on MIT, BSD, Apache-2.0, MPL-2.0, ISC, 0BSD, Unlicense, Zlib, BlueOak-1.0.0 or, for fonts, OFL-1.1 code, and on CC0-1.0 or CC-BY-4.0 data. CI fails on anything else unless it is on the reviewed exception list in [`tools/checks/licence-policy.json`](tools/checks/licence-policy.json). GPL tools (for example Calibre, Pandoc or espeak-ng) may only ever be optional external programs an admin installs.
- **MPL code never imports AGPL code.** `engine/`, `api/` and `apple/` must not depend on `server/`, `web/` or `evals/`. CI checks this.
- **No copyrighted books.** The project ships software, never content. See [CONTENT-POLICY.md](CONTENT-POLICY.md).
- **Contributions** are accepted under the [CLA](CLA.md), which lets the copyright holder offer the code under other licences (for example to schools) as well as the licences above.

Each source file starts with an `SPDX-License-Identifier` comment that matches its directory.

# Lore Reader

Lore Reader is an open-source, self-hosted e-reader where you can talk with your books: pause anywhere and talk to a character, the author or the book itself, with answers grounded in the text. When Lore answers you, it never gives the AI anything past where you are; a model may still remember a well-known story ([D27](spec/decisions/D27-budget-estimates-and-the-spoiler-promise.md)).

It is being built milestone by milestone from the specification in [spec/](spec/README.md). Today it runs accounts and shelves, importing books (EPUB, plain text and public-domain catalogues), the library, the reader with notes, highlights, progress sync and read-aloud, book search, and the groundwork for conversation (the provider layer, the spoiler boundary, context assembly and book preparation). Conversation itself comes next. See [spec/roadmap.md](spec/roadmap.md) for the plan, and [server/docs/self-hosting.md](server/docs/self-hosting.md) to run it.

## Repository layout

| Path        | Contents                                          |
| ----------- | ------------------------------------------------- |
| `server/`   | server, jobs and worker mode                      |
| `web/`      | web app                                           |
| `engine/`   | shared reading engine                             |
| `api/`      | OpenAPI description and shared types              |
| `apple/`    | SwiftUI apps for iPhone, iPad and Mac             |
| `evals/`    | eval scenarios and harness                        |
| `fixtures/` | public-domain sample books and synthetic fixtures |
| `tools/`    | repository checks                                 |
| `spec/`     | the specification pack                            |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) and [CONTENT-POLICY.md](CONTENT-POLICY.md). Report security problems privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Server, web app and evals are AGPL-3.0; the reading engine, API description and Apple apps are MPL-2.0; the spec is CC BY 4.0. See [LICENSING.md](LICENSING.md).

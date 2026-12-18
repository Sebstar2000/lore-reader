# Lore Reader

Lore Reader is an open-source, self-hosted e-reader where you can talk with your books: pause anywhere and talk to a character, the author or the book itself, with answers grounded in the text. When Lore answers you, it never gives the AI anything past where you are; a model may still remember a well-known story ([D27](spec/decisions/D27-budget-estimates-and-the-spoiler-promise.md)).

> **Status: early development.** Lore Reader is not ready for real use yet: there are no releases, the data format can still change between commits, and only the latest commit on `main` is supported. The first usable version is the web alpha at milestone M19.

It is being built milestone by milestone from the specification in [spec/](spec/README.md). Built so far: the server with backups and restore, accounts and invite links, EPUB and TXT import, the library, the reading engine and web reader (with read-aloud), sync and reading state, highlights and notes, the Project Gutenberg importer, the AI provider layer, the eval harness, the reading boundary, context assembly and the ingestion framework. Talking with a book (M14) comes next. See [spec/roadmap.md](spec/roadmap.md) for the plan, and [server/docs/self-hosting.md](server/docs/self-hosting.md) to run it.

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

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) and [CONTENT-POLICY.md](CONTENT-POLICY.md). Report security problems privately as described in [SECURITY.md](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Server, web app and evals are AGPL-3.0; the reading engine, API description and Apple apps are MPL-2.0; the spec is CC BY 4.0. See [LICENSING.md](LICENSING.md).

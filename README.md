# Lore Reader

Lore Reader is an open-source, self-hosted e-reader where you can talk with your books: pause anywhere and talk to a character, the author or the book itself, with answers grounded in the text. When Lore answers you, it never gives the AI anything past where you are; a model may still remember a well-known story ([D27](spec/decisions/D27-budget-estimates-and-the-spoiler-promise.md)).

> **Status: web alpha (0.1.0).** One household can run its own Lore, read in the browser and talk with its books. It is early: expect rough edges, and keep your own copies of your books. [CHANGELOG.md](CHANGELOG.md) lists what works and the known limits.

## Run your own

You need a computer that stays on and Docker. **The [setup guide](server/docs/self-hosting.md)** covers the whole way: a private address for your household, the first account, an AI provider, backups and upgrades.

To try it on your own computer first:

```sh
docker run -d --name lore -p 127.0.0.1:3000:3000 -v lore-data:/data \
  -e LORE_PUBLIC_URL=http://localhost:3000 ghcr.io/sebstar2000/lore-reader:0.1.0
docker logs lore 2>&1 | grep "first-run setup"
```

Open the address in the last line. Reading, notes and search need no AI provider and send your books nowhere. Talking with books needs one, with your own key and a spending limit you set.

## What works

- **Reading**: EPUB and TXT, paged or scrolling, on phone and desktop, with read-aloud, highlights, notes, bookmarks and sync between devices.
- **Conversation**: the book, its characters or its author, held to the page you have reached, with answers linked to their passages and anything from outside the book marked.
- **Help as you read**: "Explain this", "Who is this?" and "Where was I?".
- **A household library**: invites, private and shared books, Project Gutenberg, a hard monthly AI limit and daily backups.

Next is the household beta: collections of books, a fuller notebook, supervised accounts for children and passkeys. After that come the iPhone, iPad and Mac apps. The [roadmap](spec/roadmap.md) has the order, and [spec/](spec/README.md) the specification it is built from.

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

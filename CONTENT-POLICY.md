# Content policy

Lore Reader ships software, never content (invariant C1 in [spec/foundation/invariants.md](spec/foundation/invariants.md)). This policy says what text may be committed to this repository, by anyone, in any file, including tests, fixtures, docs, issues, pull requests and commit messages.

## Never commit

- **Copyrighted books or anything from them**: their text, titles, character names, real-person names taken from them, quotes, summaries, or extraction output, cassettes, eval reports or scenarios made from them (C5).
- **Personal details** of any person: names, email addresses, phone numbers, addresses, account ids, except the copyright holder's name in `LICENSING.md` and `CLA.md`.
- **Secrets**: provider keys, tokens, passwords, instance keys, private certificates (P5).
- **Instance data**: databases, uploaded books, backups, audio, local eval output.

## The one named example

_1984_ may be named in docs and eval descriptions as an example of a well-known in-copyright book. Its text, and any scenario, cassette or report that names its characters or quotes it, are never committed (QA-13). Run such evaluations from a local corpus outside the repository.

## Fixtures

Books in `fixtures/` must be public domain worldwide: every author, translator and included editor died before 1926, and the edition was first published before 1930 (C2). Each has a provenance record in `fixtures/manifest.json`. A source file is either fully stripped of its source's boilerplate and trademarks, or kept unchanged with its licence intact, never partly stripped (QA-9). Synthetic fixtures written for the project are CC0 and use invented names only.

## How it is enforced

CI runs a copyright and personal-data hygiene scan over every tracked file and every commit message (`pnpm check:hygiene`), checks fixture provenance dates, and runs a secret scanner. The forbidden-names list is stored as salted hashes so the list itself names nothing. Reviewers check the rest.

If you find copyrighted or personal material in the repository or its history, report it privately as described in [SECURITY.md](SECURITY.md).

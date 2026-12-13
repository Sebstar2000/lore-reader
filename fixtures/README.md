# Fixtures

Sample books for tests, evals and the engine spike. Every book here is public domain worldwide (invariant C2): every author, translator and included editor died before 1926, and the edition was first published before 1930. Synthetic fixtures are written or generated for the project, use invented names only, and are CC0-1.0.

- `books/<id>/`: one public-domain book per directory, with a provenance entry in [manifest.json](manifest.json).
- `synthetic/<id>/`: the synthetic story and generated synthetic books, also listed in the manifest.

Each source file is either fully stripped of its source's boilerplate and trademarks, or kept unchanged with its licence intact, never partly stripped (QA-9). `pnpm check:hygiene` checks the manifest and the files.

Our markup and manifests are released under CC0-1.0 ([LICENSE](LICENSE)). The book texts themselves are in the public domain.

The R1 fixture set (QA-10) is listed in [manifest.json](manifest.json). Books are stored as exploded EPUBs (`books/<id>/epub/`) so every change is reviewable and the hygiene scan can read them; tests zip them when they need a file. To refresh one, run `node tools/fixtures/fetch.ts <id>` (network; never in CI), review the diff, and update its pinned `sourceRevision` if the source changed.

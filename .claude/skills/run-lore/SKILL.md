---
name: run-lore
description: Build and start the Lore Reader web app locally and open it in the Browser pane, or run one slice of the Playwright end-to-end suite. Use when asked to run, start, see, screenshot or click through the app or site, or to check that a web change works in a real browser.
---

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Run Lore locally

All commands run from the repository root (or your worktree's root).

## See the app

1. Build the web app: `pnpm --filter @lore/web build`. The server serves `web/build`, so rebuild after every web change.
2. Start the server in the background, with a data folder that git ignores and a fixed setup token so you do not have to read it from the log:

   ```sh
   LORE_PUBLIC_URL=http://localhost:3000 LORE_PATHS__DATA=./lore-data LORE_SETUP_TOKEN=local-dev-setup-token pnpm --filter @lore/server start
   ```

   Wait for the server to report that it is listening, then check `http://localhost:3000/healthz`.

3. Open `http://localhost:3000` in the Browser pane with `preview_start` and its `url`. On a fresh data folder every page leads to setup: create a local admin with a throwaway username and a generated password, and never reuse a real password. Record the test credentials outside the repository; `lore-data/` is never committed.
4. To import a book, use one of the public-domain samples in `fixtures/books/`. Never import or paste copyrighted books.
5. Stop the server you started when you are done, by its own task or process id.

To start fresh, stop the server and delete `./lore-data` only if you created it; ask first if it was already there.

## Run end-to-end tests

The Playwright suite in `web/e2e/` starts its own servers from `web/build`, so build first.

- Once per machine: `pnpm --filter @lore/web exec playwright install chromium`.
- One project, while iterating: `pnpm --filter @lore/web e2e --project chromium-desktop`.
- One file or test: add the path (`e2e/<file>.spec.ts`) or `-g "<name>"`.
- Projects are `{chromium,firefox,webkit}-{desktop,phone}`, `chromium-tablet`, and each of those with `-noscript`. CI runs all three browsers only with the `full-ci` label.
- Quality budgets and the pseudo-locale: `pnpm --filter @lore/web build:pseudo`, then `pnpm --filter @lore/web e2e:quality`.
- Add `--trace off` unless you are debugging a failure; rerun just the failing test with `--trace on`.

Tests fail on any request to another origin and run axe-core checks, so a new external font, script or image is a real failure, not a flake.

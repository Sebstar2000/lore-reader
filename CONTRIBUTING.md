# Contributing to Lore Reader

Thank you for helping. Lore Reader is built milestone by milestone from the specification in [spec/](spec/README.md). The spec is the source of truth until code exists; after that, code and tests are, and the spec is updated in the same change when the build shows it was wrong.

## Before you start

- Read [spec/README.md](spec/README.md) and the five foundation documents it lists. The invariants in [spec/foundation/invariants.md](spec/foundation/invariants.md) are never weakened without a decision record approved by the owner.
- Read [CONTENT-POLICY.md](CONTENT-POLICY.md). No copyrighted book text, titles, characters or quotes, and no personal details, anywhere in the repository.
- Open or pick an issue first for anything larger than a small fix.

## Contributor licence agreement

Contributions are accepted under the [CLA](CLA.md). On your first pull request a bot asks you to accept it by posting a comment; it is checked on every pull request. The CLA lets the project's copyright holder offer the code under other licences (for example to schools) while it stays open source under the licences in [LICENSING.md](LICENSING.md).

## Development setup

You need Node 26 (see `.nvmrc`) and pnpm through Corepack.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs everything CI runs except the secret scan: lint and formatting, type check, tests, the dependency licence gate, the hygiene scan and the docs link check. See [AGENTS.md](AGENTS.md) for which commands to run for which change.

To run Lore locally with its web app, build the web app, then start the server (it serves the build from `web/build`):

```
pnpm --filter @lore/web build
LORE_PUBLIC_URL=http://localhost:3000 LORE_PATHS__DATA=./lore-data pnpm --filter @lore/server start
```

The web end-to-end tests (Playwright, in `web/e2e/`) start their own servers from that build: `pnpm --filter @lore/web exec playwright install` once, then `pnpm --filter @lore/web e2e`. CI runs them in Chromium, Firefox and WebKit at phone and desktop sizes, with scripts on and off.

CI runs in two parts to save compute. The quick gates in `ci.yml` (everything `pnpm check` runs, plus eval replay and the secret scan) run on every push. The heavy gates in `ci-full.yml` (web end-to-end in three browsers, performance budgets, the engine in browsers, the container smoke test and the arm64 image build) run only when a pull request has the `full-ci` label, or when someone starts that workflow by hand. Add the label when a pull request is ready to merge; the check "Full checks before merge" stays red until the heavy gates have passed on the latest commit, so do not merge before it is green.

## Releasing a version

Only the owner releases. Below 1.0.0, a roadmap stage raises the middle number and fixes raise the last.

1. In a pull request, set the version in the five `package.json` files (`server`, `web`, `engine`, `api`, `evals`), the image tags in [README.md](README.md) and the [setup guide](server/docs/self-hosting.md), and add the version's section to [CHANGELOG.md](CHANGELOG.md). `pnpm test tools/release` checks that they agree.
2. Merge it, then run the **Release** workflow on `main` (Actions, Release, Run workflow). It builds the image for amd64 and arm64 and runs the container smoke test on those exact images. Then it waits for the owner to approve the `release` environment, tags the commit, names the image and creates the GitHub release from the changelog section. A version that is already published is never replaced. If it stops part-way, use **Re-run failed jobs** on that same run; to publish anything newer, raise the version.
3. Before the first release, create the `release` environment (Settings, Environments) with the owner as required reviewer and `main` as the only deployment branch. Without it, the last job runs without asking.
4. The first time only, it stops at "Anyone can pull it", because a new package starts private. Make it public (repository page, Packages, Package settings, Change visibility), then use **Re-run failed jobs**.

## Rules for changes

- **No live AI calls in tests or CI.** Tests use stubs and recorded cassettes; the default AI budget in tests is zero. Live runs are manual and need the owner's approval.
- **Dependencies** must be permissively licensed ([LICENSING.md](LICENSING.md)); the licence gate fails otherwise.
- **Every source file** starts with an `SPDX-License-Identifier` comment matching its directory.
- **Commits and pull requests** describe the change and name the milestone or issue. Every change is reviewed by a person before it is merged, including changes written with AI assistance.

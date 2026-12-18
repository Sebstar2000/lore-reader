# Agent guide

Short rules for anyone, human or AI, changing this repository. The spec in [spec/](spec/README.md) is the source of truth; read [spec/README.md](spec/README.md) and the five foundation documents before a milestone.

## Never

- Weaken an invariant in [spec/foundation/invariants.md](spec/foundation/invariants.md). If a spec seems wrong, write a decision record proposal and ask the owner.
- Read book knowledge for a reader-facing purpose outside the bounded data layer (B3). There is one read path.
- Make live AI calls in tests or CI. The default test budget is zero; use stubs and cassettes. Live runs are manual, capped and need the owner's approval.
- Commit copyrighted book text, titles, characters or quotes, personal details, secrets or instance data ([CONTENT-POLICY.md](CONTENT-POLICY.md)). Agents never hold or commit keys.
- Add a dependency outside the licence allow list ([LICENSING.md](LICENSING.md)), or import AGPL code (`server/`, `web/`, `evals/`) from MPL code (`engine/`, `api/`, `apple/`).

## Validate before you finish

Run from the repository root with Node 26 and pnpm (`corepack enable`, then `pnpm install --frozen-lockfile`).

| You changed               | Run                                                                               |
| ------------------------- | --------------------------------------------------------------------------------- |
| Anything                  | `pnpm check` (lint, format, type check, tests, licences, hygiene, links)          |
| TypeScript in one package | `pnpm typecheck` and `pnpm test <package>/`                                       |
| One test or area          | `pnpm test <path>` or `pnpm test -t "<name>"`, or `pnpm test --tags-filter <tag>` |
| Dependencies              | `pnpm check:licences`                                                             |
| The web app (`web/`)      | `pnpm --filter @lore/web build`, then `pnpm --filter @lore/web e2e`               |
| Docs or spec              | `pnpm check:links` and `pnpm check:hygiene`                                       |
| Fixtures                  | `pnpm check:hygiene` (provenance and C2 dates)                                    |
| Prompts, scenarios, evals | `pnpm evals run --mode replay` and `pnpm evals snapshot` (never a live run)       |

Tags: `unit`, `integration`, `e2e`, `deterministic`, `repo`.

To add a forbidden title or name to the hygiene scan without writing it into the repository, run `node tools/checks/hygiene.ts --hash "<term>"` and add the printed hash to `tools/checks/hygiene-policy.json`.

## Working style

- One milestone per branch and pull request. Finish by checking every item in the milestone's "Done when" list and reporting what passed, what failed and what is open.
- Update the spec in the same change when the build shows it was wrong, and say so in the pull request.
- Every source file starts with an `SPDX-License-Identifier` comment matching its directory.
- Work is tracked in issues and pull requests. Decision records are only for real architectural forks.
- Before a pull request, answer the merge question for every result your change produces or changes: which module consumes it, what happens if it arrives late or stale (a report from before a reset, a vector from another space, a file list from another moment), and which test at the consumer fails if the connection breaks. Add that test at the consumer ([D26](spec/decisions/D26-review-fixes-and-sequencing.md)).
- A criterion deferred to a later milestone goes in [spec/acceptance-ledger.md](spec/acceptance-ledger.md) with its owner milestone and the test that will prove it; remove the row when that test lands.
- CI runs quick gates on every push. The heavy gates (browser end-to-end, container smoke, arm64 image) run only when a pull request has the `full-ci` label: add it when the pull request is ready to merge, and leave it off while iterating. "Full checks before merge" is red until then; that is expected, not a failure to fix.

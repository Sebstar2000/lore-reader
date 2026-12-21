---
name: milestone-done
description: Finish a Lore Reader milestone: check every "Done when" item, run the validations AGENTS.md names for what changed, answer the D26 merge question, update the acceptance ledger and write the pull request report. Use with a milestone id, for example /milestone-done M14.
argument-hint: <milestone id, e.g. M14>
disable-model-invocation: true
---

<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Finish milestone $ARGUMENTS

Work through these steps in order, and report honestly: a failure or gap you name is better than one a reviewer finds.

1. **Find the criteria.** Read the "Done when" line for $ARGUMENTS in [spec/roadmap.md](../../../spec/roadmap.md) and in any area spec in `spec/areas/` that names the milestone. List every criterion separately.
2. **Map each criterion to proof.** For each one, find the test or check that proves it (file and test name), or say that none exists. A manual check counts only if it is recorded.
3. **Run the validations.** From the table in [AGENTS.md](../../../AGENTS.md), run what fits what changed (`git diff --stat main...HEAD`). Always run `pnpm check`. Add web build and e2e for `web/`, eval replay and snapshot for prompts, scenarios or evals, and `pnpm check:hygiene` for fixtures. Never start a live or record eval run.
4. **Answer the merge question (D26).** For every result the milestone produces or changes, write which module consumes it, what happens if it arrives late or stale, and which test at the consumer fails if the connection breaks. If that test is missing, write it now.
5. **Update the ledger.** For each criterion deferred to a later milestone, add a row to [spec/acceptance-ledger.md](../../../spec/acceptance-ledger.md) with the owner milestone and the test that will prove it. Remove any row whose proving test landed in this change.
6. **Check the spec.** If the build showed the spec was wrong, update it in this change and note it for the pull request.
7. **Review.** Run the `spec-guardian` agent on the diff and fix what it finds.
8. **Report.** Write the pull request's "What this changes" and "Checks" sections from [the template](../../../.github/PULL_REQUEST_TEMPLATE.md). Give a table of criteria with passed, failed or open and the proof for each, then the merge answers, the ledger changes and any spec updates. Remind the owner to add the `full-ci` label when the pull request is ready to merge.

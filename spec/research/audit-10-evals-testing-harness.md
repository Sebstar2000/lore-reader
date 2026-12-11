# Audit 10: Evals, testing and the dev/agent harness

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does

**Testing model.** There is no test framework. Roughly 67 `scripts/test-*.ts` files are plain tsx scripts that assert and exit non-zero. They are chained with `&&` inside a few npm scripts: `test:focused` (about 30 scripts), `test:offline` (about 19), `test:narration`, and `test:response-quality`. Most use stub providers, throwaway DBs with real migrations, and fake-indexeddb, so they spend nothing. `validate` is `check:static`, then svelte-check, then build, then `smoke:app`. `smoke:app` (about 630 lines) boots the built app, generates its own book fixtures, and skips live chat when no API key is set.

**Static checks.** `check:docs` runs a doc-link checker and a docs tool (frontmatter schema, generated indexes). `check:static` adds structural checks: every test file must be wired into some npm script, every env var read by code must be documented in the env example files, migrations must be numbered consistently, and documented npm scripts must exist. Two of these use a ratchet. Known debt is listed and reported but does not fail, anything new fails, and a stale allowlist entry also fails.

**CI.** One workflow runs on PRs and pushes to main, on Linux with Node 22 and pnpm `--frozen-lockfile`, matching the production image. The blocking job runs static checks, type check and build. A second smoke job is non-blocking (`continue-on-error`) and has no API key.

**Chat-quality evals.**
- `context-trace` runs the real context assemblers against a local DB without a chat call. It prints per-layer tokens, grounding sources and the assembled prompt, and can snapshot and diff.
- `eval:responses` (ADR-027) is dry-run by default. With `--live` it boots the built app on a disposable DB and calls the canonical chat route. It refuses DB paths outside temp dirs. Scenarios are YAML, scored by humans against a written rubric, and `/admin/qa` wraps it.
- `eval:judge` (ADR-045) has an inline corpus of about 34 scenarios over 1984 and two modern fantasy novels used in testing. It scores spoiler safety, grounding, voice and relevance (1-5) with an LLM judge. It has `forbiddenTerms` hard fails, retries, and a `KNOWN_ACCEPTED_BLEED` registry. It writes timestamped reports to a gitignored runs directory, and dated baselines are written up in docs/log.
- Standing no-LLM guards cover spoiler bounds (`test-spoiler-safety`: summary scope, recomputed arc and belief labels, no raw descriptions), judge aggregation logic, context budget clamps, and the eval core itself. `lint-summary-spoilers` is a post-ingest lint.
- **LLM budget layer.** Every model call goes through one provider seam, wrapped with a hard call cap (`LORE_LLM_MAX_CALLS`), a record-to-cassette option and a replay-from-cassette option. All three fail closed. Replay misses throw. Replay is free. Trace mode logs metadata only.

**Process system.** Docs hold about 93 work-item files, 47 ADRs, a status doc, a runtime-path doc, specs, a dated log directory, a ten-file "ideas studio" with an inbox, and a frontmatter-validated docs tool with generated indexes. A short AGENTS.md (133 lines) is the canonical agent guide, and CLAUDE.md is a pointer. Ten agent skills cover context-check, db-inspect, validate-before-done, run-focused-tests, run-app (guarded dev login), lore-docs, studio, ingest and promote book, and verify.

**The retired loop.** An unattended self-improvement loop (scout, implement, review, evolve roles, human merge gate, evidence file per PR) ran twice and was retired after about ten weeks. Its retrospective log records that it produced CI, `check:static`, and the LLM budget layer.

## What worked well

- **Cost control as code.** The budget, cassette and trace wrapper at the single provider seam is the best artifact here. It makes live eval spend explicit, and replay makes re-verification free and deterministic.
- **Trace before blame.** `context-trace` separates "the assembler supplied this term" from "the model supplied it from training." That classified the main remaining spoiler-leak class and produced root-cause fixes rather than prompt tweaks.
- **Spoiler safety has layered defences.** There are deterministic structural tests on throwaway DBs with real migrations, plus a judge with adversarial probes anchored on real reveal chapters, plus a hard `forbiddenTerms` fail. The judge is graded against this edition's own chapter summaries, not its memory of the book.
- **Honest ratchets.** Allowlisted debt that is visible, can only shrink and fails on stale entries gave the check:static debt list real teeth. Its first run found genuinely dead or unrun tests and undocumented env vars.
- **CI matching production.** pnpm, a frozen lockfile, Node 22 and a Linux runner caught a case-sensitivity class and a bundler chunk-depth boot failure that were invisible locally.
- **Human authority plus a cheap judge.** ADR-027 (human final say) and ADR-045 (judge as regression guard) coexist. The judge-model bias caveat is written down and the baselines record the judge model.
- **Short agent entry point.** AGENTS.md with a validation table by change type is clear, and `validate-before-done` and `run-focused-tests` turn it into action.

## What was painful or fragile

- **Same-family judging.** Gemini judges Gemini. Scores saturate (97 to 100 percent, average 5.0), the corpus is only about 34 single-sample scenarios, and the docs themselves say to read deltas rather than absolutes. High scores gave limited signal; the leak probes and trace diagnosis gave the most.
- **Inline corpus tied to specific ingested books.** Scenarios live in a TS file and need those books ingested in a local DB. Reports are gitignored, so only hand-written logs preserve baselines. Not reproducible by a new contributor.
- **No scenario filter on the judge.** A full run costs about 70 or more calls, so the cheap path is a different tool (`eval:responses`). Two harnesses overlap in purpose and share scenario concepts but not a corpus.
- **Test sprawl in npm scripts.** `test:focused` and `test:offline` are very long `&&` chains. A first failure hides the rest, there is no parallelism, filtering or reporter, and a registry check was needed because tests silently went unwired (17 of 42 at one point). Several remain parked in the debt list.
- **Smoke never graduated.** The smoke job stayed non-blocking, so the real "app boots" check does not gate merges.
- **Process weight.** About 93 work items, 47 ADRs and dated logs. Many ADRs were backfilled after the fact and some are one-line stubs ("recorded as a table entry; no further rationale"). Doc-ID aliases, status docs and generated indexes need a checker and tooling to stay coherent, and the checker itself became maintenance work. The status/index docs drifted enough to need a restructure pass (see the docs-restructure log).
- **Autonomous loop ceremony.** Roles, leases, run directories, a decisions file and evidence files cost more than they returned. Only the infrastructure artifacts survived, and the "evolve" role was never reached.
- **Manual-only guards.** The live chat route test and summary-spoiler lint are opt-in and easy to forget.

## Invariants that must hold

1. **Spoiler boundary.** Chapter-bounded contexts never include whole-book or arc summaries, later-chapter facts, or raw character descriptions. Derived labels (arc type, belief status) are computed only from the visible trajectory. The spoiler-free flag always flows through the real chat route.
2. **Single provider seam.** Every model call (chat, embed, ingest, judge, scripts) goes through one wrapper so caps and cassettes apply universally. With no knobs set, production behaviour is untouched.
3. **Budget fails closed.** Exceeding the cap or missing a cassette entry throws. Never warn, skip or downgrade. The default budget for agents is zero. Report actual calls made.
4. **Evals use the real route** and disposable DBs, never the user's data. Dry-run is the default and live is opt-in.
5. **Judge hard fails.** A spoiler or forbidden-term hit fails regardless of other scores. Known-accepted exceptions are narrow, per scenario and per term, and the judge itself stays strict.
6. **Tests that exist must run**, env vars that code reads must be documented, and docs paths must resolve case-sensitively (checked on Linux).
7. **CI builds as production builds** (same package manager, lockfile, Node version).
8. **No book content or generated data in version control.** Cassettes and run reports are local and gitignored.
9. **Human merge gate and no agent-held credentials.** Agents never create or commit keys. Unattended runs use a revocable, low-quota key.

## Keep

- The budget/record/replay/trace wrapper at the provider seam, including fail-closed semantics and the "default budget zero" rule.
- `context-trace` (snapshot and diff) as a first-class developer tool.
- Deterministic no-LLM spoiler and context-budget tests using stub providers and throwaway DBs. This is the highest-value test class.
- The judge dimensions, `forbiddenTerms` hard fail, boundary-anchored adversarial probes, and retries that separate infra errors from fails.
- Dry-run-first eval default and the refusal of non-disposable DB paths.
- A small CI with a frozen lockfile, matching Node, type check, build and a docs/link check on Linux.
- A short AGENTS.md with a validation table by change type, plus a few skills: validate-before-done, run-focused-tests, context-check, run-app with guarded dev login.
- The ratchet idea (new violations fail, old debt visible) for structural checks, applied sparingly.

## Drop

- The autonomous self-improvement loop protocol, role files, leases, run directories and the evolve role. Keep only its lessons.
- Backfilled or stub ADRs and per-feature work-item files for trivial changes; doc ID aliases; the generated indexes plus checker for them.
- Dated handoff and session-state logs and a separate "current status" doc that rots; one short README roadmap and the issue tracker suffice.
- The ideas studio and its skill as a repo-level process (move ideas to issues or discussions).
- The 19-script offline `&&` chain and test-registry allowlist, replaced by a runner that discovers tests.
- Per-book scenario text hard-wired to specific ingested editions.
- Same-family judging presented as a quality score.

## Rethink

- **Test runner.** Adopt a standard runner (for example Vitest or the Node test runner) with discovery, filtering, parallelism and a CI reporter. That removes the registry check and chain fragility, and tests stay plain TS.
- **Eval corpus.** Store scenarios as data files (YAML or JSON) with a schema, keyed by public-domain fixtures such as 1984, so a new contributor can reproduce them. Merge the two harnesses into one with a scenario filter, a dry-run default, and a judge layered on top.
- **Judge independence.** Support a cross-provider judge from the start, run multiple samples and report variance, and add a small human-labelled gold set to calibrate the judge. Use pairwise comparison against a baseline rather than absolute 1-5 scores, which saturate.
- **Eval artifacts.** Commit a compact baseline summary (scores, judge model, corpus version) so regressions are diffable in PRs. Keep raw runs local.
- **Smoke as a gate.** Make boot-the-built-app smoke a blocking check from day one, with fixtures generated in the test, and fix the bundler-path fragility rather than excuse it.
- **Replay in CI.** Commit tiny cassettes for a handful of public-domain scenarios, so CI can run the full chat route plus assembler plus judge-logic with zero spend and deterministic results. Regenerate on a manual, budgeted job.
- **Process weight for open source.** Use a one-page AGENTS.md or CONTRIBUTING, ADRs only for real architectural forks (about a dozen, written when decided), GitHub issues and PRs instead of work-item files, and one docs link-check in CI. Keep agent skills to the handful that encode non-obvious commands or safety limits.
- **Spoiler safety as a property.** Consider property-style tests (for any reader position N, nothing in assembled context cites a source later than N) over a synthetic fixture book, instead of only named scenarios.

## Key sources consulted (file paths only)

- /home/user/lore/AGENTS.md
- /home/user/lore/CLAUDE.md
- /home/user/lore/package.json
- /home/user/lore/.github/workflows/ci.yml
- /home/user/lore/docs/EVAL.md
- /home/user/lore/docs/decisions/ADR-027-dry-run-first-response-evals.md
- /home/user/lore/docs/decisions/ADR-045-llm-judge-eval-suite.md
- /home/user/lore/docs/log/2026-07-19-self-improvement-loop.md
- /home/user/lore/docs/log/2026-06-18-context-quality-baseline.md
- /home/user/lore/scripts/check-static.ts
- /home/user/lore/scripts/smoke-app.ts
- /home/user/lore/scripts/docs.ts
- /home/user/lore/scripts/eval-judge.ts
- /home/user/lore/scripts/eval-scenarios.ts
- /home/user/lore/scripts/test-spoiler-safety.ts
- /home/user/lore/src/lib/server/eval/judge.ts
- /home/user/lore/.agents/skills/validate-before-done/SKILL.md
- /home/user/lore/docs/ideas/ (directory listing)
- /home/user/lore/docs/work/ and /home/user/lore/docs/decisions/ (directory listings)

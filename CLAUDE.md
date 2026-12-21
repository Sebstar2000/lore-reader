@AGENTS.md

## Claude Code

[AGENTS.md](AGENTS.md) above is the rulebook for every agent. This section adds only what is specific to Claude Code.

- **Hooks enforce some rules.** [.claude/settings.json](.claude/settings.json) blocks live and record eval runs (except `--profile scripted`), any access to secrets and edits to instance data (reading it for debugging is fine), formats each edited file with Prettier, and reminds you when a new source file lacks its `SPDX-License-Identifier` header. If a hook blocks something the owner asked for, say so; do not work around it.
- **Parallel sessions.** Another session may be working in the main checkout. If the working tree is not yours or not clean, work in a git worktree off `main` beside the repository (for example `../lore-reader-<topic>`), not inside it: the root `eslint .` and `prettier --check .` would scan a nested copy. Run `pnpm install --frozen-lockfile` in the new worktree.
- **Seeing the web app.** Follow the steps in [CONTRIBUTING.md](CONTRIBUTING.md) to build and start it, then open `http://localhost:3000` in the Browser pane. Use the Playwright suite in `web/e2e/` for anything a test should keep checking.
- **Spoiler or grounding problems.** Use the `context-check` skill; never triage with a live model call.
- **Project skills and agents.** `run-lore` builds, starts and opens the app or runs an e2e slice. `/milestone-done <id>` finishes a milestone against its "Done when" list. The `spec-guardian` agent reviews a diff against the hard rules above; run it before opening a pull request.
- **Svelte.** The web app is Svelte 5 and SvelteKit. The `svelte` MCP server in [.mcp.json](.mcp.json) has the current docs: call `list-sections`, then `get-documentation` for anything you are unsure of, and run `svelte-autofixer` on every component you write or change until it reports no issues. Library docs for everything else come from context7.

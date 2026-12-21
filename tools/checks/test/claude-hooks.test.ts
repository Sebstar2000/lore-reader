// SPDX-License-Identifier: AGPL-3.0-only
// The Claude Code hooks in .claude/hooks must refuse what AGENTS.md forbids and let ordinary work through.
import { describe, expect, it } from "vitest";
import { spdxProblem } from "../../../.claude/hooks/after-edit.ts";
import { decide } from "../../../.claude/hooks/guard.ts";

const bash = (command: string) => decide({ tool_name: "Bash", tool_input: { command } });
const edit = (file_path: string) => decide({ tool_name: "Edit", tool_input: { file_path } });

describe("guard hook", () => {
  it("refuses live and record eval runs", () => {
    expect(bash("pnpm evals run --mode live --budget 1 --max-calls 5")).toMatch(/owner's approval/);
    expect(bash("pnpm evals calibrate --mode=record --profile mine")).toMatch(/record mode/);
    expect(bash("node evals/src/cli.ts extraction --fixture x --mode record")).toBeDefined();
  });

  it("allows replay, dry runs and the scripted profile", () => {
    expect(bash("pnpm evals run --mode replay --suite fiction.boundary")).toBeUndefined();
    expect(bash("pnpm evals run")).toBeUndefined();
    expect(bash("pnpm evals run --mode record --profile scripted")).toBeUndefined();
    expect(bash("pnpm test tools/")).toBeUndefined();
  });

  it("refuses secrets and writes to instance data, and allows the example env file", () => {
    expect(edit("/repo/.env")).toBeDefined();
    expect(edit("/repo/.env.local")).toBeDefined();
    expect(edit("/repo/instance.key")).toBeDefined();
    expect(edit("/repo/lore-data/books/1.json")).toBeDefined();
    expect(edit("/repo/data/lore.sqlite")).toBeDefined();
    expect(decide({ tool_name: "Read", tool_input: { file_path: "/repo/.env" } })).toBeDefined();
    expect(edit("/repo/.env.example")).toBeUndefined();
    expect(edit("/repo/server/src/index.ts")).toBeUndefined();
  });

  it("lets instance data be read for debugging", () => {
    expect(decide({ tool_name: "Read", tool_input: { file_path: "/repo/lore-data/books/1.json" } })).toBeUndefined();
    expect(decide({ tool_name: "Read", tool_input: { file_path: "/repo/lore-data/lore.sqlite" } })).toBeUndefined();
  });
});

describe("after-edit hook SPDX check", () => {
  it("wants the header its directory's licence names", () => {
    expect(spdxProblem("engine/src/a.ts", "// SPDX-License-Identifier: MPL-2.0\n")).toBeUndefined();
    expect(spdxProblem("web/src/x.svelte", "<!-- SPDX-License-Identifier: AGPL-3.0-only -->")).toBeUndefined();
    expect(spdxProblem("engine/src/a.ts", "// SPDX-License-Identifier: AGPL-3.0-only\n")).toMatch(/MPL-2.0/);
    expect(spdxProblem("server/src/a.ts", "export const a = 1;\n")).toMatch(/no SPDX/);
  });

  it("ignores files that are not source", () => {
    expect(spdxProblem("spec/README.md", "# Spec")).toBeUndefined();
    expect(spdxProblem("web/node_modules/x/index.js", "")).toBeUndefined();
  });
});

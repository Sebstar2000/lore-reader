// SPDX-License-Identifier: AGPL-3.0-only
// Claude Code PostToolUse hook for Edit and Write: formats the file with the repository's Prettier (which honours
// .prettierignore), then checks that a source file starts with the SPDX header its directory needs (LICENSING.md).
// A missing or wrong header is reported back to Claude to fix; formatting failures are left to `pnpm lint`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const SOURCE = /\.(ts|js|mjs|cjs|svelte|swift)$/;
const LICENCE: Record<string, string> = {
  server: "AGPL-3.0-only",
  web: "AGPL-3.0-only",
  evals: "AGPL-3.0-only",
  tools: "AGPL-3.0-only",
  engine: "MPL-2.0",
  api: "MPL-2.0",
  apple: "MPL-2.0",
};

export function spdxProblem(relative: string, head: string): string | undefined {
  if (!SOURCE.test(relative) || relative.split("/").includes("node_modules")) return undefined;
  const want = LICENCE[relative.split("/")[0] ?? ""];
  const got = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/.exec(head)?.[1];
  if (!got)
    return `${relative} has no SPDX-License-Identifier comment in its first lines${want ? ` (want ${want})` : ""}.`;
  if (want && got !== want)
    return `${relative} declares ${got}, but files under ${relative.split("/")[0]}/ are ${want}.`;
  return undefined;
}

if (import.meta.main) {
  const input = JSON.parse(readFileSync(0, "utf8")) as { tool_input?: { file_path?: string } };
  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const file = input.tool_input?.file_path;
  if (file && existsSync(file)) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (!relative.startsWith("..")) {
      const prettier = path.join(root, "node_modules", ".bin", "prettier");
      if (existsSync(prettier)) {
        try {
          execFileSync(prettier, ["--write", "--ignore-unknown", "--log-level", "warn", file], {
            cwd: root,
            stdio: "ignore",
            timeout: 20_000,
          });
        } catch {
          // A syntax error or timeout: `pnpm lint` reports it with context.
        }
      }
      const problem = spdxProblem(relative, readFileSync(file, "utf8").split("\n", 3).join("\n"));
      if (problem)
        process.stdout.write(
          JSON.stringify({ decision: "block", reason: `${problem} Every source file starts with one (AGENTS.md).` }),
        );
    }
  }
}

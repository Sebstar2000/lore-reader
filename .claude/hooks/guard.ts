// SPDX-License-Identifier: AGPL-3.0-only
// Claude Code PreToolUse hook: turns two AGENTS.md rules into hard stops.
//  - No live AI calls: refuses eval runs in live or record mode, except the in-process `scripted` profile (QA-5).
//  - No secrets: refuses reading or writing env files and instance keys. Instance data (databases, lore-data/) may be
//    read for debugging but never written (C1, P5).
// Reads the hook event as JSON on stdin and prints a deny decision, or nothing to let the call through.
import { readFileSync } from "node:fs";
import path from "node:path";

interface HookInput {
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string; notebook_path?: string };
}

export function liveEvalReason(command: string): string | undefined {
  if (!/\bevals\b/.test(command) && !/evals\/src\/cli\.ts/.test(command)) return undefined;
  const mode = /--mode[=\s]+["']?(live|record)\b/.exec(command)?.[1];
  if (!mode) return undefined;
  if (/--profile[=\s]+["']?scripted\b/.test(command)) return undefined;
  return (
    `Eval ${mode} mode calls a real AI provider. Live runs are manual, capped and need the owner's approval ` +
    "(AGENTS.md). Use --mode replay, or --profile scripted to re-record the harness self-test."
  );
}

export function protectedPathReason(file: string, write: boolean): string | undefined {
  const base = path.basename(file);
  const parts = file.split(/[\\/]/);
  if ((base === ".env" || base.startsWith(".env.")) && base !== ".env.example")
    return `${base} may hold secrets. Agents never read or write keys.`;
  if (base === "instance.key") return "instance.key is an instance secret. Agents never read or write keys.";
  if (!write) return undefined;
  if (/\.(db|db-wal|db-shm|sqlite3?)$/.test(base))
    return `${base} is instance data and may hold book text or personal details (CONTENT-POLICY.md).`;
  if (parts.includes("lore-data"))
    return "lore-data/ is instance data and may hold book text or personal details (CONTENT-POLICY.md).";
  return undefined;
}

export function decide(input: HookInput): string | undefined {
  const t = input.tool_input ?? {};
  if (input.tool_name === "Bash" && t.command) return liveEvalReason(t.command);
  const file = t.file_path ?? t.notebook_path;
  return file ? protectedPathReason(file, input.tool_name !== "Read") : undefined;
}

if (import.meta.main) {
  const reason = decide(JSON.parse(readFileSync(0, "utf8")) as HookInput);
  if (reason)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
}

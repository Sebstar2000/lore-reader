// SPDX-License-Identifier: AGPL-3.0-only
// Shared helpers for the repository checks (licences, hygiene, links).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export interface Finding {
  check: string;
  where: string;
  message: string;
}

/** Repository root: the directory holding pnpm-workspace.yaml, found from this file. */
export const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

/** Tracked files (and untracked, not ignored ones, so a check sees new files before commit). */
export function listRepoFiles(cwd = repoRoot): string[] {
  const out = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd);
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

const binaryExtensions = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".epub",
  ".zip",
  ".gz",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp3",
  ".m4a",
  ".wav",
  ".db",
  ".sqlite",
]);

export function isProbablyText(file: string): boolean {
  return !binaryExtensions.has(path.extname(file).toLowerCase());
}

export function readText(file: string, cwd = repoRoot): string | undefined {
  try {
    const buf = readFileSync(path.join(cwd, file));
    if (buf.includes(0)) return undefined;
    return buf.toString("utf8");
  } catch {
    return undefined;
  }
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** Print findings and set the exit code. Returns true when clean. */
export function report(name: string, findings: Finding[]): boolean {
  if (findings.length === 0) {
    console.log(`${name}: ok`);
    return true;
  }
  for (const f of findings) console.error(`${f.where}: [${f.check}] ${f.message}`);
  console.error(`${name}: ${findings.length} problem(s)`);
  process.exitCode = 1;
  return false;
}

/** True when this module is the program being run (node tools/checks/x.ts). */
export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1];
  return entry !== undefined && path.resolve(entry) === path.resolve(new URL(metaUrl).pathname);
}

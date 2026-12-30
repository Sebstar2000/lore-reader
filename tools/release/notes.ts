// SPDX-License-Identifier: AGPL-3.0-only
// Print one version's section of CHANGELOG.md, for the GitHub release:  node tools/release/notes.ts 0.1.0
// It fails if the version is not a plain x.y.z, its section is missing or empty, the package.json files do
// not all carry it, or the README or setup guide installs another version.
import { readFileSync } from "node:fs";
import path from "node:path";
import { isMain, repoRoot } from "../checks/lib.ts";

const packages = ["server", "web", "engine", "api", "evals"];

export function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split("\n");
  const start = lines.findIndex((l) => l === `## ${version}` || l.startsWith(`## ${version} `));
  if (start < 0) throw new Error(`CHANGELOG.md has no "## ${version}" section`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  const notes = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  if (notes === "") throw new Error(`the CHANGELOG.md section for ${version} is empty`);
  return notes;
}

/** What disagrees with this version: packages, and the image tags the setup guide tells people to install. */
export function versionProblems(version: string, read: (file: string) => string): string[] {
  const problems: string[] = [];
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`"${version}" is not a version such as 0.1.0`);
  for (const p of packages) {
    const v = (JSON.parse(read(`${p}/package.json`)) as { version: string }).version;
    if (v !== version) problems.push(`${p}/package.json says ${v}, not ${version}`);
  }
  for (const doc of ["README.md", "server/docs/self-hosting.md"]) {
    const tags = [...read(doc).matchAll(/ghcr\.io\/sebstar2000\/lore-reader:([\w.-]+)/g)].map((m) => m[1]!);
    if (tags.length === 0) problems.push(`${doc} names no image to install`);
    for (const t of new Set(tags)) if (t !== version) problems.push(`${doc} installs ${t}, not ${version}`);
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const version = process.argv[2] ?? "";
  const read = (file: string): string => readFileSync(path.join(repoRoot, file), "utf8");
  try {
    const problems = versionProblems(version, read);
    if (problems.length > 0) throw new Error(problems.join("\n"));
    process.stdout.write(releaseNotes(read("CHANGELOG.md"), version) + "\n");
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}

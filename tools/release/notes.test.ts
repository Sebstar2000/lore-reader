// SPDX-License-Identifier: AGPL-3.0-only
// The release's version and notes: every package, the changelog and the setup guide agree.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../checks/lib.ts";
import { releaseNotes, versionProblems } from "./notes.ts";

const read = (file: string): string => readFileSync(path.join(repoRoot, file), "utf8");

describe("release notes", { tags: ["repo"] }, () => {
  it("takes one version's section", () => {
    const log = "# Changelog\n\n## 0.2.0 (2027-02-01)\n\nNew.\n\n### Known limits\n\nSome.\n\n## 0.1.0\n\nFirst.\n";
    expect(releaseNotes(log, "0.2.0")).toBe("New.\n\n### Known limits\n\nSome.");
    expect(releaseNotes(log, "0.1.0")).toBe("First.");
    expect(() => releaseNotes(log, "0.2")).toThrow(/no "## 0.2" section/);
  });

  it("finds a package or an image tag at another version", () => {
    const files = (file: string): string =>
      file.endsWith(".md")
        ? "docker pull ghcr.io/sebstar2000/lore-reader:0.1.0"
        : JSON.stringify({ version: file.startsWith("web") ? "0.1.0" : "0.2.0" });
    expect(versionProblems("0.2.0", files)).toEqual([
      "web/package.json says 0.1.0, not 0.2.0",
      "README.md installs 0.1.0, not 0.2.0",
      "server/docs/self-hosting.md installs 0.1.0, not 0.2.0",
    ]);
  });

  it("holds for this repository's own version", () => {
    const { version } = JSON.parse(read("server/package.json")) as { version: string };
    expect(versionProblems(version, read)).toEqual([]);
    expect(releaseNotes(read("CHANGELOG.md"), version)).not.toBe("");
  });
});

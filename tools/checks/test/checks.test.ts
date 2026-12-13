// SPDX-License-Identifier: AGPL-3.0-only
// Each repository gate must fail on a planted violation (M00 "Done when").
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkCommits,
  checkFixtures,
  checkPaths,
  type FixtureBook,
  type HygienePolicy,
  runHygiene,
  scanText,
  termHash,
} from "../hygiene.ts";
import {
  checkDeclaredLicences,
  checkDependencyLicences,
  checkMplBoundary,
  type LicencePolicy,
  spdxAllowed,
} from "../licences.ts";
import { checkLinks, headingAnchors } from "../links.ts";
import { applyRatchet } from "../ratchet.ts";

const SENTINEL = "Zorvex Quillathine"; // invented; stands in for a forbidden name in tests
const salt = "test-salt";
// Built at run time so this file contains no address the hygiene scan would flag.
const AT = "@";
const policy: HygienePolicy = {
  salt,
  forbidden: [termHash(salt, SENTINEL)],
  restricted: [{ hash: termHash(salt, "Pellowmar"), allowedIn: ["LICENSING.md"] }],
  allowedEmails: ["^noreply@anthropic\\.com$", "@example\\.com$"],
  knownDebt: [],
};

describe("hygiene: forbidden names", { tags: ["repo"] }, () => {
  it("finds a planted name, across case, punctuation and line breaks", () => {
    expect(scanText(policy, "a.md", `ok\nthe ZORVEX\nquillathine story`, "a.md")).toHaveLength(1);
    expect(scanText(policy, "a.md", "Zorvex-Quillathine's", "a.md")).toHaveLength(1);
  });
  it("ignores text without it", () => {
    expect(scanText(policy, "a.md", "Zorvex alone, Quillathine alone", "a.md")).toHaveLength(0);
  });
  it("allows restricted names only in their files", () => {
    expect(scanText(policy, "LICENSING.md", "Pellowmar", "LICENSING.md")).toHaveLength(0);
    expect(scanText(policy, "README.md", "Pellowmar", "README.md")).toHaveLength(1);
  });
  it("flags email addresses not on the allow list", () => {
    expect(scanText(policy, "a.md", `write to someone${AT}personal-mail.net`, "a.md")).toHaveLength(1);
    expect(scanText(policy, "a.md", "noreply@anthropic.com and x@example.com", "a.md")).toHaveLength(0);
  });
  it("flags commit messages and non-noreply author emails", () => {
    const found = checkCommits(policy, [
      {
        sha: "a".repeat(40),
        authorEmail: `me${AT}home.net`,
        committerEmail: "noreply@anthropic.com",
        message: `add ${SENTINEL}`,
      },
    ]);
    expect(found.map((f) => f.check).sort()).toEqual(["commit-email", "forbidden-term"]);
  });
});

describe("hygiene: forbidden paths", { tags: ["repo"] }, () => {
  it("rejects databases, env files, keys and instance data", () => {
    const bad = [
      "lore.db",
      "x/.env",
      ".env.local",
      "server/instance.key",
      "data/books/a",
      "evals/runs/r1.json",
      "local-corpus/a.txt",
      "k.pem",
    ];
    expect(new Set(checkPaths(bad).map((f) => f.where)).size).toBe(bad.length);
    expect(checkPaths([".env.example", "server/src/db.ts", "spec/README.md"])).toHaveLength(0);
  });
});

describe("hygiene: fixture provenance (C2)", { tags: ["repo"] }, () => {
  const book: FixtureBook = {
    id: "sample",
    title: "A Sample",
    contributors: [{ name: "An Author", role: "author", died: 1890 }],
    firstPublished: 1886,
    edition: "first",
    source: "a source",
    sourceId: "1",
    sourceRevision: "abc",
    retrieved: "2026-12-13",
    treatment: "stripped",
    removed: ["header"],
  };
  const files = ["fixtures/books/sample/text.txt"];
  it("accepts a valid entry", () => {
    expect(checkFixtures({ books: [book], synthetic: [] }, files, () => "text")).toEqual([]);
  });
  it("fails a translator who died too late", () => {
    const late = {
      ...book,
      contributors: [...book.contributors, { name: "T", role: "translator" as const, died: 1946 }],
    };
    expect(checkFixtures({ books: [late], synthetic: [] }, files, () => "text")).toHaveLength(1);
  });
  it("fails a late first publication", () => {
    expect(checkFixtures({ books: [{ ...book, firstPublished: 1931 }], synthetic: [] }, files, () => "")).toHaveLength(
      1,
    );
  });
  it("fails a fixture file with no manifest entry", () => {
    expect(checkFixtures({ books: [], synthetic: [] }, ["fixtures/books/other/a.txt"], () => "")).toHaveLength(1);
  });
  it("fails a partly stripped file", () => {
    expect(
      checkFixtures({ books: [book], synthetic: [] }, files, () => "End of the Project Gutenberg EBook"),
    ).toHaveLength(1);
  });
});

describe("ratchet (QA-44)", { tags: ["repo"] }, () => {
  const f = { check: "x", key: "k1", where: "w", message: "m" };
  it("hides known debt, fails new violations and stale entries", () => {
    expect(applyRatchet("x", [f], [{ key: "k1", reason: "r" }])).toEqual([]);
    expect(applyRatchet("x", [f], [])).toHaveLength(1);
    expect(applyRatchet("x", [], [{ key: "k1", reason: "r" }])).toHaveLength(1);
  });
});

const licencePolicy: LicencePolicy = {
  allowed: ["MIT", "Apache-2.0", "BSD-3-Clause"],
  dataOnly: ["CC-BY-4.0"],
  dataOnlyPackages: ["some-data"],
  exceptions: [{ name: "odd-dev-tool", licence: "Python-2.0", devOnly: true, reason: "test" }],
  manualReview: [],
  directories: { server: "AGPL-3.0-only", engine: "MPL-2.0" },
};

describe("licences", { tags: ["repo"] }, () => {
  it("evaluates SPDX expressions", () => {
    const ok = (id: string) => id === "MIT";
    expect(spdxAllowed("(MIT OR GPL-3.0-only)", ok)).toBe(true);
    expect(spdxAllowed("MIT AND GPL-3.0-only", ok)).toBe(false);
  });
  it("fails a planted GPL dependency", () => {
    const found = checkDependencyLicences(
      licencePolicy,
      [
        { name: "copyleft-lib", version: "1.0.0", licence: "GPL-3.0-only" },
        { name: "odd-dev-tool", version: "1", licence: "Python-2.0" },
      ],
      new Set(),
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.where).toBe("copyleft-lib@1.0.0");
  });
  it("allows data-only licences only for listed packages", () => {
    const pkgs = [
      { name: "some-data", version: "1", licence: "CC-BY-4.0" },
      { name: "some-code", version: "1", licence: "CC-BY-4.0" },
      { name: "odd-dev-tool", version: "1", licence: "Python-2.0" },
    ];
    expect(checkDependencyLicences(licencePolicy, pkgs, new Set()).map((f) => f.where)).toEqual(["some-code@1"]);
  });
  it("fails a dev-only exception that reaches production, and a stale exception", () => {
    const pkgs = [{ name: "odd-dev-tool", version: "1", licence: "Python-2.0" }];
    expect(checkDependencyLicences(licencePolicy, pkgs, new Set(["odd-dev-tool"]))).toHaveLength(1);
    expect(checkDependencyLicences(licencePolicy, [], new Set())).toHaveLength(1);
  });
  it("fails MPL code that imports AGPL code, and a wrong declared licence", () => {
    const root = mkdtempSync(path.join(tmpdir(), "lore-licence-"));
    mkdirSync(path.join(root, "server"));
    mkdirSync(path.join(root, "engine/src"), { recursive: true });
    writeFileSync(
      path.join(root, "server/package.json"),
      JSON.stringify({ name: "@lore/server", license: "AGPL-3.0-only" }),
    );
    writeFileSync(
      path.join(root, "engine/package.json"),
      JSON.stringify({ name: "@lore/engine", license: "MIT", dependencies: { "@lore/server": "workspace:*" } }),
    );
    writeFileSync(path.join(root, "engine/src/a.ts"), `import { x } from "../../server/src/x.ts";\n`);
    const boundary = checkMplBoundary(root, licencePolicy);
    expect(boundary.map((f) => f.where).sort()).toEqual(["engine/package.json", "engine/src/a.ts"]);
    expect(checkDeclaredLicences(root, licencePolicy)).toHaveLength(1);
  });
});

describe("links", { tags: ["repo"] }, () => {
  const files = ["README.md", "docs/Guide.md", "docs/img.png"];
  const content: Record<string, string> = {
    "README.md":
      "[ok](docs/Guide.md) [anchor](docs/Guide.md#set-up-the-server) [web](https://example.com) [dir](docs/)",
    "docs/Guide.md": "# Guide\n\n## Set up the server\n\n![img](img.png)\n```\n[not a link](missing.md)\n```\n",
  };
  it("passes valid links", () => {
    expect(checkLinks(files, (f) => content[f])).toEqual([]);
  });
  it("fails a planted broken link, a wrong case and a missing anchor", () => {
    const bad: Record<string, string> = {
      ...content,
      "README.md": "[a](docs/missing.md) [b](docs/guide.md) [c](docs/Guide.md#nope)",
    };
    expect(checkLinks(files, (f) => bad[f])).toHaveLength(3);
  });
  it("slugs headings like GitHub", () => {
    expect([...headingAnchors("# A `code` title: (x)\n# Dup\n# Dup")]).toEqual(["a-code-title-x", "dup", "dup-1"]);
  });
});

describe("hygiene end to end on a planted repository", { tags: ["repo"] }, () => {
  it("fails when a forbidden name is committed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "lore-hygiene-"));
    const run = (...a: string[]) => execFileSync("git", a, { cwd: root });
    run("init", "-q");
    run("config", "user.email", "noreply@anthropic.com");
    run("config", "user.name", "Test");
    mkdirSync(path.join(root, "tools/checks"), { recursive: true });
    mkdirSync(path.join(root, "fixtures"));
    writeFileSync(path.join(root, "tools/checks/hygiene-policy.json"), JSON.stringify(policy));
    writeFileSync(path.join(root, "fixtures/manifest.json"), JSON.stringify({ books: [], synthetic: [] }));
    writeFileSync(path.join(root, "notes.md"), "clean\n");
    run("add", ".");
    run("commit", "-qm", "clean start");
    expect(runHygiene(root)).toEqual([]);
    writeFileSync(path.join(root, "notes.md"), `about ${SENTINEL}\n`);
    expect(runHygiene(root).map((f) => f.check)).toEqual(["forbidden-term"]);
  });
});

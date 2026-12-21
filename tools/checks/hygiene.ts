// SPDX-License-Identifier: AGPL-3.0-only
// Copyright and personal-data hygiene (C1, C2, C5, QA-9, QA-42).
//
// Checks every tracked file and every commit reachable from HEAD for:
//  - forbidden names and titles from copyrighted books, stored only as salted hashes so that
//    the list itself names nothing;
//  - restricted terms (the copyright holder's name) outside the files allowed to carry them;
//  - email addresses that are not on the allow list (files, commit messages, author and
//    committer addresses);
//  - files that must never be committed (databases, env files, keys, instance data,
//    local-corpus and eval run output);
//  - fixture provenance: every fixture book has a manifest entry that passes the C2 dates,
//    and stripped files carry no source boilerplate or trademarks.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type Finding,
  git,
  isMain,
  isProbablyText,
  listRepoFiles,
  readJson,
  readText,
  repoRoot,
  report,
} from "./lib.ts";
import { applyRatchet, type DebtEntry, type KeyedFinding } from "./ratchet.ts";

export interface HygienePolicy {
  salt: string;
  /** Hashes of terms that may appear nowhere. */
  forbidden: string[];
  /** Hashes of terms allowed only in the listed files. */
  restricted: { hash: string; allowedIn: string[] }[];
  /** Regular expressions (case-insensitive) for email addresses that may appear. */
  allowedEmails: string[];
  /** Known debt (QA-44), keyed by finding key. */
  knownDebt: DebtEntry[];
}

export interface FixtureContributor {
  name: string;
  role: "author" | "translator" | "editor" | "illustrator" | "compiler";
  died: number;
}

export interface FixtureBook {
  id: string;
  title: string;
  contributors: FixtureContributor[];
  firstPublished: number;
  edition: string;
  source: string;
  sourceId: string;
  /** Pinned source version: a commit for source repositories, a SHA-256 for downloaded files. */
  sourceRevision: string;
  retrieved: string;
  /** "stripped": source boilerplate and trademarks fully removed; "unchanged": kept with its licence. */
  treatment: "stripped" | "unchanged";
  removed: string[];
}

export interface FixtureManifest {
  books: FixtureBook[];
  synthetic: { id: string; description: string; licence: "CC0-1.0" }[];
}

/** C2: every contributor died before this year, and first publication was before the next. */
export const C2_DIED_BEFORE = 1926;
export const C2_PUBLISHED_BEFORE = 1930;

export function normaliseWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[‘’']s\b/g, "")
    .replace(/[‘’']/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function termHash(salt: string, term: string): string {
  const normal = normaliseWords(term).join(" ");
  return createHash("sha256").update(`${salt}:${normal}`).digest("hex").slice(0, 24);
}

/** Hashes of every 1- to 4-word sequence in the text, with the first line each occurs on. */
export function ngramHashes(salt: string, text: string, maxN = 4): Map<string, number> {
  const out = new Map<string, number>();
  const lines = text.split("\n");
  // Join across line breaks so a name split over two lines is still found.
  const words: { w: string; line: number }[] = [];
  lines.forEach((l, i) => {
    for (const w of normaliseWords(l)) words.push({ w, line: i + 1 });
  });
  for (let i = 0; i < words.length; i++) {
    let gram = "";
    for (let n = 0; n < maxN && i + n < words.length; n++) {
      gram = n === 0 ? words[i]!.w : `${gram} ${words[i + n]!.w}`;
      const h = createHash("sha256").update(`${salt}:${gram}`).digest("hex").slice(0, 24);
      if (!out.has(h)) out.set(h, words[i]!.line);
    }
  }
  return out;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

export function scanText(policy: HygienePolicy, where: string, text: string, file: string | undefined): KeyedFinding[] {
  const out: KeyedFinding[] = [];
  const grams = ngramHashes(policy.salt, text);
  for (const h of policy.forbidden) {
    const line = grams.get(h);
    if (line !== undefined) {
      out.push({
        check: "forbidden-term",
        key: `forbidden-term:${where}:${h}`,
        where: `${where}:${line}`,
        message: `contains a forbidden title or name (hash ${h}); see CONTENT-POLICY.md`,
      });
    }
  }
  for (const r of policy.restricted) {
    const line = grams.get(r.hash);
    if (line !== undefined && (file === undefined || !r.allowedIn.includes(file))) {
      out.push({
        check: "restricted-term",
        key: `restricted-term:${where}:${r.hash}`,
        where: `${where}:${line}`,
        message: `contains a personal name allowed only in ${r.allowedIn.join(", ") || "no file"}`,
      });
    }
  }
  const allowed = policy.allowedEmails.map((p) => new RegExp(p, "i"));
  text.split("\n").forEach((l, i) => {
    for (const m of l.matchAll(EMAIL)) {
      if (!allowed.some((re) => re.test(m[0]))) {
        out.push({
          check: "email",
          key: `email:${where}:${m[0].toLowerCase()}`,
          where: `${where}:${i + 1}`,
          message: `contains an email address that is not on the allow list`,
        });
      }
    }
  });
  return out;
}

const forbiddenPaths: { re: RegExp; why: string }[] = [
  { re: /(^|\/)\.env(\.(?!example$)[^/]*)?$/, why: "environment files hold secrets" },
  { re: /\.(db|sqlite|sqlite3)(-wal|-shm|-journal)?$/i, why: "databases are instance data" },
  { re: /\.(pem|key|p12|pfx)$/i, why: "private keys are secrets" },
  {
    re: /(^|\/)(instance\.key|lore-data|local-corpus)(\/|$)/,
    why: "instance data and local corpora stay outside the repository",
  },
  { re: /^data\//, why: "instance data directory" },
  { re: /^evals\/runs\//, why: "eval run output is never committed" },
];

export function checkPaths(files: string[]): KeyedFinding[] {
  const out: KeyedFinding[] = [];
  for (const f of files) {
    for (const p of forbiddenPaths) {
      if (p.re.test(f)) {
        out.push({
          check: "forbidden-path",
          key: `forbidden-path:${f}`,
          where: f,
          message: `must not be committed: ${p.why}`,
        });
      }
    }
  }
  return out;
}

/** Source names that must not remain in a stripped fixture (C2). */
export const SOURCE_MARKS = [/gutenberg/i, /standard\s*ebooks/i];

const fixtureMeta = new Set(["fixtures/manifest.json", "fixtures/README.md", "fixtures/LICENSE"]);

export function checkFixtures(
  manifest: FixtureManifest,
  files: string[],
  read: (f: string) => string | undefined,
): KeyedFinding[] {
  const out: KeyedFinding[] = [];
  const add = (where: string, message: string) =>
    out.push({ check: "fixtures", key: `fixtures:${where}:${message}`, where, message });
  const ids = new Set<string>();
  for (const b of manifest.books) {
    const where = `fixtures/manifest.json#${b.id}`;
    if (ids.has(b.id)) add(where, "duplicate fixture id");
    ids.add(b.id);
    for (const field of ["title", "edition", "source", "sourceId", "sourceRevision", "retrieved"] as const) {
      if (typeof b[field] !== "string" || b[field].trim() === "") add(where, `missing ${field}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.retrieved ?? "")) add(where, "retrieved must be a YYYY-MM-DD date");
    if (!Array.isArray(b.contributors) || !b.contributors.some((c) => c.role === "author" || c.role === "compiler")) {
      add(where, "needs at least one author or compiler");
    }
    for (const c of b.contributors ?? []) {
      if (!Number.isInteger(c.died)) add(where, `contributor ${c.role} has no death year`);
      else if (c.died >= C2_DIED_BEFORE) add(where, `a ${c.role} died in ${c.died}; C2 needs before ${C2_DIED_BEFORE}`);
    }
    if (!Number.isInteger(b.firstPublished) || b.firstPublished >= C2_PUBLISHED_BEFORE) {
      add(where, `first published ${b.firstPublished}; C2 needs before ${C2_PUBLISHED_BEFORE}`);
    }
    if (b.treatment !== "stripped" && b.treatment !== "unchanged")
      add(where, "treatment must be stripped or unchanged");
    if (b.treatment === "stripped" && (!Array.isArray(b.removed) || b.removed.length === 0))
      add(where, "a stripped fixture records what was removed");
    if (!files.some((f) => f.startsWith(`fixtures/books/${b.id}/`)))
      add(where, "has no files under fixtures/books/<id>/");
  }
  const synthIds = new Set(manifest.synthetic.map((s) => s.id));
  for (const s of manifest.synthetic) {
    if (s.licence !== "CC0-1.0") add(`fixtures/manifest.json#${s.id}`, "synthetic fixtures are CC0-1.0");
  }
  for (const f of files) {
    if (!f.startsWith("fixtures/") || fixtureMeta.has(f)) continue;
    const m = /^fixtures\/(books|synthetic)\/([^/]+)\//.exec(f);
    if (!m) {
      add(f, "fixture files live under fixtures/books/<id>/ or fixtures/synthetic/<id>/");
      continue;
    }
    const [, kind, id] = m;
    const known = kind === "books" ? ids.has(id!) : synthIds.has(id!);
    if (!known) add(f, `no manifest entry for ${kind}/${id}`);
    const book = manifest.books.find((b) => b.id === id);
    if (kind === "books" && book?.treatment === "stripped") {
      const text = read(f);
      // A semantic-vocabulary namespace URL is markup, not branding, and may stay.
      const scrubbed = text?.replace(/https:\/\/standardebooks\.org\/vocab\/1\.0/g, "");
      if (scrubbed !== undefined && SOURCE_MARKS.some((re) => re.test(scrubbed))) {
        add(f, "stripped fixture still names its source; strip fully or keep unchanged");
      }
    }
  }
  return out;
}

export interface CommitInfo {
  sha: string;
  authorEmail: string;
  committerEmail: string;
  message: string;
}

/**
 * Commits in the checked-out history only. Other branches are checked by their own pull requests; scanning
 * every fetched ref would fail every pull request over one unmerged branch.
 */
export function readCommits(cwd = repoRoot): CommitInfo[] {
  const raw = git(["log", "HEAD", "--format=%H%x1f%ae%x1f%ce%x1f%B%x1e"], cwd);
  return raw
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter((r) => r.trim() !== "")
    .map((r) => {
      const [sha = "", authorEmail = "", committerEmail = "", message = ""] = r.split("\x1f");
      return { sha, authorEmail, committerEmail, message };
    });
}

export function checkCommits(policy: HygienePolicy, commits: CommitInfo[]): KeyedFinding[] {
  const out: KeyedFinding[] = [];
  const allowed = policy.allowedEmails.map((p) => new RegExp(p, "i"));
  for (const c of commits) {
    const short = c.sha.slice(0, 12);
    out.push(...scanText(policy, `commit ${short} message`, c.message, undefined));
    for (const [who, email] of [
      ["author", c.authorEmail],
      ["committer", c.committerEmail],
    ] as const) {
      if (email && !allowed.some((re) => re.test(email))) {
        out.push({
          check: "commit-email",
          key: `commit-email:${c.sha}:${who}`,
          where: `commit ${short}`,
          message: `${who} email is not a no-reply address; turn on GitHub's "Keep my email addresses private"`,
        });
      }
    }
  }
  return out;
}

export function runHygiene(cwd = repoRoot, policyFile = path.join(cwd, "tools/checks/hygiene-policy.json")): Finding[] {
  const policy = readJson<HygienePolicy>(policyFile);
  const files = listRepoFiles(cwd);
  const found: KeyedFinding[] = [];
  found.push(...checkPaths(files));
  for (const f of files) {
    if (!isProbablyText(f)) continue;
    const text = readText(f, cwd);
    if (text !== undefined) found.push(...scanText(policy, f, text, f));
  }
  const manifestPath = path.join(cwd, "fixtures/manifest.json");
  if (existsSync(manifestPath)) {
    found.push(...checkFixtures(readJson<FixtureManifest>(manifestPath), files, (f) => readText(f, cwd)));
  } else {
    found.push({
      check: "fixtures",
      key: "fixtures:missing-manifest",
      where: "fixtures/manifest.json",
      message: "missing",
    });
  }
  found.push(...checkCommits(policy, readCommits(cwd)));
  return applyRatchet("hygiene", found, policy.knownDebt);
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === "--hash") {
    // Print the hash of a term to add to the policy, without writing the term anywhere.
    const policy = readJson<HygienePolicy>(path.join(repoRoot, "tools/checks/hygiene-policy.json"));
    for (const term of process.argv.slice(3)) console.log(termHash(policy.salt, term));
  } else {
    report("hygiene", runHygiene());
  }
}

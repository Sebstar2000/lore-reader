// SPDX-License-Identifier: AGPL-3.0-only
// The static check for one read path (B3, BND-10, BND-20): a reader-facing module may not import the
// unbounded access module or the boundary computation, call the unbounded passage search, run a
// whole-text match other than `screenQuote`, or query knowledge tables directly. It runs as a test
// (static.test.ts), so an unbounded read in a reader-facing module fails the build.
//
// Reader-facing modules: routes, notebook, and the areas later milestones add (conversation, explorer,
// recaps, audio "ask", export). Reading the book itself (the section route, annotation anchors) uses
// canonical text by design: a reader may page anywhere (D-ENG-5); it is not book knowledge for a model.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const readerFacingDirs = [
  "routes",
  "notebook",
  "context",
  "conversation",
  "explorer",
  "recaps",
  "audio",
  "export",
];

const knowledgeTables = [
  "passages",
  "passage_vectors",
  "term_index",
  "term_index_builds",
  "term_contributions",
  "reveal_pairs",
  "entities",
  "aliases",
  "facts",
  "snapshots",
  "same_as_links",
];

export interface Finding {
  file: string;
  line: number;
  rule: "unbounded-import" | "unbounded-call" | "knowledge-sql";
  text: string;
}

const rules: { rule: Finding["rule"]; re: RegExp }[] = [
  // The unbounded module and the boundary computation (only the service may mint a Boundary).
  { rule: "unbounded-import", re: /from\s+["'][^"']*boundary\/(unbounded|core)(\.ts)?["']/ },
  { rule: "unbounded-import", re: /import\(\s*["'][^"']*boundary\/(unbounded|core)(\.ts)?["']\s*\)/ },
  // The unbounded passage search, and whole-text matches other than screenQuote (BND-17a).
  { rule: "unbounded-call", re: /\b(searchUnbounded|findQuote|versionText|computeBoundary)\s*\(/ },
  // Direct reads of knowledge tables.
  {
    rule: "knowledge-sql",
    re: new RegExp(`\\b(FROM|JOIN|INTO|UPDATE|TABLE)\\s+(${knowledgeTables.join("|")})\\b`, "i"),
  },
];

/** Findings in one source text. */
export function check(file: string, source: string): Finding[] {
  const out: Finding[] = [];
  source.split("\n").forEach((text, i) => {
    for (const r of rules) if (r.re.test(text)) out.push({ file, line: i + 1, rule: r.rule, text: text.trim() });
  });
  return out;
}

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else if (/\.(ts|js|svelte)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** Findings in every reader-facing module under a server `src` directory. */
export function checkTree(srcDir: string): Finding[] {
  const out: Finding[] = [];
  for (const d of readerFacingDirs) {
    const dir = path.join(srcDir, d);
    let files: string[];
    try {
      files = walk(dir);
    } catch {
      continue;
    }
    for (const f of files) out.push(...check(path.relative(srcDir, f), readFileSync(f, "utf8")));
  }
  return out;
}

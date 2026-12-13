// SPDX-License-Identifier: AGPL-3.0-only
// Docs link check (QA-42): every relative link in a Markdown file resolves, case-sensitively,
// to a tracked file or directory, and every #anchor into a Markdown file names a heading.
import path from "node:path";
import { type Finding, isMain, listRepoFiles, readText, repoRoot, report } from "./lib.ts";

/** GitHub's heading slug: lower case, punctuation removed, spaces to hyphens. */
export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*~]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

export function headingAnchors(markdown: string): Set<string> {
  const out = new Set<string>();
  const counts = new Map<string, number>();
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      fence = fence === undefined ? f[1] : fence === f[1] ? undefined : fence;
      continue;
    }
    if (fence) continue;
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!h) continue;
    // Link text counts toward the slug; the URL does not.
    const text = h[1]!.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
    const base = slugify(text);
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  for (const m of markdown.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) out.add(m[1]!);
  return out;
}

export interface Link {
  target: string;
  line: number;
}

export function extractLinks(markdown: string): Link[] {
  const out: Link[] = [];
  let fence: string | undefined;
  markdown.split("\n").forEach((raw, i) => {
    const f = /^\s*(```|~~~)/.exec(raw);
    if (f) {
      fence = fence === undefined ? f[1] : fence === f[1] ? undefined : fence;
      return;
    }
    if (fence) return;
    const line = raw.replace(/`[^`]*`/g, "");
    for (const m of line.matchAll(/!?\[(?:[^\]]|\][^(])*?\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      out.push({ target: m[1]!, line: i + 1 });
    }
    const ref = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(\s|$)/.exec(line);
    if (ref) out.push({ target: ref[1]!, line: i + 1 });
  });
  return out;
}

export function checkLinks(files: string[], read: (f: string) => string | undefined): Finding[] {
  const fileSet = new Set(files);
  const dirSet = new Set<string>();
  for (const f of files) {
    let d = path.posix.dirname(f);
    while (d !== "." && !dirSet.has(d)) {
      dirSet.add(d);
      d = path.posix.dirname(d);
    }
  }
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (f: string) => {
    let a = anchorCache.get(f);
    if (!a) {
      a = headingAnchors(read(f) ?? "");
      anchorCache.set(f, a);
    }
    return a;
  };
  const out: Finding[] = [];
  for (const file of files.filter((f) => f.endsWith(".md"))) {
    const text = read(file);
    if (text === undefined) continue;
    for (const link of extractLinks(text)) {
      const where = `${file}:${link.line}`;
      const t = link.target;
      if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//")) continue; // external or mailto
      if (t.startsWith("#project-settings") || t.startsWith("#cmsg_")) continue;
      const [rawPath = "", anchor] = t.split("#", 2);
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        out.push({ check: "links", where, message: `malformed link ${t}` });
        continue;
      }
      const resolved =
        decoded === ""
          ? file
          : decoded.startsWith("/")
            ? decoded.slice(1)
            : path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded));
      const clean = resolved.replace(/\/$/, "");
      if (clean.startsWith("..")) {
        out.push({ check: "links", where, message: `link ${t} leaves the repository` });
        continue;
      }
      if (!fileSet.has(clean) && !dirSet.has(clean) && clean !== ".") {
        out.push({ check: "links", where, message: `link target ${t} does not exist (paths are case-sensitive)` });
        continue;
      }
      if (anchor && clean.endsWith(".md") && fileSet.has(clean) && !anchorsOf(clean).has(anchor.toLowerCase())) {
        out.push({ check: "links", where, message: `anchor #${anchor} not found in ${clean}` });
      }
    }
  }
  return out;
}

if (isMain(import.meta.url)) {
  report(
    "links",
    checkLinks(listRepoFiles(), (f) => readText(f, repoRoot)),
  );
}

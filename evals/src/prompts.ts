// SPDX-License-Identifier: AGPL-3.0-only
// Prompt templates as data (CONV-D5, QA-40a). Templates are Markdown files under evals/prompts/ with
// {{name}} placeholders. They are read from disk on every use, so the tuning tool picks up an edit
// without a restart. M14 moves the persona templates the server uses into the same shape.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { dirs, repoTree, type EvalTree } from "./paths.ts";

export interface Rendered {
  text: string;
  /** Each template used and a short hash of its source, for snapshots and reports. */
  templates: { name: string; sha: string }[];
}

/** Where templates come from: a local corpus may override any template; the repository's are the default. */
function templateFile(name: string, tree: EvalTree): string {
  const own = path.join(dirs(tree).prompts, `${name}.md`);
  if (existsSync(own)) return own;
  return path.join(dirs(repoTree).prompts, `${name}.md`);
}

export function hasTemplate(name: string, tree: EvalTree = repoTree): boolean {
  return existsSync(templateFile(name, tree));
}

export function render(name: string, vars: Record<string, string>, tree: EvalTree = repoTree): Rendered {
  const file = templateFile(name, tree);
  const source = readFileSync(file, "utf8").replace(/^<!--[\s\S]*?-->\s*/, "");
  const text = source
    .replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
      const v = vars[k];
      if (v === undefined) throw new Error(`template ${name} uses {{${k}}}, which is not provided`);
      return v;
    })
    .trim();
  return { text, templates: [{ name, sha: createHash("sha256").update(source).digest("hex").slice(0, 12) }] };
}

export function join(parts: Rendered[], sep = "\n\n"): Rendered {
  return { text: parts.map((p) => p.text).join(sep), templates: parts.flatMap((p) => p.templates) };
}

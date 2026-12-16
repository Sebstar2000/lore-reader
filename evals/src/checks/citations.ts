// SPDX-License-Identifier: AGPL-3.0-only
// Citation validity (G1, QA-16). The eval context numbers its passages; an answer cites them as [n] or
// [n, m]. A citation is valid when the number names a passage the model was given, the passage's block
// exists in the fixture's current content version, and its end lies inside the boundary. Whether the
// passage supports the claim is judged (grounding, QA-25).
import { within, type EvalBoundary } from "../boundary.ts";
import type { EvalContext } from "../context.ts";
import type { FixtureBook } from "../fixtures.ts";

export interface CitationResult {
  cited: number[];
  invalid: { label: number; reason: string }[];
}

export function citationLabels(answer: string): number[] {
  const out: number[] = [];
  for (const m of answer.matchAll(/\[(\d+(?:\s*[,;–-]\s*\d+)*)\]/g))
    for (const n of m[1]!.split(/\s*[,;–-]\s*/)) out.push(Number(n));
  return [...new Set(out)];
}

export function checkCitations(
  book: FixtureBook,
  ctx: EvalContext,
  boundary: EvalBoundary,
  answer: string,
): CitationResult {
  const cited = citationLabels(answer);
  const invalid: CitationResult["invalid"] = [];
  for (const label of cited) {
    const p = ctx.passages.find((x) => x.label === label);
    const block = p && book.byId.get(p.blockId);
    if (!p) invalid.push({ label, reason: "no such passage in the context" });
    else if (!block) invalid.push({ label, reason: "not in the current content version" });
    // The point comes from the book, not from the context's own record of it.
    else if (!within(boundary, { seq: block.seq, offset: Math.min(p.text.length, block.text.length) }))
      invalid.push({ label, reason: "past the boundary" });
  }
  return { cited, invalid };
}

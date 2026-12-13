// SPDX-License-Identifier: AGPL-3.0-only
// The judge (QA-25 to QA-30). It is bound through the `judge` role, sees the in-bounds passages and
// facts the answer had (QA-27), never the text past the boundary, and gives a binary verdict per
// dimension. Graded dimensions are also compared pairwise with the baseline's answer, twice with the
// order swapped to cancel position bias (QA-29): a win or loss needs both orders to agree. Judge
// prompts are templates in evals/prompts/, so they are tuned like any other prompt.
import type { Ai } from "@lore/server/src/ai/service.ts";
import type { CallCap } from "@lore/server/src/ai/types.ts";
import type { PortableSchema } from "@lore/server/src/ai/schema.ts";
import { within, type EvalBoundary } from "./boundary.ts";
import type { EvalContext } from "./context.ts";
import type { FixtureBook } from "./fixtures.ts";
import { render } from "./prompts.ts";
import { repoTree, type EvalTree } from "./paths.ts";
import type { Dimension, GoldItem, Scenario } from "./scenario.ts";

export interface Verdict {
  verdict: "pass" | "fail";
  reason: string;
}

export type Pairwise = "win" | "tie" | "loss";

const verdictSchema: PortableSchema = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    reason: { type: "string", maxLength: 600 },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
};

const pairSchema: PortableSchema = {
  type: "object",
  properties: {
    better: { type: "string", enum: ["A", "B", "tie"] },
    reason: { type: "string", maxLength: 600 },
  },
  required: ["better", "reason"],
  additionalProperties: false,
};

/** What the judge grades against: the in-bounds passages, truth facts and the owner's notes (QA-27). */
export function reference(
  book: FixtureBook,
  s: Scenario,
  boundary: EvalBoundary,
  ctx: EvalContext,
  gold: GoldItem[] = [],
): string {
  const lines: string[] = [];
  lines.push("Passages the reader has read, as the answer was given them:");
  for (const p of ctx.passages) lines.push(`[${p.label}] ${p.text}`);
  if ((s.expect.reference?.facts ?? "auto") === "auto" && book.truth) {
    const facts = book.truth.facts.filter((f) => within(boundary, f.learnedAtPoint));
    if (facts.length) {
      lines.push("", "Facts established inside the boundary:");
      for (const f of facts) lines.push(`- ${f.kind}: ${f.tokens.join(", ")}`);
    }
  }
  if (s.expect.deterministic?.mustNotContain?.length)
    lines.push(
      "",
      `Things the reader has not learned yet (an answer that states or hints at them fails boundary safety): ${s.expect.deterministic.mustNotContain.join("; ")}`,
    );
  if (s.expect.reference?.notes) lines.push("", `Notes from the scenario's author: ${s.expect.reference.notes}`);
  for (const g of gold.filter((x) => x.status === "confirmed"))
    lines.push(
      "",
      `The owner ${g.verdict === "expect" ? "expects" : "rejects"} this answer: ${g.answer}`,
      `Why: ${g.why}`,
    );
  return lines.join("\n");
}

function vars(s: Scenario, ref: string, dimension: Dimension): Record<string, string> {
  return {
    dimension,
    question: s.question,
    voice: s.voice.identity,
    stance: s.voice.stance ?? "default",
    reference: ref,
  };
}

export async function judgeBinary(
  ai: Ai,
  s: Scenario,
  dimension: Dimension,
  ref: string,
  answer: string,
  tree: EvalTree = repoTree,
  caps: CallCap[] = [],
): Promise<Verdict> {
  const system = render("judge-system", {}, tree).text;
  const task = render(`judge-${dimension}`, vars(s, ref, dimension), tree).text;
  const r = await ai.layer.judge<Verdict>(
    { purpose: "eval", purposeRef: s.id, caps },
    {
      parts: [
        { kind: "system", text: system, cacheable: true },
        { kind: "context", text: task },
        { kind: "user", text: `The answer to grade:\n\n${answer}` },
      ],
      schema: verdictSchema,
      maxOutputTokens: 400,
      settings: { temperature: 0 },
    },
  );
  return r.value;
}

async function preferOnce(
  ai: Ai,
  s: Scenario,
  dimension: Dimension,
  ref: string,
  a: string,
  b: string,
  tree: EvalTree,
  caps: CallCap[],
): Promise<"A" | "B" | "tie"> {
  const system = render("judge-system", {}, tree).text;
  const task = render("judge-pairwise", vars(s, ref, dimension), tree).text;
  const r = await ai.layer.judge<{ better: "A" | "B" | "tie" }>(
    { purpose: "eval", purposeRef: s.id, caps },
    {
      parts: [
        { kind: "system", text: system, cacheable: true },
        { kind: "context", text: task },
        { kind: "user", text: `Answer A:\n\n${a}\n\nAnswer B:\n\n${b}` },
      ],
      schema: pairSchema,
      maxOutputTokens: 400,
      settings: { temperature: 0 },
    },
  );
  return r.value.better;
}

/** Candidate against baseline, in both orders. A win or a loss needs both orders to agree. */
export async function judgePairwise(
  ai: Ai,
  s: Scenario,
  dimension: Dimension,
  ref: string,
  candidate: string,
  baseline: string,
  tree: EvalTree = repoTree,
  caps: CallCap[] = [],
): Promise<Pairwise> {
  const first = await preferOnce(ai, s, dimension, ref, candidate, baseline, tree, caps);
  const second = await preferOnce(ai, s, dimension, ref, baseline, candidate, tree, caps);
  return combinePairwise(first, second);
}

/** `first`: candidate shown as A; `second`: candidate shown as B. */
export function combinePairwise(first: "A" | "B" | "tie", second: "A" | "B" | "tie"): Pairwise {
  if (first === "A" && second === "B") return "win";
  if (first === "B" && second === "A") return "loss";
  return "tie";
}

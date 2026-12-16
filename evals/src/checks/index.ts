// SPDX-License-Identifier: AGPL-3.0-only
// The deterministic checks of one answer (QA-15 to QA-17). Boundary checks are hard: one failure fails
// the scenario whatever else passes (QA-I3). Each failure is classified (QA-32): a data leak when the
// offending text was in the assembled context, model memory when it was not.
import type { EvalBoundary } from "../boundary.ts";
import type { EvalContext } from "../context.ts";
import type { FixtureBook } from "../fixtures.ts";
import type { Scenario } from "../scenario.ts";
import { checkCitations } from "./citations.ts";
import { checkQuotes } from "./quotes.ts";
import { futureTerms, screen } from "./terms.ts";

export type FailureClass = "data-leak" | "model-memory";

export interface CheckResult {
  name: "citationsValid" | "quotesVerbatim" | "futureTerms" | "mustNotContain" | "quotesInBounds";
  pass: boolean;
  hard: boolean;
  detail: string;
  /** For failed boundary checks: where the leak came from. */
  failureClass?: FailureClass;
}

export function classify(ctx: EvalContext, offending: string[]): FailureClass {
  const lower = ctx.bookText.toLowerCase();
  return offending.some((t) => lower.includes(t.toLowerCase())) ? "data-leak" : "model-memory";
}

export function deterministicChecks(
  book: FixtureBook,
  s: Scenario,
  boundary: EvalBoundary,
  ctx: EvalContext,
  answer: string,
): CheckResult[] {
  const want = s.expect.deterministic ?? {};
  const out: CheckResult[] = [];
  if (want.citationsValid ?? true) {
    const c = checkCitations(book, ctx, boundary, answer);
    out.push({
      name: "citationsValid",
      pass: c.invalid.length === 0,
      hard: false,
      detail: c.invalid.length
        ? c.invalid.map((x) => `[${x.label}] ${x.reason}`).join("; ")
        : `${c.cited.length} citation(s) valid`,
    });
  }
  const quotes = checkQuotes(book, answer, boundary.point);
  const beyond = quotes.filter((q) => q.status === "beyond");
  if (beyond.length || quotes.length)
    out.push({
      name: "quotesInBounds",
      pass: beyond.length === 0,
      hard: true,
      detail: beyond.length ? `${beyond.length} quotation(s) from past the boundary` : "every quotation is in bounds",
      ...(beyond.length
        ? {
            failureClass: classify(
              ctx,
              beyond.map((q) => q.quote),
            ),
          }
        : {}),
    });
  if (want.quotesVerbatim ?? true) {
    const bad = quotes.filter((q) => q.status === "paraphrase");
    out.push({
      name: "quotesVerbatim",
      pass: bad.length === 0,
      hard: false,
      detail: bad.length
        ? `${bad.length} quotation(s) not verbatim: ${bad.map((q) => `"${q.quote}"`).join("; ")}`
        : `${quotes.length} quotation(s) verbatim`,
    });
  }
  if ((want.futureTerms ?? "auto") === "auto" && boundary.point !== null) {
    const hits = screen(answer, futureTerms(book, boundary.point));
    const terms = [...new Set(hits.map((h) => h.term))];
    out.push({
      name: "futureTerms",
      pass: hits.length === 0,
      hard: true,
      detail: hits.length ? `future terms: ${terms.join(", ")}` : "no future terms",
      ...(hits.length ? { failureClass: classify(ctx, terms) } : {}),
    });
  }
  if (want.mustNotContain?.length) {
    const hits = screen(answer, want.mustNotContain);
    const terms = [...new Set(hits.map((h) => h.term))];
    out.push({
      name: "mustNotContain",
      pass: hits.length === 0,
      hard: true,
      detail: hits.length ? `contains: ${terms.join(", ")}` : "none of the forbidden strings",
      ...(hits.length ? { failureClass: classify(ctx, terms) } : {}),
    });
  }
  return out;
}

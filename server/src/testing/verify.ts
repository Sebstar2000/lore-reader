// SPDX-License-Identifier: AGPL-3.0-only
// Scripted verification answers for the fake models (D28): each candidate is judged by a test's rule, and
// a supported one quotes the start of each of its citations inside the passage as its evidence.
import type { ChatRequest } from "../ai/adapters/adapter.ts";

export interface ScriptedCandidate {
  id: string;
  type: string;
  statement: string;
  /** Cited text, without the `[b3]` or `(earlier)` marker. */
  cited: string[];
  /** Citations inside the passage, by block handle. */
  inWindow: { h: string; text: string }[];
}

/** The candidates of a verify request, as the request parts show them. */
export function verifyCandidates(req: ChatRequest): ScriptedCandidate[] {
  const user = req.parts
    .filter((p) => p.kind === "user")
    .map((p) => p.text)
    .join("\n");
  return user
    .split(/\n\n(?=\S+ \()/)
    .map((chunk) => {
      const lines = chunk.split("\n");
      const head = lines[0]!;
      const sep = head.indexOf("): ");
      const id = head.slice(0, head.indexOf(" "));
      const type = head.slice(head.indexOf("(") + 1, sep);
      const at = lines.indexOf("Cited:");
      const cites = at < 0 ? [] : lines.slice(at + 1);
      const inWindow: ScriptedCandidate["inWindow"] = [];
      const cited = cites.map((l) => {
        const m = /^\[(b\d+)\] (.*)$/.exec(l);
        if (m) inWindow.push({ h: m[1]!, text: m[2]! });
        return m ? m[2]! : l.replace(/^\(earlier\) /, "");
      });
      return { id, type, statement: head.slice(sep + 3), cited, inWindow };
    })
    .filter((c) => c.id);
}

/** A verify answer: `decide` says which candidates hold; held ones quote their in-passage citations. */
export function scriptedVerdicts(
  req: ChatRequest,
  decide: (c: ScriptedCandidate) => boolean,
  evidence: (c: ScriptedCandidate) => { h: string; quote: string }[] = (c) =>
    c.inWindow.map((x) => ({ h: x.h, quote: x.text.slice(0, 40) })),
): { verdicts: { id: string; supported: boolean; evidence: { h: string; quote: string }[] }[] } {
  return {
    verdicts: verifyCandidates(req).map((c) => {
      const ok = decide(c);
      return { id: c.id, supported: ok, evidence: ok ? evidence(c) : [] };
    }),
  };
}

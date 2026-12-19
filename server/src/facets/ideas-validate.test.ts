// SPDX-License-Identifier: AGPL-3.0-only
// The ideas facet's outputs through the real validator (ING-25, PHIL-5): a quote must come from the
// fact's own support at or before its stamp, never from later in the window; an argument that links a
// known claim takes that claim's citations as required support, so its stamp and its eligibility follow
// everything it rests on; verification sends candidates together only when they share one stamp. No
// database, no model.
import { describe, expect, it } from "vitest";
import { extractionExecutor } from "../ingestion/extraction.ts";
import type { ExecContext } from "../ingestion/runner.ts";
import { Lint, validatePass, type DepFact, type PassBundle, type VerifyBundle } from "../ingestion/steps.ts";
import type { StepBlock } from "../ingestion/text.ts";
import { checkIdeasFact, ideas } from "./ideas.ts";

const blocks = (texts: string[]): StepBlock[] =>
  texts.map((text, i) => ({ h: `b${i + 1}`, blockId: `blk${i + 1}`, seq: i, type: "paragraph", text }));

const texts = [
  "Some say the steward is honest. Can we trust him? I think not.",
  "He took the money. So the steward is not to be trusted.",
];

function bundle(types: string[], facts: DepFact[] = [], bs = blocks(texts)): PassBundle {
  return {
    v: 1,
    step: "loc:test",
    kind: "local",
    bookId: "bk1",
    facet: "ideas",
    facetVersion: ideas.version,
    promptVersion: "1",
    model: "m",
    role: "extract",
    horizon: { seq: bs.length - 1, offset: bs[bs.length - 1]!.text.length },
    lang: "en",
    pass: "ideas.local",
    instructions: "",
    blocks: bs,
    registry: [],
    snapshots: [],
    facts,
    factTypes: types.map((t) => {
      const d = ideas.factTypes.find((x) => x.type === t)!;
      return { type: t, description: d.description, schema: d.schema, storyTime: false, knownBy: false };
    }),
    snapshotKinds: [],
    maxOutputTokens: 1000,
  };
}

const opts = {
  lint: new Lint([]),
  final: true,
  composite: new Set(ideas.factTypes.filter((t) => t.composite).map((t) => t.type)),
  verify: new Set(ideas.factTypes.filter((t) => t.verify).map((t) => t.type)),
  rejectShare: 0.99,
  factRefs: new Map(ideas.factTypes.filter((t) => t.factRefs).map((t) => [t.type, t.factRefs!])),
  check: checkIdeasFact,
};

type Stored = {
  stored: { facts: { type: string; learnedPoint: { seq: number; offset: number }; citations: unknown[] }[] };
  rejected: { rule: string; detail: string }[];
};

describe("ideas outputs through the validator (ING-25)", { tags: ["unit"] }, () => {
  it("rejects an objection whose quote comes from later in the window than its citation", () => {
    const r = validatePass(
      bundle(["ideas.objection"]),
      {
        facts: {
          "ideas.objection": [
            {
              payload: {
                target: "The steward is honest.",
                statement: "He cannot be trusted.",
                raisedBy: "author-anticipates",
                quote: "He took the money.",
              },
              entities: [],
              citations: [{ h: "b1", quote: "Can we trust him?" }],
            },
            {
              payload: {
                target: "The steward is honest.",
                statement: "He may not be trustworthy.",
                raisedBy: "author-anticipates",
                quote: "Can we trust him?",
              },
              entities: [],
              citations: [{ h: "b1", quote: "Can we trust him?" }],
            },
          ],
        },
      },
      opts,
    ) as unknown as Stored;
    expect(r.rejected).toEqual([
      { item: "ideas.objection[0]", rule: "facet", detail: expect.stringMatching(/verbatim/) },
    ]);
    expect(r.stored.facts).toHaveLength(1);
  });

  it("rejects a quote later in the same paragraph than the citation that stamps the fact", () => {
    const r = validatePass(
      bundle(["ideas.claim"]),
      {
        facts: {
          "ideas.claim": [
            {
              payload: {
                statement: "The steward is untrustworthy.",
                holder: "author",
                mode: "asserts",
                kind: "descriptive",
                quote: "I think not.",
              },
              entities: [],
              citations: [{ h: "b1", quote: "Can we trust him?" }],
            },
          ],
        },
      },
      opts,
    ) as unknown as Stored;
    expect(r.rejected.map((x) => x.rule)).toEqual(["facet"]);
  });

  it("stamps an argument no earlier than a linked premise, and carries that premise's citations", () => {
    // A claim stamped in the second paragraph, linked from an argument cited only in the first.
    const claim: DepFact = {
      facet: "ideas",
      type: "ideas.claim",
      payload: { statement: "He took the money." },
      learnedAt: { seq: 1, offset: 18 },
      h: "f1",
      id: "fct_aaaa",
      support: [
        {
          range: { start: { blockId: "blk2", offset: 0 }, end: { blockId: "blk2", offset: 18 } },
          endPoint: { seq: 1, offset: 18 },
        },
      ],
    };
    const r = validatePass(
      { ...bundle(["ideas.argument"], [claim]), pass: "ideas.arguments" },
      {
        facts: {
          "ideas.argument": [
            {
              payload: {
                conclusion: "The steward is not to be trusted.",
                holder: "author",
                premises: [
                  { statement: "Doubt is raised.", implicit: false, claimId: "", quote: "Can we trust him?" },
                  { statement: "He took the money.", implicit: false, claimId: "f1", quote: "" },
                ],
                form: "",
              },
              entities: [],
              citations: [{ h: "b1", quote: "Can we trust him?" }],
            },
          ],
        },
      },
      opts,
    ) as unknown as Stored;
    expect(r.rejected).toEqual([]);
    const f = r.stored.facts[0]!;
    expect(f.learnedPoint).toEqual({ seq: 1, offset: 18 });
    // Both supports are stored, and arguments need all their citations in bounds (composite), so a reader
    // who skipped the premise's unit is not served the argument.
    expect(f.citations).toHaveLength(2);
  });

  it("refuses a link to a fact the step was not given", () => {
    const r = validatePass(
      { ...bundle(["ideas.argument"]), pass: "ideas.arguments" },
      {
        facts: {
          "ideas.argument": [
            {
              payload: {
                conclusion: "x",
                holder: "author",
                premises: [{ statement: "y", implicit: false, claimId: "f7", quote: "Can we trust him?" }],
                form: "",
              },
              entities: [],
              citations: [{ h: "b1", quote: "Can we trust him?" }],
            },
          ],
        },
      },
      opts,
    ) as unknown as Stored;
    expect(r.rejected.map((x) => x.rule)).toEqual(["refs"]);
  });
});

describe("verification by horizon (ING-25)", { tags: ["unit"] }, () => {
  it("never sends candidates with different stamps in one call", async () => {
    const seen: string[][] = [];
    const ctx = {
      call: { purpose: "extract", jobId: "j" },
      layer: {
        structured: async (_c: unknown, req: { parts: { kind: string; text: string }[] }) => {
          const user = req.parts
            .filter((p) => p.kind === "user")
            .map((p) => p.text)
            .join("\n");
          const ids = [...user.matchAll(/^(f\d+) \(/gm)].map((m) => m[1]!);
          seen.push(ids);
          return {
            value: { verdicts: ids.map((id) => ({ id, supported: true })) },
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        },
      },
    } as unknown as ExecContext;
    const cand = (id: string, horizon: string) => ({
      id,
      type: "ideas.claim",
      horizon,
      statement: "{}",
      entities: [],
      cited: ["x"],
      before: "",
    });
    const b = {
      v: 1,
      kind: "verify",
      role: "judge",
      candidates: [cand("f1", "0:10"), cand("f2", "0:40"), cand("f3", "0:10"), cand("f4", "1:5")],
    } as unknown as VerifyBundle;
    const r = await extractionExecutor.run(b, ctx);
    expect(seen.map((s) => s.sort())).toEqual([["f1", "f3"], ["f2"], ["f4"]]);
    expect(r.calls).toBe(3);
    expect((r.raw as { verdicts: unknown[] }).verdicts).toHaveLength(4);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The ideas facet's outputs through the real validator (ING-25, PHIL-5): a quote must come from the
// fact's own support at or before its stamp, never from later in the window; an argument that links a
// known claim takes that claim's citations as required support, so its stamp and its eligibility follow
// everything it rests on; verification judges a window's candidates together and takes a verdict only
// with quoted evidence (D28); one answer can link items to each other by key. No database, no model.
import { describe, expect, it } from "vitest";
import { extractionExecutor, latestOnly } from "../ingestion/extraction.ts";
import type { ExecContext } from "../ingestion/runner.ts";
import {
  Lint,
  validatePass,
  validateVerify,
  type DepFact,
  type PassBundle,
  type VerifyBundle,
} from "../ingestion/steps.ts";
import type { StepBlock } from "../ingestion/text.ts";
import { checkIdeasFact, ideas, servedIdea } from "./ideas.ts";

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
  refTypes: new Map(ideas.factTypes.filter((t) => t.refTypes).map((t) => [t.type, t.refTypes!])),
  quoteFields: new Map(ideas.factTypes.filter((t) => t.quoteFields).map((t) => [t.type, t.quoteFields!])),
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

  it("widens a citation to a quote that starts inside it and runs on, and stamps the fact at the quote's end", () => {
    const text = bundle(["ideas.claim"]).blocks[0]!.text;
    const claim = (cited: string, quote: string): unknown => ({
      facts: {
        "ideas.claim": [
          {
            payload: { statement: "Trust is in doubt.", holder: "author", mode: "asserts", kind: "descriptive", quote },
            entities: [],
            citations: [{ h: "b1", quote: cited }],
          },
        ],
      },
    });
    const r = validatePass(bundle(["ideas.claim"]), claim("Can we", "Can we trust him?"), opts) as unknown as Stored;
    expect(r.rejected).toEqual([]);
    const end = text.indexOf("Can we trust him?") + "Can we trust him?".length;
    expect(r.stored.facts[0]!.learnedPoint).toEqual({ seq: 0, offset: end });
    expect(r.stored.facts[0]!.citations).toEqual([
      { start: { blockId: expect.any(String), offset: end - 17 }, end: { blockId: expect.any(String), offset: end } },
    ]);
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

describe("verification per window with quoted evidence (D28)", { tags: ["unit"] }, () => {
  const run = async (
    n: number,
  ): Promise<{ seen: { ids: string[]; passage: boolean }[]; calls: number; verdicts: number }> => {
    const seen: { ids: string[]; passage: boolean }[] = [];
    const ctx = {
      call: { purpose: "extract", jobId: "j" },
      layer: {
        structured: async (_c: unknown, req: { parts: { kind: string; text: string }[] }) => {
          const user = req.parts
            .filter((p) => p.kind === "user")
            .map((p) => p.text)
            .join("\n");
          const ids = [...user.matchAll(/^(f\d+) \(/gm)].map((m) => m[1]!);
          seen.push({ ids, passage: req.parts.some((p) => p.kind === "context" && p.text.includes("[b2] He took")) });
          return {
            value: { verdicts: ids.map((id) => ({ id, supported: true, evidence: [{ h: "b1", quote: "Some say" }] })) },
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        },
      },
    } as unknown as ExecContext;
    const b = {
      v: 1,
      kind: "verify",
      role: "judge",
      blocks: blocks(texts),
      before: "",
      candidates: Array.from({ length: n }, (_, i) => ({
        id: `f${i + 1}`,
        type: "ideas.claim",
        statement: "{}",
        entities: [],
        cited: [`[b${(i % 2) + 1}] x`],
      })),
    } as unknown as VerifyBundle;
    const r = await extractionExecutor.run(b, ctx);
    return { seen, calls: r.calls, verdicts: (r.raw as { verdicts: unknown[] }).verdicts.length };
  };

  it("sends a window's candidates together, whatever their stamps, with the passage", async () => {
    const r = await run(4);
    expect(r.calls).toBe(1);
    expect(r.seen).toEqual([{ ids: ["f1", "f2", "f3", "f4"], passage: true }]);
  });

  it("splits a crowded window into bounded calls, each with the passage", async () => {
    const r = await run(45);
    expect(r.calls).toBe(2);
    expect(r.seen.map((x) => [x.ids.length, x.passage])).toEqual([
      [40, true],
      [5, true],
    ]);
    expect(r.verdicts).toBe(45);
  });

  it("takes a verdict only with evidence that resolves in the window, latest last", () => {
    const b = {
      blocks: blocks(texts),
      candidates: ["f1", "f2", "f3", "f4"].map((id) => ({ id })),
    } as unknown as VerifyBundle;
    const v = validateVerify(b, {
      verdicts: [
        {
          id: "f1",
          supported: true,
          evidence: [
            { h: "b2", quote: "He took" },
            { h: "b1", quote: "Some say" },
          ],
        },
        { id: "f2", supported: true, evidence: [] },
        { id: "f3", supported: true, evidence: [{ h: "b1", quote: "not in the text" }] },
        { id: "f4", supported: false, evidence: [{ h: "b1", quote: "Some say" }] },
      ],
    });
    expect(v["f1"]!.supported).toBe(true);
    expect(v["f1"]!.evidence.map((e) => e.endPoint)).toEqual([
      { seq: 0, offset: 8 },
      { seq: 1, offset: 7 },
    ]);
    expect(v["f2"]).toMatchObject({ supported: false, reason: "no evidence quoted" });
    expect(v["f3"]).toMatchObject({ supported: false });
    expect(v["f3"]!.reason).toMatch(/evidence: the quote is not in block b1/);
    expect(v["f4"]).toMatchObject({ supported: false, evidence: [] });
  });
});

describe("answer keys: one call returns claims and the arguments over them", { tags: ["unit"] }, () => {
  const keyed = (premiseRef: string) => ({
    facts: {
      "ideas.claim": [
        {
          key: "c1",
          payload: {
            statement: "He took the money.",
            holder: "author",
            mode: "asserts",
            kind: "descriptive",
            quote: "",
          },
          entities: [],
          citations: [{ h: "b2", quote: "He took the money" }],
        },
      ],
      "ideas.argument": [
        {
          key: "c2",
          payload: {
            conclusion: "The steward is not to be trusted.",
            holder: "author",
            premises: [
              { statement: "He took the money.", implicit: false, claimId: premiseRef, quote: "" },
              { statement: "A thief is not to be trusted.", implicit: true, claimId: "", quote: "" },
            ],
            form: "",
          },
          entities: [],
          citations: [{ h: "b1", quote: "I think not" }],
        },
      ],
    },
  });
  const b = (): PassBundle => ({ ...bundle(["ideas.claim", "ideas.argument"]), answerKeys: true });

  it("links a premise to a claim of the same answer, taking on its support", () => {
    const r = validatePass(b(), keyed("c1"), opts) as unknown as Stored;
    expect(r.rejected).toEqual([]);
    const [claim, arg] = r.stored.facts as unknown as {
      id: string;
      payload: { premises: { claimId: string }[] };
      learnedPoint: unknown;
      answerRefs?: string[];
    }[];
    expect(arg!.payload.premises[0]!.claimId).toBe(claim!.id);
    expect(arg!.answerRefs).toEqual([claim!.id]);
    // The argument cites the first block, but rests on the claim in the second: its stamp follows it.
    expect(arg!.learnedPoint).toEqual({ seq: 1, offset: "He took the money".length });
  });

  it("rejects a key the answer does not hold, and keys without answerKeys", () => {
    expect((validatePass(b(), keyed("c9"), opts) as unknown as Stored).rejected.map((x) => x.rule)).toEqual(["refs"]);
    const plain = validatePass(bundle(["ideas.claim", "ideas.argument"]), keyed("c1"), opts) as unknown as Stored;
    expect(plain.rejected.map((x) => x.rule)).toEqual(["refs"]);
  });
});

describe(
  "replies and evidence name their target by handle (philosophy-and-essays §4.2 part 2)",
  {
    tags: ["unit"],
  },
  () => {
    const objection = {
      key: "c1",
      payload: {
        target: "The steward is honest.",
        statement: "He may not be trustworthy.",
        raisedBy: "author-anticipates",
        quote: "Can we trust him?",
      },
      entities: [],
      citations: [{ h: "b1", quote: "Can we trust him?" }],
    };
    const reply = (objectionId: string): unknown => ({
      key: "c2",
      payload: {
        objection: "He may not be trustworthy.",
        objectionId,
        statement: "He took the money, so he is not to be trusted.",
        quote: "He took the money.",
      },
      entities: [],
      citations: [{ h: "b2", quote: "He took the money." }],
    });
    const run = (facts: Record<string, unknown[]>) => {
      const b = { ...bundle(Object.keys(facts)), answerKeys: true };
      return validatePass(b, { facts }, opts) as unknown as {
        stored: { facts: { id: string; type: string; payload: Record<string, unknown>; citations: unknown[] }[] };
        rejected: { item: string; rule: string; detail: string }[];
      };
    };

    it("links a reply to its objection's id, and rests it on the objection too", () => {
      const r = run({ "ideas.objection": [objection], "ideas.reply": [reply("c1")] });
      expect(r.rejected).toEqual([]);
      const [o, x] = r.stored.facts;
      expect(x!.payload["objectionId"]).toBe(o!.id);
      // Its own passage and the objection's: served only with both in bounds.
      expect(x!.citations).toHaveLength(2);
      expect(o!.citations).toHaveLength(1);
    });

    it("refuses a handle it was not given, and one that is not an objection; an empty one stands", () => {
      const unknown = run({ "ideas.objection": [objection], "ideas.reply": [reply("c9")] });
      expect(unknown.rejected).toEqual([
        { item: "ideas.reply[0]", rule: "refs", detail: expect.stringContaining("not a fact this step was given") },
      ]);
      const claim = {
        key: "c5",
        payload: {
          statement: "The steward took the money.",
          holder: "author",
          mode: "asserts",
          kind: "descriptive",
          quote: "He took the money.",
        },
        entities: [],
        citations: [{ h: "b2", quote: "He took the money." }],
      };
      const wrong = run({ "ideas.claim": [claim], "ideas.reply": [reply("c5")] });
      expect(wrong.rejected).toMatchObject([{ item: "ideas.reply[0]", rule: "refs" }]);
      expect(run({ "ideas.objection": [objection], "ideas.reply": [reply("")] }).rejected).toEqual([]);
      const evidence = {
        payload: {
          supports: "The steward took the money.",
          supportsId: "c5",
          kind: "observation",
          statement: "He took it.",
          quote: "He took the money.",
        },
        entities: [],
        citations: [{ h: "b2", quote: "He took the money." }],
      };
      const linked = run({ "ideas.claim": [claim], "ideas.evidence": [evidence] });
      expect(linked.stored.facts[1]!.payload["supportsId"]).toBe(linked.stored.facts[0]!.id);
    });

    it("the pass lists every type after the ones it names", () => {
      const order = ideas.passes.find((p) => p.id === "ideas.local")!.facts!;
      for (const t of ideas.factTypes)
        for (const ref of t.refTypes ?? [])
          expect(order.indexOf(ref), `${t.type} names ${ref}`).toBeLessThan(order.indexOf(t.type));
    });
  },
);

describe("what ideas.reconcile reads of earlier positions (ING-21)", { tags: ["unit"] }, () => {
  const read = ideas.passes.find((p) => p.id === "ideas.reconcile")!.reads!.find((r) => r.type === "ideas.position")!;
  const position = (id: string, question: string, previous = "", holder = "author", entities: string[] = []) => ({
    item: {
      id,
      type: "ideas.position",
      entities,
      payload: {
        question,
        holder,
        statement: `On ${question}: ${id}`,
        develops: previous ? "refines" : "new",
        previous,
      },
    },
  });
  if (read.scope !== "latest") throw new Error("positions are read latest only");

  it("is the latest per question and holder, by link or by the same words", () => {
    const facts = [
      position("p1", "Is pain an evil?"),
      position("p2", "Is pain an evil?", "p1"),
      position("p3", "Is pain an evil?", "", "thinker", ["ent_a"]),
      position("p4", "is pain an EVIL"),
      position("p5", "What is death?"),
    ];
    expect(latestOnly(facts, read, ideas, new Set()).map((f) => f.item.id)).toEqual(["p3", "p4", "p5"]);
  });

  it("stays the same size over a long book, keeping the questions the step's own words are about", () => {
    const size = (n: number) =>
      latestOnly(
        Array.from({ length: n }, (_, i) => position(`p${i}`, i === 0 ? "Is grief natural?" : `Is matter${i} good?`)),
        read,
        ideas,
        new Set(["grief"]),
      );
    expect(size(400)).toHaveLength(read.max);
    expect(size(4000)).toHaveLength(read.max);
    expect(size(4000)[0]!.item.id).toBe("p0");
  });
});

describe("how an idea is worded for a voice (PHIL-4, PHIL-5)", { tags: ["unit"] }, () => {
  it("names a reported view's holder before the view, and marks a reconstructed premise", () => {
    const claim = { statement: "Pain is the greatest evil.", holder: "thinker", mode: "reports", quote: "" };
    expect(servedIdea({ type: "ideas.claim", payload: claim, entities: ["ent_a"] })).toBe(
      "View of {{ent_a}} (reported by the author, not the author's own view): Pain is the greatest evil.",
    );
    const argument = {
      conclusion: "Judge first.",
      holder: "author",
      premises: [
        { statement: "Judgements disturb us.", implicit: false },
        { statement: "We can judge.", implicit: true },
      ],
    };
    expect(servedIdea({ type: "ideas.argument", payload: argument, entities: [] })).toBe(
      "Argument of the author: Judgements disturb us; implicit premise (reconstructed, not in the text): We can judge. Conclusion: Judge first.",
    );
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// The `ideas` knowledge facet (genres/philosophy-and-essays §4.2, PHIL-1 to PHIL-6, PHIL-I1, PHIL-I2):
// concepts, claims, arguments, objections, evidence and positions, each cited and stamped, and an
// argument-state snapshot kept progressively whatever the book's policy (PD-2, PHIL-3).
//
// It is a plain module on the M15 framework (D23): it declares kinds, types, passes and its own rules,
// and the framework does the rest (scheduling, inputs at the horizon, citations, learnedAt, lint,
// verification, materialisation). Area code never names it (PHIL-1).
//
// Passes, mapped onto the framework (spec §4.2 part 3, recorded in the spec's "Built at M21" note):
// - the framework's registry pass does the registry half of `ideas.reconcile`: concepts and thinkers,
//   merged, with aliases (translators' variant terms) stamped when learned;
// - `ideas.local` (local, about 3,000 words a window): definitions, claims, objections, replies, evidence;
// - `ideas.arguments` (local): arguments over the window's claims, with explicit and implicit premises;
// - `ideas.reconcile` (progressive): positions on questions, each noting how it develops an earlier one;
// - `ideas.argument-state` (progressive, at each section end, at least every 4,000 words and at each
//   essay, discourse, dialogue or letter end; plus one unit-scoped step per such unit).
// Questions are not registry entities, because a registry entry stands on the place its name is written
// (ING-27) and a question is a paraphrase; positions carry the question as text instead.
import type { PortableSchema } from "../ai/schema.ts";
import type { FacetModule } from "../ingestion/registry.ts";

const str = (description: string): PortableSchema => ({ type: "string", description });
const oneOf = (values: string[], description: string): PortableSchema => ({
  type: "string",
  enum: values,
  description,
});
const obj = (properties: Record<string, PortableSchema>): PortableSchema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const holder = oneOf(
  ["author", "thinker"],
  "Whose view it is: the author's own, or a thinker the text reports (then list that thinker in entities).",
);
const quote = str("An exact, short substring of the text that states it, or empty when it is only implied.");

/** Per 100,000 words (§4.2 part 3), to be recalibrated from actuals (ING-15). */
const cost = {
  registry: { callsPer100k: 30, inputTokensPer100k: 60_000, outputTokensPer100k: 10_000 },
  local: { callsPer100k: 35, inputTokensPer100k: 220_000, outputTokensPer100k: 60_000 },
  arguments: { callsPer100k: 35, inputTokensPer100k: 150_000, outputTokensPer100k: 40_000 },
  reconcile: { callsPer100k: 30, inputTokensPer100k: 90_000, outputTokensPer100k: 20_000 },
  state: { callsPer100k: 30, inputTokensPer100k: 180_000, outputTokensPer100k: 30_000 },
};

const common =
  "Paraphrase in your own plain words; put the author's exact words only in `quote` fields. Return nothing for a passage that does not argue: never impose structure on narrative, description or exhortation that makes no claim. Attribute every view: `author` only where the author asserts it in their own voice; a view the text reports, rebuts or puts in another's mouth belongs to that thinker. Notes, introductions and translators' comments are not the author.";

export const ideas: FacetModule = {
  id: "ideas",
  version: "1.1.0",
  extractionVersion: 1,
  entityKinds: [
    {
      kind: "ideas.concept",
      description: "a term the book uses with a meaning of its own, named as the text writes it",
      terms: "rare",
    },
    {
      kind: "ideas.thinker",
      description: "a person or school whose view the text reports, or a speaker in a dialogue",
      terms: "name",
    },
  ],
  factTypes: [
    {
      type: "ideas.definition",
      description: "what a concept means in this book",
      verify: true,
      schema: obj({
        concept: str("The concept's name as the text writes it."),
        statement: str("The meaning, paraphrased."),
        definedBy: holder,
        form: oneOf(["explicit", "stipulative", "from-use"], "How the text defines it."),
        quote,
      }),
    },
    {
      type: "ideas.claim",
      description: "a thesis, precept, principle or distinction stated in the text",
      verify: true,
      schema: obj({
        statement: str("The claim, paraphrased."),
        holder,
        mode: oneOf(
          ["asserts", "reports", "supposes", "quotes"],
          "asserts: the holder states it; reports: the text tells of another's view; supposes: for argument's sake; quotes: verbatim from another.",
        ),
        kind: oneOf(["descriptive", "normative", "precept", "principle", "distinction"], "What sort of claim."),
        quote,
      }),
    },
    {
      type: "ideas.argument",
      description: "reasons the text gives for a conclusion",
      verify: true,
      // learnedAt is the end of the last cited explicit premise or conclusion (§4.2 part 2).
      composite: true,
      factRefs: ["premises[].claimId"],
      schema: obj({
        conclusion: str("The conclusion, paraphrased."),
        holder,
        premises: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: obj({
            statement: str("The premise, paraphrased."),
            implicit: {
              type: "boolean",
              description: "True when the text leaves it unstated and you reconstruct it. At most two.",
            },
            claimId: str("The handle of a known claim this premise restates (f3), or empty."),
            quote: str("For a stated premise, an exact short substring of the text; for an implicit one, empty."),
          }),
        },
        form: str("A form label such as modus ponens or reductio, or empty."),
      }),
    },
    {
      type: "ideas.objection",
      // No answered/conceded status: a reply can come later, so whether an objection is answered is read
      // from the replies in bounds, never stored on the objection.
      description: "an objection the text raises or anticipates",
      verify: true,
      schema: obj({
        target: str("The claim or argument it is against, paraphrased."),
        statement: str("The objection, paraphrased."),
        raisedBy: oneOf(["author-anticipates", "thinker"], "Who raises it."),
        quote,
      }),
    },
    {
      type: "ideas.reply",
      description: "the text's answer to an objection, cited where the answer is",
      verify: true,
      schema: obj({ objection: str("The objection answered, paraphrased."), statement: str("The reply."), quote }),
    },
    {
      type: "ideas.evidence",
      description: "an example, analogy, anecdote or authority offered in support",
      verify: true,
      schema: obj({
        supports: str("The claim or argument it supports, paraphrased."),
        kind: oneOf(
          ["example", "anecdote", "analogy", "authority", "observation", "thought-experiment", "study"],
          "What sort of support.",
        ),
        statement: str("The evidence, paraphrased."),
        quote,
      }),
    },
    {
      type: "ideas.position",
      description: "where a holder stands on a question the book takes up, and how that develops",
      verify: true,
      // A position that develops an earlier one links it by handle, so the change history is a chain of
      // stable versions; it rests on that predecessor too, so it needs the predecessor in bounds.
      composite: true,
      factRefs: ["previous"],
      schema: obj({
        question: str("The question, as a short paraphrase (Is pain an evil?)."),
        holder,
        statement: str("The position, paraphrased."),
        develops: oneOf(
          ["new", "refines", "extends", "reverses"],
          "How it relates to this holder's earlier position on the same question in the known facts: new if none.",
        ),
        previous: str("The handle of that earlier position in the known facts (f3), or empty when new."),
      }),
    },
  ],
  snapshotKinds: [
    {
      kind: "ideas.argument-state",
      description:
        "where the argument stands: theses advanced so far, the author's current position on each question, concepts defined, open objections, how positions have developed, and a two-sentence recap",
    },
  ],
  registry: {
    promptVersion: "1",
    instructions:
      "Concepts are terms the book gives a meaning of its own (not every abstract noun); a translator's variant term for a known concept is an alias of it. Thinkers are named people or schools whose views the text reports, and speakers in a dialogue. Do not list the author.",
    cost: cost.registry,
  },
  passes: [
    {
      id: "ideas.local",
      kind: "local",
      promptVersion: "1",
      windowWords: 3000,
      instructions: `Extract definitions, claims, objections, replies and evidence. ${common}`,
      facts: ["ideas.definition", "ideas.claim", "ideas.objection", "ideas.reply", "ideas.evidence"],
      cost: cost.local,
      maxOutputTokens: 6000,
    },
    {
      id: "ideas.arguments",
      kind: "local",
      promptVersion: "1",
      windowWords: 3000,
      reads: [{ type: "ideas.claim", scope: "window" }],
      instructions: `Reconstruct the arguments in this passage: a conclusion and the premises the text gives for it, citing the passage for each stated premise; link a premise to a known claim by its handle where it restates one. Mark a premise you add to make the argument valid as implicit, give it no quote, and add at most two. Return no arguments when the passage gives no reasons. ${common}`,
      facts: ["ideas.argument"],
      cost: cost.arguments,
      maxOutputTokens: 4000,
    },
    {
      id: "ideas.reconcile",
      kind: "progressive",
      promptVersion: "1",
      reads: [
        { type: "ideas.claim", scope: "new" },
        { type: "ideas.position", scope: "all" },
      ],
      instructions: `State the positions this passage takes on the questions the book takes up, each with its holder, and say how each develops that holder's earlier position on the same question from the known facts (new, refines, extends, reverses). Cite the passage. ${common}`,
      facts: ["ideas.position"],
      cost: cost.reconcile,
      maxOutputTokens: 3000,
    },
    {
      id: "ideas.argument-state",
      kind: "progressive",
      promptVersion: "1",
      granularity: { everyWords: 4000, unitEnds: ["essay", "discourse", "dialogue", "letter"] },
      unitSnapshots: ["essay", "discourse", "dialogue", "letter"],
      snapshotRequired: true,
      reads: [
        { type: "ideas.claim", scope: "new" },
        { type: "ideas.argument", scope: "new" },
        { type: "ideas.objection", scope: "new" },
        { type: "ideas.reply", scope: "new" },
        { type: "ideas.definition", scope: "new" },
        { type: "ideas.position", scope: "new" },
      ],
      instructions: `Update where the argument stands, as one ideas.argument-state snapshot about the book: start from the previous snapshot, add what this passage and its facts contribute, and keep what still stands. Mention nothing the passage and the previous snapshot do not contain. ${common}`,
      snapshots: ["ideas.argument-state"],
      cost: cost.state,
      maxOutputTokens: 3000,
    },
  ],
  check: checkIdeasFact,
};

const fold = (s: string): string =>
  s.normalize("NFC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The facet's own rules (§4.2 part 3 validation): every quote verbatim; implicit premises unquoted, at
 * most two; a view held by a thinker names one and is reported or quoted, never asserted as the
 * author's (PHIL-4); an author's view names no thinker.
 */
export function checkIdeasFact(f: {
  type: string;
  payload: unknown;
  entityKinds: string[];
  text: string;
}): string | null {
  const p = (f.payload ?? {}) as Record<string, unknown>;
  const text = fold(f.text);
  const verbatim = (q: unknown): boolean => typeof q !== "string" || q === "" || text.includes(fold(q));
  if (!verbatim(p["quote"])) return "the quote is not verbatim from the text";
  const thinkers = f.entityKinds.filter((k) => k === "ideas.thinker").length;
  const held = (p["holder"] ?? p["definedBy"] ?? p["raisedBy"]) as string | undefined;
  if (held === "thinker" && thinkers === 0) return "a view held by a thinker must name that thinker";
  if (f.type === "ideas.claim") {
    if (p["holder"] === "thinker" && p["mode"] !== "reports" && p["mode"] !== "quotes")
      return "a thinker's claim is reported or quoted, never asserted in the author's voice";
    if (p["holder"] === "author" && (p["mode"] === "reports" || p["mode"] === "quotes"))
      return "a reported or quoted view is not the author's own";
  }
  if (f.type === "ideas.position") {
    const prev = typeof p["previous"] === "string" ? p["previous"] : "";
    if ((p["develops"] === "new") !== (prev === ""))
      return "a position develops an earlier one exactly when it names it (previous)";
  }
  if (f.type === "ideas.argument") {
    const premises = Array.isArray(p["premises"]) ? (p["premises"] as Record<string, unknown>[]) : [];
    const implicit = premises.filter((x) => x["implicit"] === true);
    if (implicit.length > 2) return "an argument may have at most two implicit premises";
    if (implicit.some((x) => typeof x["quote"] === "string" && x["quote"] !== ""))
      return "an implicit premise carries no quote";
    if (premises.length === implicit.length) return "an argument needs at least one stated premise";
    for (const x of premises) if (!verbatim(x["quote"])) return "a premise's quote is not verbatim from the text";
  }
  return null;
}

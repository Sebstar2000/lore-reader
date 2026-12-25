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
// - `ideas.local` (local, about 3,000 words a window): definitions, claims, objections, replies, evidence,
//   and the arguments over those claims, in one call (a premise names a claim of the same answer by key);
// - `ideas.reconcile` (progressive, at each section end, at least every 4,000 words and at each essay,
//   discourse, dialogue or letter end; plus one unit-scoped step per such unit): positions on questions,
//   each noting how it develops an earlier one, and the argument-state snapshot, in one call.
// Each pass's facts are checked in one call per window that quotes its evidence (D28).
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

/** Per 100,000 words (§4.2 part 3), measured on a real run of Meditations (2026-12-24, ING-15). */
const cost = {
  registry: { callsPer100k: 33, inputTokensPer100k: 230_000, outputTokensPer100k: 60_000 },
  // Claims and the arguments over them: the text once, both lists back.
  local: { callsPer100k: 45, inputTokensPer100k: 315_000, outputTokensPer100k: 300_000 },
  localVerify: { callsPer100k: 53, inputTokensPer100k: 360_000, outputTokensPer100k: 85_000 },
  // Positions and the argument state: the text, the previous snapshot, the new facts and every earlier position.
  reconcile: { callsPer100k: 40, inputTokensPer100k: 620_000, outputTokensPer100k: 90_000 },
  reconcileVerify: { callsPer100k: 40, inputTokensPer100k: 200_000, outputTokensPer100k: 25_000 },
};

const common =
  "Paraphrase in your own plain words; put the author's exact words only in `quote` fields. Return nothing for a passage that does not argue: never impose structure on narrative, description or exhortation that makes no claim. Attribute every view: `author` only where the author asserts it in their own voice; a view the text reports, rebuts or puts in another's mouth belongs to that thinker. Notes, introductions and translators' comments are not the author.";

/** What a voice draws on where it bears on the question: positions, arguments with their objections, terms. */
const argued = [
  "ideas.position",
  "ideas.claim",
  "ideas.argument",
  "ideas.objection",
  "ideas.reply",
  "ideas.evidence",
  "ideas.definition",
];

export const ideas: FacetModule = {
  id: "ideas",
  version: "1.3.0",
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
      realPerson: "historical",
    },
  ],
  factTypes: [
    {
      type: "ideas.definition",
      about: true,
      quoteFields: ["quote"],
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
      about: true,
      quoteFields: ["quote"],
      description: "a thesis, precept, principle or distinction stated in the text",
      verify: true,
      schema: obj({
        statement: str("The claim, paraphrased."),
        holder,
        mode: oneOf(
          ["asserts", "reports", "supposes", "quotes"],
          "asserts: the holder states it; reports: the text tells of another's view; supposes: for argument's sake; quotes: verbatim from another.",
        ),
        kind: oneOf(
          ["descriptive", "normative", "precept", "principle", "distinction"],
          "Exactly one of these words: descriptive (says how things are), normative (says what is good or right), precept (tells the reader what to do), principle (a general rule), distinction (tells two things apart).",
        ),
        quote,
      }),
    },
    {
      type: "ideas.argument",
      quoteFields: ["premises[].quote"],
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
            claimId: str("The key of a claim in this answer that this premise restates (c3), or empty."),
            quote: str("For a stated premise, an exact short substring of the text; for an implicit one, empty."),
          }),
        },
        form: str("A form label such as modus ponens or reductio, or empty."),
      }),
    },
    {
      type: "ideas.objection",
      quoteFields: ["quote"],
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
      quoteFields: ["quote"],
      description: "the text's answer to an objection, cited where the answer is",
      verify: true,
      // It names its objection by handle, so an answered objection is known by link, not by wording. It
      // rests on that objection too: served only with both in bounds, while the objection keeps its own stamp.
      composite: true,
      factRefs: ["objectionId"],
      refTypes: ["ideas.objection"],
      schema: obj({
        objection: str("The objection answered, paraphrased."),
        objectionId: str("The key of that objection in this answer (c4), or empty when it is not in this answer."),
        statement: str("The reply."),
        quote,
      }),
    },
    {
      type: "ideas.evidence",
      quoteFields: ["quote"],
      description: "an example, analogy, anecdote or authority offered in support",
      verify: true,
      composite: true,
      factRefs: ["supportsId"],
      refTypes: ["ideas.claim", "ideas.argument"],
      schema: obj({
        supports: str("The claim or argument it supports, paraphrased in words, never by its key."),
        supportsId: str(
          "The key of that claim or argument in this answer (c2), or empty when it is not in this answer.",
        ),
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
      bookVoice: true,
    },
  ],
  // The author in the first person and the book in more stances (§4.2 part 5). Thinkers have no voice: the
  // text gives only what its author says of them.
  voices: [
    {
      identity: "author",
      speaker: "author",
      stances: ["conversation", "socratic", "sparring"],
      defaultStance: "conversation",
      description: "Talk with the author about what this book says.",
      persona: { snapshots: ["ideas.argument-state"], matching: argued, absentWords: true },
      policies: { political: true, datedViews: true },
    },
    {
      identity: "book",
      speaker: "book",
      stances: ["conversation", "tutor", "socratic", "sparring", "steelman"],
      defaultStance: "conversation",
      description: "Ask the book about its ideas.",
      persona: { matching: argued, absentWords: true },
      policies: { political: true, datedViews: true },
      outsideStances: ["sparring", "steelman"],
    },
  ],
  registry: {
    promptVersion: "2",
    instructions:
      "Concepts are the terms the book builds its thought on, in the words the text uses for them: a part or power of the mind, a kind of good, a force or order in the world, a rule of life. List each one this text leans on, even where it does not define it, and leave out words used in their everyday sense. A translator's variant term for a known concept is an alias of it. Thinkers are only the people and schools whose view, saying or teaching this text reports, quotes or answers, and speakers in a dialogue. Leave out anyone merely named: relatives, rulers, gods, places, figures of legend, examples of a kind of life. Do not list the author.",
    cost: cost.registry,
  },
  passes: [
    {
      id: "ideas.local",
      kind: "local",
      promptVersion: "4",
      windowWords: 3000,
      instructions: `Extract definitions, claims, objections, replies and evidence, and reconstruct the arguments in this passage: a conclusion and the premises the text gives for it, citing the passage for each stated premise; where a premise restates one of your claims, name that claim by its key. A reply names the objection it answers by its key, and evidence the claim or argument it supports. Mark a premise you add to make the argument valid as implicit, give it no quote, and add at most two. Return no arguments when the passage gives no reasons. ${common}`,
      // Each type comes after the types it names, so an item can name one of the same answer by key.
      facts: ["ideas.definition", "ideas.claim", "ideas.objection", "ideas.reply", "ideas.argument", "ideas.evidence"],
      cost: cost.local,
      verifyCost: cost.localVerify,
      maxOutputTokens: 20_000,
    },
    {
      id: "ideas.reconcile",
      kind: "progressive",
      promptVersion: "3",
      granularity: { everyWords: 4000, unitEnds: ["essay", "discourse", "dialogue", "letter"] },
      unitSnapshots: ["essay", "discourse", "dialogue", "letter"],
      snapshotRequired: true,
      reads: [
        { type: "ideas.claim", scope: "new" },
        { type: "ideas.argument", scope: "new" },
        { type: "ideas.objection", scope: "new" },
        { type: "ideas.reply", scope: "new" },
        { type: "ideas.definition", scope: "new" },
        // Only where each holder now stands on each question: what a step reads does not grow with the book.
        { type: "ideas.position", scope: "latest", by: ["question", "holder"], max: 40 },
      ],
      instructions: `State the positions this passage takes on the questions the book takes up, each with its holder, and say how each develops that holder's earlier position on the same question from the known facts (new, refines, extends, reverses). Give only the positions that matter most to the book, at most eight, never one for each claim. Cite the passage. Then update where the argument stands, as one ideas.argument-state snapshot about the book: start from the previous snapshot, add what this passage, its facts and the positions contribute, and keep what still stands. A reader sees only this snapshot, never an earlier one: write out what still stands instead of saying that it stands, do not describe what this passage added, and keep to at most 600 words by merging related points and dropping the least important. Mention nothing the passage, the known facts and the previous snapshot do not contain. ${common}`,
      facts: ["ideas.position"],
      snapshots: ["ideas.argument-state"],
      cost: cost.reconcile,
      verifyCost: cost.reconcileVerify,
      maxOutputTokens: 10_000,
    },
  ],
  check: checkIdeasFact,
  served: servedIdea,
};

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const clause = (v: unknown): string => text(v).replace(/[.;]$/, "");
const quoted = (p: Record<string, unknown>): string => (text(p["quote"]) ? ` In the text: "${text(p["quote"])}"` : "");

/**
 * An idea as a voice is given it: who holds it comes first, so a view the author only reports never reads
 * as the author's own (PHIL-4), and a premise the reconstruction added says so (PHIL-5). Names are filled
 * in at the reader's boundary.
 */
export function servedIdea(f: {
  type: string;
  payload: Record<string, unknown>;
  entities: readonly string[];
}): string | null {
  const p = f.payload;
  const names = f.entities.map((id) => `{{${id}}}`).join(" and ") || "someone else";
  const other = (p["holder"] ?? p["definedBy"] ?? p["raisedBy"]) === "thinker";
  const reported = `${names} (reported by the author, not the author's own view)`;
  const who = other ? reported : "the author";
  const say = text(p["statement"]);
  switch (f.type) {
    case "ideas.claim":
      return p["mode"] === "supposes"
        ? `Supposed for argument's sake, held by no one: ${say}${quoted(p)}`
        : `View of ${who}: ${say}${quoted(p)}`;
    case "ideas.definition":
      return `What "${text(p["concept"])}" means to ${who}: ${say}${quoted(p)}`;
    case "ideas.position":
      return `Position of ${who} on the question "${text(p["question"])}": ${say}`;
    case "ideas.argument": {
      const premises = (Array.isArray(p["premises"]) ? (p["premises"] as Record<string, unknown>[]) : []).map((x) =>
        x["implicit"] === true
          ? `implicit premise (reconstructed, not in the text): ${clause(x["statement"])}`
          : clause(x["statement"]),
      );
      return `Argument of ${who}: ${premises.join("; ")}. Conclusion: ${text(p["conclusion"])}`;
    }
    case "ideas.objection":
      return `Objection raised by ${other ? names : "the author, against the author's own view"} to "${text(p["target"])}": ${say}${quoted(p)}`;
    case "ideas.reply":
      return `The text's reply to the objection "${text(p["objection"])}": ${say}${quoted(p)}`;
    case "ideas.evidence":
      return `Offered in support of "${text(p["supports"])}" (${text(p["kind"])}): ${say}${quoted(p)}`;
    default:
      return null;
  }
}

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
  // A reader would see the key itself, which means nothing outside the answer it came from.
  if (typeof p["supports"] === "string" && /^[cf]\d+$/.test(p["supports"].trim()))
    return "evidence says in words what it supports, not by a key";
  const source = fold(f.text);
  const verbatim = (q: unknown): boolean => typeof q !== "string" || q === "" || source.includes(fold(q));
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

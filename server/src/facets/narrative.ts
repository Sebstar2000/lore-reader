// SPDX-License-Identifier: AGPL-3.0-only
// The `narrative` knowledge facet (fiction profile §4.2, M16): characters, places, objects and groups
// with aliases; scenes, appearances, events, relationship states, descriptions and identity reveals;
// attributed quotations; and who in the story knows what. It is one `FacetModule` on the ingestion
// framework (D23): the framework schedules the passes, assembles inputs at each step's horizon, resolves
// citations, validates, lints and materialises (ingestion §6.3). This file holds declarations, the
// instructions the model gets, the cost model, and two small deterministic rules (N5):
//
// - witnessed entries: the participants of an event who are on the page in its scene when it happens know
//   it, stamped where the reader reads the event (fiction §4.2 "Who knows what");
// - reveal pairs: every same-as link, and every relationship or description the text reveals late, is a
//   pair screened in answers before its reveal point (BND-29a, FIC-6).
//
// Passes (fiction §4.2, "3 Extraction"):
// N1 quotation spans: the framework's deterministic detector (FIC-5). N2 registry: progressive, cheap.
// N3 section facts: one local call per section (or window) sees the registry as of the section's end.
// N4 verification: the framework verifies events, relationship states and descriptions (ING-25), and
// re-asks low-confidence speakers (ING-33). N5 derivations: firstPresent from appearances (FIC-2, via
// `presence`), witnessed entries, and names, aliases and reveal pairs for screening (FIC-6). N6 snapshots
// (M17, FIC-3): recaps, dossiers and character states, progressive, at section ends and about every 5,000
// words (FIC-8), each from the previous snapshot and the new text only. N7 hindsight is after Release 1.
import type { PortableSchema } from "../ai/schema.ts";
import { comparePoints } from "@lore/api";
import type { CostModel } from "../ingestion/estimate.ts";
import type { FacetModule, FactReveal, KnownByEntry, SectionFact } from "../ingestion/registry.ts";
import { characterHorizon, characterHorizonId } from "./narrative-horizon.ts";

export const NARRATIVE = "narrative";

/** How a character comes to know something (fiction §4.2). */
export const knownByModes = ["witnessed", "told", "read", "overheard", "inferred"];

/**
 * Linking phrases for reveal pairs (BND-29a): a sentence naming both members of a pair with one of these
 * asserts the connection. Tuned by the judged reveal-pair eval (QA-20b).
 */
export const revealLinks = [
  "is really",
  "was really",
  "is actually",
  "was actually",
  "is secretly",
  "was secretly",
  "is in fact",
  "was in fact",
  "the same",
  "one and the same",
  "are one",
  "were one",
  "same person",
  "same man",
  "same woman",
  "turns into",
  "turned into",
  "becomes",
  "became",
  "is none other than",
  "was none other than",
  "in disguise",
  "alias",
  "real name",
  "true name",
  "true identity",
  "real identity",
];

// ---- Cost (per 100,000 words; D21) ----------------------------------------------------------------
// About 133,000 tokens of text per 100,000 English words, in sections of a few thousand words (a typical
// novel has 30 to 50 chapters). Each figure is the middle of the range; the estimate widens it.

/** N2: the text once, plus the growing registry list; a short list of mentions back. */
const registryCost: CostModel = {
  callsPer100k: 40,
  inputTokensPer100k: 160_000,
  outputTokensPer100k: 90_000,
  perCall: { inputTokens: 900, outputTokens: 150 },
};
/** N3: the text once with the registry; about 35 facts a section back (a real run wrote twice what was first assumed). */
const factsCost: CostModel = {
  callsPer100k: 40,
  inputTokensPer100k: 160_000,
  outputTokensPer100k: 210_000,
  perCall: { inputTokens: 2_200, outputTokens: 200 },
};
/**
 * N4 support checks: about 38 claims a section (facts, appearances, model-given knownBy entries and
 * "common" flags). One call per section window with the window's text once (D28), a second when a section
 * has more than 40 claims; each claim brings its statement and citations, and each verdict quotes its
 * evidence (provisional until the wave 3 live run measures it).
 */
const verifyCost: CostModel = {
  callsPer100k: 50,
  inputTokensPer100k: 470_000,
  outputTokensPer100k: 80_000,
  perCall: { inputTokens: 1_400, outputTokens: 150 },
};
/** N5 knowledge updates: the section text, the registry and up to 30 earlier facts; few updates back. */
const knowledgeCost: CostModel = {
  callsPer100k: 40,
  inputTokensPer100k: 260_000,
  outputTokensPer100k: 20_000,
  perCall: { inputTokens: 1_800, outputTokens: 150 },
};
/** Their checks: a handful of updates a section, in one call per step with the step's text (D28). */
const knowledgeVerifyCost: CostModel = {
  callsPer100k: 40,
  inputTokensPer100k: 180_000,
  outputTokensPer100k: 4_000,
  perCall: { inputTokens: 1_400, outputTokens: 50 },
};
/**
 * N6 snapshots: one call per section and per 5,000-word checkpoint (about 45 per 100,000 words), each with
 * the text, the registry, the previous recap and the dossiers and states of the characters the text names,
 * and the step's new checked facts; back, a recap and the changed dossiers and states.
 */
const snapshotsCost: CostModel = {
  callsPer100k: 45,
  inputTokensPer100k: 330_000,
  outputTokensPer100k: 75_000,
  perCall: { inputTokens: 900, outputTokens: 150 },
};
/** Speakers: the section text as context, then the quotations (about 40% of a novel's words). */
const speakersCost: CostModel = {
  callsPer100k: 40,
  inputTokensPer100k: 190_000,
  outputTokensPer100k: 50_000,
  perCall: { inputTokens: 700, outputTokens: 100 },
};

// ---- Schemas ----------------------------------------------------------------------------------------

const handle = (what: string): PortableSchema => ({
  type: "string",
  description: `The handle of ${what} from the known entities (for example e3), or empty if none.`,
});
const handles = (what: string): PortableSchema => ({
  type: "array",
  items: { type: "string", description: "An entity handle such as e3." },
  description: `Handles of ${what} from the known entities.`,
});
const object = (props: Record<string, PortableSchema>): PortableSchema => ({
  type: "object",
  properties: props,
  required: Object.keys(props),
  additionalProperties: false,
});
const revealWords: PortableSchema = {
  type: "array",
  items: { type: "string" },
  maxItems: 4,
  description:
    "Only when this fact reveals something the text has kept hidden until here (a secret relationship, who " +
    "really did something, a concealed role): one to four short words that name it, as the text does (for " +
    "example father, murderer, thief). Otherwise empty.",
};

// A scene is structural (where and from whose view): no free text, so nothing in it can run ahead.
const sceneSchema = object({
  placeIds: handles("the places where the scene happens"),
  povId: handle("the point-of-view character, if the scene has one"),
});
const appearanceSchema = object({
  characterId: handle("the character"),
  how: {
    type: "string",
    enum: ["acts", "speaks", "perceived", "writes"],
    description: "How the character is on the page here.",
  },
});
const eventSchema = object({
  summary: { type: "string", description: "What happens, in one sentence, using only names the text has given." },
  kind: {
    type: "string",
    enum: [
      "action",
      "conversation",
      "discovery",
      "arrival",
      "departure",
      "conflict",
      "decision",
      "death",
      "reveal",
      "other",
    ],
  },
  participantIds: handles("the characters and groups taking part"),
  placeIds: handles("the places where it happens"),
  objectIds: handles("the objects involved"),
  revealedId: handle(
    "the entity whose hidden deed or role this event reveals (for example who really did it), only for a reveal",
  ),
  revealWords,
});
const relationshipSchema = object({
  fromId: handle("one side of the relationship"),
  toId: handle("the other side"),
  kind: { type: "string", description: "The kind of relationship (for example siblings, employer, rivals)." },
  state: { type: "string", description: "How things stand between them now, in a few words." },
  revealWords,
});
const descriptionSchema = object({
  entityId: handle("the entity described"),
  aspect: { type: "string", enum: ["appearance", "trait", "history", "role"] },
  text: { type: "string", description: "The description, in one sentence, using only what the text says." },
  revealWords,
});
const identityRevealSchema = object({
  aId: handle("one of the entities"),
  bId: handle("the other"),
});

// ---- Instructions -----------------------------------------------------------------------------------

const registryInstructions = [
  "Characters are people and other beings who act or speak in the story, including those only talked about.",
  "Leave out figures the text only compares someone to or swears by (gods, saints, legends, famous names).",
  "Places are named settings; a street, square, house or town is a place, never a character. Objects are the",
  "few singled-out things the plot turns on, not ordinary furniture. Groups are families, crews or factions",
  "the text treats as one actor.",
  "Report every mention of a named entity in this text, in reading order, with the name exactly as written.",
  "A name already among the known entities, written the same, is that entity.",
  "One person must be one entity. Before you list a new name, ask whether it is someone already named, in the",
  "known entities or earlier in this text: the same surname with a title, a first name, a nickname or letters",
  "after it (Mr. Vane, Tobias Vane, Toby Vane, Vane), or a surname given here to someone known by a title. If",
  "the text has shown it by this mention, set aliasOf; if it shows it only later, do not. Give two people with one surname separate entries only when the text shows that they are two.",
  "Report a description only when the text uses it again and again in place of a name (the Grey Factor); leave",
  "out passing ones (her master, the older man, the lawyer) and list the person under their name instead.",
  "Set present when the entity is on the page here: it acts, speaks, is directly seen or heard, or writes a",
  "letter shown in the text. A character only talked about or remembered is not present.",
  "Set sameAs only when the text itself establishes here that two entities the reader has met as different",
  "people are one (an identity reveal): name the newly connected entity and give the other's handle. Another",
  "name for one person is aliasOf, never sameAs. Do not guess, and do not connect them before the text does.",
].join(" ");

const factsInstructions = [
  "Read this section and record, as structured facts, what the text establishes. Refer to entities only by",
  "their handles in the id fields, and in free text use only names the text has given by that point.",
  "narrative.scene: each scene (a continuous stretch in one place and time); cite its first block and its",
  "last block. narrative.appearance: for each character on the page in a scene, cite the first block where",
  "they act, speak, are directly perceived or write; one per character per scene. narrative.event: what",
  "happens that matters to the story; cite where the text says it. narrative.relationship-state: how two",
  "entities stand with each other when the text shows it or shows it change. narrative.description: what the",
  "text says about an entity's appearance, traits, history or role.",
  "knownBy: for events, relationship states and descriptions, list the characters the text shows know it,",
  "and how: witnessed (there when it happened), told, read, overheard or inferred; cite the block that shows",
  "they know it. Do not list characters merely because they are present: being there is recorded already.",
  "Set common when the fact is common knowledge in the story's world.",
  "When an event reveals who really did something hidden (a culprit, a secret deed), set revealedId and",
  "revealWords; a relationship or description the text has kept hidden until here also gets revealWords.",
  "Never state anything the cited text does not support, and never anticipate what happens later.",
].join(" ");

const knowledgeInstructions = [
  "Read this section for one thing only: where a character comes to know one of the earlier facts listed",
  "(they are told it, read it, overhear it, see it happen or work it out), or where it becomes common",
  "knowledge in the story's world. Record each as an update naming the fact's handle, cited where the text",
  "shows it. Do not record facts again, and leave updates empty when the section shows no such learning.",
].join(" ");

const snapshotsInstructions = [
  "Bring three kinds of snapshot up to date as of the end of this text, each starting from its previous",
  "snapshot and changing only what this text changes. narrative.recap about the book, every time: what",
  "happens in this text, then the story so far in a few sentences. For each character this text changes:",
  "narrative.dossier, the reader's view of them (the name the text now uses, other names it has given, role,",
  "traits, relationships, and voice notes on how they speak, drawn only from their own quoted words so far);",
  "and narrative.character-state, their own view (what they know, believe, perhaps wrongly, want and intend),",
  "built only from what they have seen, been told or worked out, never from what only the reader or another",
  "character knows. Leave out a character this text does not change. Cite the blocks each snapshot rests on.",
  "Each snapshot replaces the one before it and is read alone: write out what still holds instead of saying",
  "that nothing else has changed, and keep the recap under 300 words and the others under 150 each, dropping",
  "the least important first.",
  "Use only names the text has given by this point, and never anticipate what happens later.",
].join(" ");

// ---- Derivations (N5) ---------------------------------------------------------------------------------

/**
 * Witnessed entries (fiction §4.2): an event's participants who act or speak in its scene at or before the
 * event witnessed it. Someone only seen, or only writing, is on the page without being shown to take it in. The scene is the one whose cited range contains the event's first citation; with no scene
 * covering it, nothing is derived (the model's own entries still stand).
 */
export function witnessed(facts: readonly SectionFact[]): Map<string, KnownByEntry[]> {
  const out = new Map<string, KnownByEntry[]>();
  const scenes = facts
    .filter((f) => f.type === "narrative.scene" && f.citations.length)
    .map((f) => {
      const starts = f.citations.map((c) => c.start).sort(comparePoints);
      const ends = f.citations.map((c) => c.end).sort(comparePoints);
      return { from: starts[0]!, to: ends[ends.length - 1]! };
    });
  const active = facts.filter(
    (f) => f.type === "narrative.appearance" && (f.payload["how"] === "acts" || f.payload["how"] === "speaks"),
  );
  const idsOf = (f: SectionFact): string[] =>
    Array.isArray(f.payload["participantIds"]) ? (f.payload["participantIds"] as string[]) : [];
  const moves = facts.filter((f) => f.type === "narrative.event" && f.citations.length);
  for (const ev of facts) {
    if (ev.type !== "narrative.event" || ev.citations.length === 0) continue;
    const first = ev.citations.map((c) => c.start).sort(comparePoints)[0]!;
    const scene = scenes.find((s) => comparePoints(s.from, first) <= 0 && comparePoints(first, s.to) <= 0);
    if (!scene) continue;
    // Someone who left before it and is not shown back is named in it, not there for it.
    const gone = (id: string): boolean => {
      const own = moves.filter((m) => idsOf(m).includes(id) && comparePoints(m.learnedPoint, scene.from) >= 0);
      const left = own
        .filter((m) => m.payload["kind"] === "departure" && m.learnedPoint.seq < first.seq)
        .reduce((x, m) => Math.max(x, m.learnedPoint.seq), -1);
      const back = [
        ...own.filter((m) => m.payload["kind"] === "arrival"),
        ...active.filter((a) => a.payload["characterId"] === id),
      ];
      return left >= 0 && !back.some((m) => m.learnedPoint.seq > left && m.learnedPoint.seq <= first.seq);
    };
    const present = new Set(
      active
        .filter(
          (a) =>
            comparePoints(a.learnedPoint, scene.from) >= 0 &&
            comparePoints(a.learnedPoint, scene.to) <= 0 &&
            comparePoints(a.learnedPoint, ev.learnedPoint) <= 0,
        )
        .map((a) => a.payload["characterId"])
        .filter((x): x is string => typeof x === "string" && x !== ""),
    );
    const entries = idsOf(ev)
      .filter((id) => present.has(id) && !gone(id))
      .map((id) => ({ entityId: id, learnedAt: ev.learned, mode: "witnessed", citation: ev.citations[0]!.range }));
    if (entries.length) out.set(ev.id, entries);
  }
  return out;
}

/** A reveal pair from a relationship or description the text reveals late (FIC-6). */
export function factReveal(f: {
  type: string;
  payload: Record<string, unknown>;
  entities: string[];
}): FactReveal | null {
  const words = Array.isArray(f.payload["revealWords"])
    ? (f.payload["revealWords"] as unknown[]).filter((w): w is string => typeof w === "string" && w.trim() !== "")
    : [];
  if (words.length === 0) return null;
  const id = (k: string): string => (typeof f.payload[k] === "string" ? (f.payload[k] as string) : "");
  if (f.type === "narrative.relationship-state" && id("fromId") && id("toId"))
    return { a: id("fromId"), b: id("toId"), roleWords: words };
  if (f.type === "narrative.description" && id("entityId"))
    return { a: id("entityId"), b: { role: words[0]! }, roleWords: words };
  // A culprit or hidden deed: the revealed entity with the deed's words ("the murderer").
  if (f.type === "narrative.event" && id("revealedId"))
    return { a: id("revealedId"), b: { role: words[0]! }, roleWords: words };
  return null;
}

/**
 * Typed-role statements (FIC-D3): which entity is which side, as text with `{{id}}` for names, filled in at
 * the boundary for serving and at the fact's stamp for verification. Free-text fields follow the roles.
 */
export function statement(f: { type: string; payload: Record<string, unknown> }): string | null {
  const p = f.payload;
  const one = (k: string): string | null => (typeof p[k] === "string" && p[k] !== "" ? `{{${p[k] as string}}}` : null);
  const many = (k: string): string | null => {
    const ids = Array.isArray(p[k])
      ? (p[k] as unknown[]).filter((x): x is string => typeof x === "string" && x !== "")
      : [];
    return ids.length ? ids.map((x) => `{{${x}}}`).join(", ") : null;
  };
  const str = (k: string): string => (typeof p[k] === "string" ? (p[k] as string).trim() : "");
  const parts = (xs: (string | null | false)[]): string => xs.filter((x): x is string => !!x).join(" ");
  switch (f.type) {
    case "narrative.scene":
      return (
        parts(["Scene", many("placeIds") && `at ${many("placeIds")}`, one("povId") && `seen by ${one("povId")}`]) + "."
      );
    case "narrative.appearance":
      return one("characterId") ? `${one("characterId")} is on the page (${str("how")}).` : null;
    case "narrative.event":
      return parts([
        str("summary"),
        many("participantIds") && `Taking part: ${many("participantIds")}.`,
        many("placeIds") && `Where: ${many("placeIds")}.`,
        many("objectIds") && `Involving: ${many("objectIds")}.`,
      ]);
    case "narrative.relationship-state":
      if (!one("fromId") || !one("toId")) return null;
      return `${one("fromId")} (from) and ${one("toId")} (to): ${str("kind")}; ${str("state")}.`;
    case "narrative.description":
      return one("entityId") ? `${one("entityId")} (${str("aspect")}): ${str("text")}` : null;
    default:
      return null;
  }
}

// ---- The module ---------------------------------------------------------------------------------------

export const narrative: FacetModule = {
  id: NARRATIVE,
  version: "1.0.0",
  extractionVersion: 1,
  entityKinds: [
    {
      kind: "narrative.character",
      description: "a person or other being in the story who acts or speaks",
      people: true,
      realPerson: "none",
    },
    { kind: "narrative.place", description: "a named setting" },
    { kind: "narrative.object", description: "a thing that matters to the plot" },
    { kind: "narrative.group", description: "a family, crew or faction the text treats as one actor" },
  ],
  factTypes: [
    {
      type: "narrative.scene",
      description: "a continuous stretch of the story in one place and time",
      schema: sceneSchema,
      // Learned at the end of the scene: its last citation (fiction §4.2).
      composite: true,
      storyTime: true,
      entityFields: ["placeIds", "povId"],
    },
    {
      type: "narrative.appearance",
      description: "a character on the page in a scene, cited where they first are",
      schema: appearanceSchema,
      // Presence is taken only from checked appearances (FIC-2), so they are verified.
      verify: true,
      entityFields: ["characterId"],
    },
    {
      type: "narrative.event",
      about: true,
      description: "something that happens",
      schema: eventSchema,
      verify: true,
      storyTime: true,
      knownBy: true,
      knownByModes,
      common: true,
      entityFields: ["participantIds", "placeIds", "objectIds", "revealedId"],
    },
    {
      type: "narrative.relationship-state",
      about: true,
      description: "how two entities stand with each other, or how that changed",
      schema: relationshipSchema,
      verify: true,
      storyTime: true,
      knownBy: true,
      knownByModes,
      common: true,
      entityFields: ["fromId", "toId"],
    },
    {
      type: "narrative.description",
      about: true,
      description: "what the text says about an entity",
      schema: descriptionSchema,
      verify: true,
      knownBy: true,
      knownByModes,
      common: true,
      entityFields: ["entityId"],
    },
    {
      type: "narrative.identity-reveal",
      about: true,
      description: "two entities the reader met separately are revealed to be one (served from same-as links)",
      schema: identityRevealSchema,
      entityFields: ["aId", "bId"],
    },
  ],
  snapshotKinds: [
    {
      kind: "narrative.recap",
      description: "what happened in this text, then the story so far",
      bookVoice: true,
    },
    {
      kind: "narrative.dossier",
      description: "the reader's view of a character: names, role, traits, relationships, voice notes",
      subjects: { entityKinds: ["narrative.character"] },
      // The book voice gets a dossier when the question names the character; character voices never do,
      // since it holds what the character must not know (FIC-D4).
      bookVoice: true,
    },
    {
      kind: "narrative.character-state",
      description: "a character's own view: what they know, believe, want and intend, from their horizon",
      subjects: { entityKinds: ["narrative.character"] },
    },
  ],
  registry: { promptVersion: "n2-2", instructions: registryInstructions, cost: registryCost },
  passes: [
    {
      id: "facts",
      kind: "local",
      promptVersion: "n3-2",
      instructions: factsInstructions,
      facts: [
        "narrative.scene",
        "narrative.appearance",
        "narrative.event",
        "narrative.relationship-state",
        "narrative.description",
      ],
      cost: factsCost,
      verifyCost,
      maxOutputTokens: 20_000,
    },
    {
      // Later learning (fiction §4.2 "Who knows what"): who learns an earlier fact, and when it becomes
      // common knowledge, each cited where the text shows it.
      id: "knowledge",
      kind: "progressive",
      promptVersion: "n5-1",
      instructions: knowledgeInstructions,
      facts: [],
      updates: { types: ["narrative.event", "narrative.relationship-state", "narrative.description"], verify: true },
      cost: knowledgeCost,
      verifyCost: knowledgeVerifyCost,
      maxOutputTokens: 8_000,
    },
    {
      // N6 (FIC-3, FIC-8): previous snapshots plus the new text and its checked facts only (D14). Section
      // ends always, checkpoints about every 5,000 words, and story ends in an anthology, where each story
      // also gets a recap of its own text alone for the per-unit policy (fiction §1).
      id: "snapshots",
      kind: "progressive",
      promptVersion: "n6-2",
      instructions: snapshotsInstructions,
      granularity: { everyWords: 5_000, unitEnds: ["story"] },
      unitSnapshots: ["story"],
      reads: [
        { type: "narrative.event", scope: "new" },
        { type: "narrative.relationship-state", scope: "new" },
        { type: "narrative.description", scope: "new" },
      ],
      facts: [],
      snapshots: ["narrative.recap", "narrative.dossier", "narrative.character-state"],
      cost: snapshotsCost,
      maxOutputTokens: 10_000,
    },
  ],
  quotations: { speakerKinds: ["narrative.character"], promptVersion: "spk-1", cost: speakersCost },
  voiceKinds: ["narrative.character"],
  voices: [
    {
      identity: "character",
      entityKinds: ["narrative.character"],
      stances: ["conversation"],
      defaultStance: "conversation",
      description: "Talk with a character, who knows only what they have lived through so far.",
      // Their own view and their own words. Never the dossier or the recap: those hold what the reader
      // knows and the character may not (FIC-D4).
      persona: {
        snapshots: ["narrative.character-state"],
        samples: ["narrative.quotation"],
        facts: ["narrative.event", "narrative.relationship-state", "narrative.description"],
      },
      horizon: characterHorizonId,
      // Characters are invented unless a classification says otherwise (FIC-P4).
      unclassified: "none",
    },
  ],
  horizons: { [characterHorizonId]: characterHorizon },
  presence: { type: "narrative.appearance", field: "characterId" },
  deriveKnownBy: witnessed,
  sameAsFact: "narrative.identity-reveal",
  reveals: { links: revealLinks, fact: factReveal },
  statement,
};
